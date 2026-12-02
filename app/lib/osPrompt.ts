/**
 * "We are the reason the app just lost focus."
 *
 * The app lock puts itself up the moment the app stops being frontmost. That is
 * the right posture for a security app — but the OS biometric sheet *also*
 * takes focus away, and it is the thing we show when someone approves. Without
 * this, tapping Approve would lock the app, and unlocking would show the sheet
 * again, and so on. The feature would eat itself.
 *
 * Two different calls raise that sheet, which is why this is a module rather
 * than a flag inside one of them:
 *
 *   - `authenticateAsync`, for the app lock and for app-gated keys;
 *   - a `requireAuthentication` read from the keychain, where the OS prompts as
 *     part of handing the key over — the ordinary approval path.
 *
 * A counter, not a boolean: these nest (unlocking, then signing) and a boolean
 * would be cleared by whichever finished first.
 */

let depth = 0;
let startedAt = 0;
let clearAt = 0;

/**
 * How long the flag outlives the prompt.
 *
 * The promise resolves when the sheet is dismissed, but the app's return to
 * `active` lands a beat later. Dropping the flag immediately would let that
 * stray event through and re-lock an app the owner never left.
 */
const TAIL_MS = 2_000;

/**
 * The longest a prompt is allowed to suppress the lock.
 *
 * The counter is module state, and module state can be stranded: if the JS
 * context is suspended or torn down while a sheet is up, the `finally` never
 * runs and `depth` stays above zero. An unbounded counter would then suppress
 * the lock for the rest of the process — a security control switched off by a
 * crash, which is the worst way to lose one. Past this, the suppression lapses
 * on its own and the lock resumes.
 */
const MAX_PROMPT_MS = 60_000;

/** Is an OS prompt we raised on screen, or only just gone? */
export function osPromptInFlight(now: number = Date.now()): boolean {
  if (depth > 0 && now - startedAt < MAX_PROMPT_MS) return true;
  return now < clearAt;
}

/** Run something that raises an OS prompt, without the lock reacting to it. */
export async function duringOsPrompt<T>(fn: () => Promise<T>): Promise<T> {
  if (depth === 0) startedAt = Date.now();
  depth += 1;
  try {
    return await fn();
  } finally {
    depth -= 1;
    if (depth === 0) clearAt = Date.now() + TAIL_MS;
  }
}

/** Tests only — the counter is module state and would leak between cases. */
export function __resetOsPrompt(): void {
  depth = 0;
  startedAt = 0;
  clearAt = 0;
}
