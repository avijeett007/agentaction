import request from 'supertest';
import { createApp } from '../../src/app';
import { prisma } from '../../src/prisma';
import { config } from '../../src/config';
import { hashArgs } from '../../src/lib/crypto';
import { resetDb } from '../helpers/db';
import { createTenant, createSubject } from '../helpers/factories';

/**
 * The client calls the same tool again once the person has approved it, and
 * the integrator — holding nothing between the two calls — claims the
 * approval. These tests pin down the one property that matters most: an
 * approval runs one call, and only for the account and arguments it was for.
 */

const app = createApp();

const ARGS = { to: 'someone@example.test', subject: 'Invoice' };
const RESOURCE = 'gmail/GMAIL_SEND_EMAIL';

function createBody(overrides: Record<string, unknown> = {}) {
  return {
    externalId: 'cust_1',
    actorLabel: 'Claude Code (laptop)',
    resourceKey: RESOURCE,
    title: 'Send email via Gmail',
    fields: [{ label: 'To', value: 'someone@example.test' }],
    argsHash: hashArgs(ARGS),
    ...overrides,
  };
}

function claimBody(overrides: Record<string, unknown> = {}) {
  return {
    externalId: 'cust_1',
    resourceKey: RESOURCE,
    argsHash: hashArgs(ARGS),
    ...overrides,
  };
}

async function seed() {
  const { tenant, apiKey } = await createTenant();
  const subject = await createSubject(tenant.id, 'cust_1');
  return { tenant, apiKey, subject };
}

/** Parks a call through the real endpoint and returns its id. */
async function park(apiKey: string, overrides: Record<string, unknown> = {}): Promise<string> {
  const res = await request(app)
    .post('/v1/requests')
    .set('authorization', `Bearer ${apiKey}`)
    .send(createBody(overrides));
  expect(res.status).toBe(201);
  return res.body.request.id as string;
}

/** Stands in for the phone: records a decision `agoSec` seconds in the past. */
async function decide(id: string, status: 'approved' | 'denied', agoSec = 0) {
  await prisma.approvalRequest.update({
    where: { id },
    data: { status, decidedAt: new Date(Date.now() - agoSec * 1000), decisionScope: 'once' },
  });
}

function claim(apiKey: string, overrides: Record<string, unknown> = {}) {
  return request(app)
    .post('/v1/requests/claim')
    .set('authorization', `Bearer ${apiKey}`)
    .send(claimBody(overrides));
}

beforeEach(async () => {
  await resetDb();
});

afterAll(async () => {
  await prisma.$disconnect();
});

describe('POST /v1/requests/claim', () => {
  it('answers none for an account it has never heard of', async () => {
    const { apiKey } = await seed();
    const res = await claim(apiKey, { externalId: 'nobody' });

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: 'none' });
  });

  it('answers none when nothing was ever asked for this call', async () => {
    const { apiKey } = await seed();
    const res = await claim(apiKey);
    expect(res.body).toEqual({ status: 'none' });
  });

  it('reports a request that is still waiting for the person', async () => {
    const { apiKey } = await seed();
    const id = await park(apiKey);

    const res = await claim(apiKey);

    expect(res.status).toBe(200);
    expect(res.body.status).toBe('pending');
    expect(res.body.request).toMatchObject({
      id,
      status: 'pending',
      externalId: 'cust_1',
      consumedAt: null,
    });
    expect(res.body.request.code).toMatch(/^\d{4}$/);
    // Asking about a pending request uses nothing up.
    const stored = await prisma.approvalRequest.findUnique({ where: { id } });
    expect(stored?.consumedAt).toBeNull();
  });

  it('hands out an approval once, and then never again', async () => {
    const { apiKey, tenant, subject } = await seed();
    const id = await park(apiKey);
    await decide(id, 'approved');

    const first = await claim(apiKey);
    expect(first.status).toBe(200);
    expect(first.body.status).toBe('approved');
    expect(first.body.request).toMatchObject({ id, status: 'approved', externalId: 'cust_1' });
    expect(typeof first.body.request.consumedAt).toBe('string');
    expect(Number.isNaN(Date.parse(first.body.request.consumedAt))).toBe(false);

    const stored = await prisma.approvalRequest.findUnique({ where: { id } });
    expect(stored?.consumedAt).not.toBeNull();

    const events = await prisma.auditEvent.findMany({ where: { type: 'request.consumed' } });
    expect(events).toHaveLength(1);
    expect(events[0].tenantId).toBe(tenant.id);
    expect(events[0].subjectId).toBe(subject.id);
    expect(JSON.parse(events[0].dataJson)).toMatchObject({ requestId: id, resourceKey: RESOURCE });

    // The agent calling a third time must raise a new request, not run again.
    const second = await claim(apiKey);
    expect(second.body).toEqual({ status: 'none' });
    expect(await prisma.auditEvent.count({ where: { type: 'request.consumed' } })).toBe(1);
  });

  it('lets exactly one of several simultaneous claims through', async () => {
    // Several integrator instances may be asked about the same call at once.
    // The conditional update is what keeps it to one run.
    const { apiKey } = await seed();
    const id = await park(apiKey);
    await decide(id, 'approved');

    const results = await Promise.all(Array.from({ length: 5 }, () => claim(apiKey)));

    const statuses = results.map(r => r.body.status).sort();
    expect(results.every(r => r.status === 200)).toBe(true);
    expect(statuses).toEqual(['approved', 'none', 'none', 'none', 'none']);
    expect(await prisma.auditEvent.count({ where: { type: 'request.consumed' } })).toBe(1);
  });

  it('reports a recent denial, and keeps reporting it', async () => {
    const { apiKey } = await seed();
    const id = await park(apiKey);
    await decide(id, 'denied', 30);

    const first = await claim(apiKey);
    const again = await claim(apiKey);

    expect(first.body.status).toBe('denied');
    expect(first.body.request).toMatchObject({ id, status: 'denied', externalId: 'cust_1' });
    // A denial is not "used up": there is nothing to run, so nothing to guard.
    expect(again.body.status).toBe('denied');
    const stored = await prisma.approvalRequest.findUnique({ where: { id } });
    expect(stored?.consumedAt).toBeNull();
  });

  it('answers none for an approval nobody came back for in time', async () => {
    const { apiKey } = await seed();
    const id = await park(apiKey);
    await decide(id, 'approved', config.approvalUseWindowSec + 60);

    const res = await claim(apiKey);

    expect(res.body).toEqual({ status: 'none' });
    const stored = await prisma.approvalRequest.findUnique({ where: { id } });
    expect(stored?.consumedAt).toBeNull();
  });

  it('forgets a denial once the use window has passed', async () => {
    const { apiKey } = await seed();
    const id = await park(apiKey);
    await decide(id, 'denied', config.approvalUseWindowSec + 60);

    const res = await claim(apiKey);
    expect(res.body).toEqual({ status: 'none' });
  });

  it('answers none for a request that expired unanswered', async () => {
    const { apiKey } = await seed();
    const id = await park(apiKey);
    await prisma.approvalRequest.update({ where: { id }, data: { status: 'expired' } });

    expect((await claim(apiKey)).body).toEqual({ status: 'none' });
  });

  it('answers none for a request past its expiry that the sweeper has not reached', async () => {
    // Still marked pending, but it can no longer be decided, so it must not be
    // reported as waiting.
    const { apiKey } = await seed();
    const id = await park(apiKey);
    await prisma.approvalRequest.update({
      where: { id },
      data: { expiresAt: new Date(Date.now() - 1000) },
    });

    expect((await claim(apiKey)).body).toEqual({ status: 'none' });
  });

  it("never shows or spends another tenant's approval", async () => {
    const owner = await seed();
    const id = await park(owner.apiKey);
    await decide(id, 'approved');

    // A stranger with no such account, and one that happens to use the same
    // external id for an account of its own.
    const stranger = await createTenant();
    const lookalike = await createTenant();
    await createSubject(lookalike.tenant.id, 'cust_1');

    expect((await claim(stranger.apiKey)).body).toEqual({ status: 'none' });
    expect((await claim(lookalike.apiKey)).body).toEqual({ status: 'none' });

    // And the owner's approval is still there to be used.
    const stored = await prisma.approvalRequest.findUnique({ where: { id } });
    expect(stored?.consumedAt).toBeNull();
    expect((await claim(owner.apiKey)).body.status).toBe('approved');
  });

  it('only matches the exact tool and the exact arguments that were approved', async () => {
    const { apiKey } = await seed();
    const id = await park(apiKey);
    await decide(id, 'approved');

    const otherArgs = await claim(apiKey, { argsHash: hashArgs({ ...ARGS, to: 'else@example.test' }) });
    const otherTool = await claim(apiKey, { resourceKey: 'gmail/GMAIL_DELETE_EMAIL' });
    expect(otherArgs.body).toEqual({ status: 'none' });
    expect(otherTool.body).toEqual({ status: 'none' });

    // Neither near miss used the approval up.
    expect((await claim(apiKey)).body.status).toBe('approved');
  });

  it('looks only at the latest request for the call', async () => {
    // An older approval behind a newer, still-waiting request is not a spare
    // to fall back on: the newer request is the one the person is looking at.
    const { apiKey } = await seed();
    const older = await park(apiKey);
    await decide(older, 'approved');
    // Pushed back a little so the order does not hang on clock resolution.
    await prisma.approvalRequest.update({
      where: { id: older },
      data: { createdAt: new Date(Date.now() - 5000) },
    });
    const newer = await park(apiKey);
    expect(newer).not.toBe(older);

    const res = await claim(apiKey);
    expect(res.body.status).toBe('pending');
    expect(res.body.request.id).toBe(newer);
    const stored = await prisma.approvalRequest.findUnique({ where: { id: older } });
    expect(stored?.consumedAt).toBeNull();
  });

  it('rejects an arguments hash that is not a sha256 digest', async () => {
    const { apiKey } = await seed();
    const res = await claim(apiKey, { argsHash: 'not-a-hash' });

    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('invalid_request');
    expect(JSON.stringify(res.body.error.details)).toContain('argsHash');
  });

  it('rejects a missing account or tool', async () => {
    const { apiKey } = await seed();
    const noAccount = await claim(apiKey, { externalId: '' });
    const noTool = await claim(apiKey, { resourceKey: undefined });

    expect(noAccount.status).toBe(400);
    expect(noTool.status).toBe(400);
    expect(noTool.body.error.code).toBe('invalid_request');
  });

  it('needs an API key', async () => {
    const res = await request(app).post('/v1/requests/claim').send(claimBody());
    expect(res.status).toBe(401);
  });
});
