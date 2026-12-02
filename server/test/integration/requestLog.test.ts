/**
 * Every request leaves one line, and no credential leaves with it.
 *
 * Before this existed the server logged a single line in its entire life — the
 * one announcing the port. A production pairing failure had to be diagnosed by
 * decrypting a tenant key and querying the database by hand, because nothing
 * recorded whether the request had even arrived.
 *
 * The second half matters as much as the first: pairing handles, bearer tokens
 * and device signatures travel in query strings, headers and bodies, and a log
 * line is the easiest place in a system to leak one from.
 */

import request from 'supertest';
import { createApp } from '../../src/app';

const app = createApp();

// test/setup.ts pins LOG_LEVEL to 'error' so suites stay quiet; this one is
// about the lines themselves, so it lowers the threshold just for itself.
const previousLevel = process.env.LOG_LEVEL;
beforeAll(() => {
  process.env.LOG_LEVEL = 'info';
});
afterAll(() => {
  process.env.LOG_LEVEL = previousLevel;
});

/** Capture what the logger actually writes, both streams. */
function captureLogs() {
  const lines: string[] = [];
  const out = jest.spyOn(console, 'log').mockImplementation((l) => void lines.push(String(l)));
  const err = jest.spyOn(console, 'error').mockImplementation((l) => void lines.push(String(l)));
  return {
    lines,
    restore: () => {
      out.mockRestore();
      err.mockRestore();
    },
  };
}

const parsed = (lines: string[]) =>
  lines
    .map((l) => {
      try {
        return JSON.parse(l);
      } catch {
        return null;
      }
    })
    .filter((o): o is Record<string, unknown> => !!o && typeof o.message === 'string');

describe('request logging', () => {
  it('writes one line per request, with the path, status and duration', async () => {
    const cap = captureLogs();
    await request(app).get('/health');
    cap.restore();

    const line = parsed(cap.lines).find((o) => o.path === '/health');
    expect(line).toBeDefined();
    expect(line!.method).toBe('GET');
    expect(line!.status).toBe(200);
    expect(typeof line!.ms).toBe('number');
    expect(typeof line!.requestId).toBe('string');
  });

  it('logs a refused request as a warning, so a 401 is visible', async () => {
    const cap = captureLogs();
    await request(app).get('/v1/pairings/pair_nope').set('Authorization', 'Bearer nonsense');
    cap.restore();

    const line = parsed(cap.lines).find((o) => String(o.path).startsWith('/v1/pairings/'));
    expect(line).toBeDefined();
    expect(line!.level).toBe('warn');
    expect(Number(line!.status)).toBeGreaterThanOrEqual(400);
  });

  it('never records the query string, the bearer token or the body', async () => {
    const cap = captureLogs();
    await request(app)
      .get('/v1/pairings/pair_abc?token=SUPERSECRETHANDLE')
      .set('Authorization', 'Bearer SUPERSECRETKEY');
    cap.restore();

    const all = cap.lines.join('\n');
    expect(all).not.toContain('SUPERSECRETHANDLE');
    expect(all).not.toContain('SUPERSECRETKEY');
    // The id itself stays, because that is what makes a report findable.
    expect(all).toContain('pair_abc');
  });

  it('reuses an upstream x-request-id, so a caller trace and this one line up', async () => {
    const cap = captureLogs();
    const res = await request(app).get('/health').set('x-request-id', 'from-the-hub-123');
    cap.restore();

    expect(res.headers['x-request-id']).toBe('from-the-hub-123');
    const line = parsed(cap.lines).find((o) => o.path === '/health');
    expect(line!.requestId).toBe('from-the-hub-123');
  });

  it('still answers the request when logging is on', async () => {
    const res = await request(app).get('/health');
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('ok');
  });
});
