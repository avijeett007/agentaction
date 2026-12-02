/**
 * An optional lock on the whole app.
 *
 * WHAT THIS IS NOT FOR. Approving and denying are already protected: both sign
 * with the approval key, and the OS releases that key only after Face ID or a
 * fingerprint. Nobody can decide anything on someone else's behalf by picking
 * up an unlocked phone.
 *
 * WHAT IT IS FOR is everything around a decision, which asks for nothing today:
 *
 *  - reading a pending request, whose fields carry the real argument values —
 *    who an email is going to, how much a payment is for;
 *  - the account list, which names the businesses this phone approves for;
 *  - unpairing, which is the sharp one. It silently switches approvals off for
 *    an account and requires no confirmation of identity at all, so anyone
 *    holding the unlocked phone can disable the control in two taps.
 *
 * DELIBERATELY OFF BY DEFAULT. The app is already published, and turning a lock
 * on for people who did not ask for one is how an approval app becomes the
 * thing standing between someone and an urgent decision.
 *
 * AND IT FAILS OPEN, ON PURPOSE. If the phone can no longer prompt at all —
 * biometrics removed, passcode cleared — `promptOwner` reports `unprotected`
 * rather than throwing, and this lets the owner in. Trapping someone out of the
 * app would stop them approving *and* stop them unpairing a phone they no
 * longer trust, and the thing genuinely worth protecting (the signature) is
 * still held by the OS either way. A lock that can brick the product is worse
 * than the exposure it closes.
 */

import * as SecureStore from 'expo-secure-store';
import { BiometricRefusedError, getBiometricStatus, promptOwner } from './keys';

const ENABLED_KEY = 'aa.applock.enabled';

/**
 * How long the app may be out of the foreground before it locks again.
 *
 * Zero: it locks the moment it stops being frontmost. This is a security app,
 * and a grace period is a window in which a phone someone else is holding still
 * shows a pending request and still offers to unpair.
 *
 * It is survivable only because the OS biometric sheet is exempted — see
 * `osPrompt.ts`. Without that, approving would lock the app, because the sheet
 * takes focus too, and the feature would eat itself. The knob stays here rather
 * than being deleted so the cost of changing it is one number and this comment.
 */
export const RELOCK_AFTER_MS = 0;

/**
 * Is the lock switched on for this install?
 *
 * An unreadable store answers YES, not no. A security control that silently
 * disengages because a read failed is not a control, and the usual objection —
 * "that could lock someone out" — does not apply here: `unlockApp` lets the
 * owner straight in when the phone cannot prompt, so the worst case is one
 * unexpected prompt followed by entry, never a lockout.
 */
export async function isAppLockEnabled(): Promise<boolean> {
  try {
    return (await SecureStore.getItemAsync(ENABLED_KEY)) === '1';
  } catch {
    return true;
  }
}

export async function setAppLockEnabled(on: boolean): Promise<void> {
  if (on) await SecureStore.setItemAsync(ENABLED_KEY, '1');
  else await SecureStore.deleteItemAsync(ENABLED_KEY);
}

/**
 * Switching the lock OFF asks first.
 *
 * Being inside the app is not proof of being the owner. Nothing re-locks while
 * the app stays in the foreground, so a phone left unlocked on a desk is a
 * phone whose lock can be removed — permanently and silently — by whoever picks
 * it up. Turning a protection off is a larger act than using the app behind it,
 * and every comparable app treats it that way.
 *
 * Returns the outcome so the caller can say why nothing happened.
 */
export async function disableAppLockWithAuth(): Promise<UnlockOutcome> {
  const outcome = await unlockApp();
  if (outcome.status === 'refused') return outcome;
  await setAppLockEnabled(false);
  return outcome;
}

/**
 * Can this phone lock the app at all?
 *
 * False means there is no device lock of any kind — no biometric, no passcode,
 * no pattern — so there is nothing to prompt with and the setting would be a
 * switch that does nothing. The settings screen greys it out and says why.
 */
export async function canUseAppLock(): Promise<boolean> {
  return (await getBiometricStatus()).canPrompt;
}

/**
 * Whether a return to the foreground should put the lock back up.
 *
 * Pure, and separate from the React wiring, because the interesting cases are
 * all about time and none of them are about rendering.
 */
export function shouldRelock(
  backgroundedAt: number | null,
  now: number,
  graceMs: number = RELOCK_AFTER_MS,
): boolean {
  // Never backgrounded since unlocking — nothing to re-lock for.
  if (backgroundedAt === null) return false;
  // A clock that went backwards (manual change, DST, NTP correction) must not
  // be read as "no time has passed"; treat anything nonsensical as expired.
  if (!Number.isFinite(backgroundedAt) || !Number.isFinite(now)) return true;
  if (now < backgroundedAt) return true;
  return now - backgroundedAt >= graceMs;
}

export type UnlockOutcome =
  /** The owner proved who they are. */
  | { status: 'unlocked' }
  /** The phone has no lock configured, so there was nothing to ask. */
  | { status: 'unprotected' }
  /** Cancelled, failed, or locked out by the OS. Stay locked, let them retry. */
  | { status: 'refused'; reason: string };

/**
 * Ask the owner to unlock the app.
 *
 * A refusal keeps the app locked. It never falls through to the unlocked state
 * — the one thing a lock may not do is open because someone pressed cancel.
 */
export async function unlockApp(): Promise<UnlockOutcome> {
  try {
    const result = await promptOwner('Unlock AgentAction');
    return result === 'verified' ? { status: 'unlocked' } : { status: 'unprotected' };
  } catch (err) {
    if (err instanceof BiometricRefusedError) {
      return { status: 'refused', reason: err.reason };
    }
    throw err;
  }
}

/**
 * What to tell someone whose unlock did not work.
 *
 * `lockout` is the one worth naming: the OS, not this app, has stopped
 * accepting biometrics for a while, and without saying so the app looks broken.
 */
export function unlockFailureMessage(reason: string): string {
  switch (reason) {
    case 'lockout':
    case 'lockout_permanent':
      return 'Too many attempts. Your phone has paused biometric unlock — use your passcode, or wait and try again.';
    case 'user_cancel':
    case 'system_cancel':
    case 'app_cancel':
      return 'Unlock cancelled.';
    case 'not_enrolled':
    case 'passcode_not_set':
      return 'This phone no longer has a lock set up. Add one in your phone settings, or switch the app lock off.';
    default:
      return 'That did not unlock the app. Try again.';
  }
}
