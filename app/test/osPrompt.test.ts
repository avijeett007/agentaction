/**
 * The exemption that makes an instant lock survivable.
 *
 * The app locks the moment it stops being frontmost. The OS biometric sheet
 * takes focus in exactly the same way — so without this, tapping Approve would
 * lock the app, and unlocking would raise the sheet again, and the feature
 * would eat itself. These pin that it covers the whole prompt and a little
 * after, and that it survives nesting.
 */

import { __resetOsPrompt, duringOsPrompt, osPromptInFlight } from '../lib/osPrompt';

beforeEach(() => __resetOsPrompt());

it('is not in flight when nothing is happening', () => {
  expect(osPromptInFlight()).toBe(false);
});

it('is in flight for the whole prompt', async () => {
  let duringTheSheet: boolean | null = null;

  await duringOsPrompt(async () => {
    duringTheSheet = osPromptInFlight();
  });

  expect(duringTheSheet).toBe(true);
});

it('stays in flight briefly after the sheet closes', async () => {
  // The promise resolves when the sheet is dismissed, but the return to
  // `active` lands a beat later. Dropping the flag immediately would let that
  // stray event through and re-lock an app the owner never left.
  await duringOsPrompt(async () => undefined);

  expect(osPromptInFlight()).toBe(true);
  expect(osPromptInFlight(Date.now() + 10_000)).toBe(false);
});

it('survives nesting — unlocking and then signing', async () => {
  // A counter, not a boolean: a boolean would be cleared by whichever of the
  // two finished first, unlocking the app mid-signature.
  await duringOsPrompt(async () => {
    await duringOsPrompt(async () => undefined);
    // The inner one finishing must not end the outer one.
    expect(osPromptInFlight()).toBe(true);
  });
  expect(osPromptInFlight()).toBe(true);
});

it('clears even when the prompt throws', async () => {
  // A cancelled prompt rejects. If that leaked the flag, the lock would stop
  // working for the rest of the session.
  await expect(
    duringOsPrompt(async () => {
      throw new Error('user cancelled');
    }),
  ).rejects.toThrow('user cancelled');

  expect(osPromptInFlight(Date.now() + 10_000)).toBe(false);
});

it('gives up suppressing after a prompt that never finished', async () => {
  // The counter is module state, and module state can be stranded: if the JS
  // context is suspended while a sheet is up, the `finally` never runs. An
  // unbounded counter would then suppress the lock for the rest of the
  // process — a security control switched off by a crash.
  let release!: () => void;
  const stuck = new Promise<void>(resolve => {
    release = resolve;
  });
  void duringOsPrompt(() => stuck);

  expect(osPromptInFlight()).toBe(true);
  // A minute later it has lapsed on its own, and the lock works again.
  expect(osPromptInFlight(Date.now() + 61_000)).toBe(false);

  release();
  await stuck;
});
