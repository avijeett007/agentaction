/**
 * The optional app lock.
 *
 * Two properties carry everything else, and they pull in opposite directions:
 *
 *   1. A refusal must NEVER unlock. Cancel, failed match and lockout all leave
 *      the app locked — the one thing a lock may not do is open because someone
 *      pressed cancel.
 *   2. It must never trap the owner. The app is published; a lock that can lock
 *      someone out of approving, or out of unpairing a phone they no longer
 *      trust, is worse than the exposure it closes.
 */

import * as SecureStore from 'expo-secure-store';
import * as LocalAuthentication from 'expo-local-authentication';
import {
  RELOCK_AFTER_MS,
  canUseAppLock,
  disableAppLockWithAuth,
  isAppLockEnabled,
  setAppLockEnabled,
  shouldRelock,
  unlockApp,
  unlockFailureMessage,
} from '../lib/applock';

const secureStore = SecureStore as unknown as {
  __test: { reset(): void; items: Map<string, { value: string; requireAuthentication: boolean }> };
};
const localAuth = LocalAuthentication as unknown as {
  __test: {
    reset(): void;
    hasHardware: boolean;
    isEnrolled: boolean;
    level: number;
    result: { success: boolean; error?: string };
  };
};

beforeEach(() => {
  secureStore.__test.reset();
  localAuth.__test.reset();
});

describe('the setting', () => {
  it('is off on a fresh install', async () => {
    // The app is already in people's hands. A lock nobody asked for, appearing
    // in an update, stands between them and an urgent approval.
    expect(await isAppLockEnabled()).toBe(false);
  });

  it('remembers being switched on, and off again', async () => {
    await setAppLockEnabled(true);
    expect(await isAppLockEnabled()).toBe(true);

    await setAppLockEnabled(false);
    expect(await isAppLockEnabled()).toBe(false);
  });

  it('reads as ON when the secure store cannot be read', async () => {
    // Fails CLOSED. A control that silently disengages because a read failed is
    // not a control. The usual objection — "that could lock someone out" — does
    // not apply: unlockApp lets the owner in when the phone cannot prompt, so
    // the worst case is one unexpected prompt, never a lockout.
    jest.spyOn(SecureStore, 'getItemAsync').mockRejectedValueOnce(new Error('keychain unavailable'));
    expect(await isAppLockEnabled()).toBe(true);
  });

  it('stores nothing that needs a prompt to read back', async () => {
    // Gating the preference itself behind biometrics would mean prompting to
    // find out whether to prompt.
    await setAppLockEnabled(true);
    const stored = [...secureStore.__test.items.values()];
    expect(stored).toHaveLength(1);
    expect(stored[0].requireAuthentication).toBe(false);
  });
});

describe('whether the phone can lock at all', () => {
  it('can, when a biometric is enrolled', async () => {
    expect(await canUseAppLock()).toBe(true);
  });

  it('can, when there is only a passcode — that is still proof of possession', async () => {
    localAuth.__test.hasHardware = false;
    localAuth.__test.isEnrolled = false;
    localAuth.__test.level = 1; // SecurityLevel.SECRET
    expect(await canUseAppLock()).toBe(true);
  });

  it('cannot, when the phone has no lock of any kind', async () => {
    // Nothing to prompt with, so the setting would be a switch that does
    // nothing. The UI greys it out on the strength of this.
    localAuth.__test.level = 0; // SecurityLevel.NONE
    expect(await canUseAppLock()).toBe(false);
  });
});

describe('when to put the lock back up', () => {
  const t = 1_000_000;

  it('does not lock an app that never left the foreground', () => {
    expect(shouldRelock(null, t)).toBe(false);
  });

  it('locks the instant the app stops being frontmost', () => {
    // No grace period, on purpose. This is a security app: any window in which
    // a phone someone else is holding still shows a pending request, and still
    // offers to unpair, is a window worth closing.
    expect(RELOCK_AFTER_MS).toBe(0);
    expect(shouldRelock(t, t)).toBe(true);
    expect(shouldRelock(t, t + 1)).toBe(true);
  });

  it('locks when the clock went backwards', () => {
    // A manual clock change, DST, or an NTP correction must not read as "no
    // time has passed" — that would hold the lock open indefinitely.
    expect(shouldRelock(t, t - 5_000)).toBe(true);
  });

  it('locks when a timestamp is nonsense', () => {
    expect(shouldRelock(NaN, t)).toBe(true);
    expect(shouldRelock(t, NaN)).toBe(true);
  });

  it('still honours a grace period if one is ever reinstated', () => {
    // The knob survives the decision, so changing our mind costs one number.
    expect(shouldRelock(t, t + 1_000, 30_000)).toBe(false);
    expect(shouldRelock(t, t + 30_000, 30_000)).toBe(true);
  });
});

describe('unlocking', () => {
  it('unlocks when the owner proves who they are', async () => {
    localAuth.__test.result = { success: true };
    expect(await unlockApp()).toEqual({ status: 'unlocked' });
  });

  it('stays locked when the prompt is cancelled', async () => {
    localAuth.__test.result = { success: false, error: 'user_cancel' };
    expect(await unlockApp()).toEqual({ status: 'refused', reason: 'user_cancel' });
  });

  it('stays locked on a failed match, and on an OS lockout', async () => {
    for (const error of ['authentication_failed', 'lockout', 'system_cancel']) {
      localAuth.__test.result = { success: false, error };
      const outcome = await unlockApp();
      expect(outcome.status).toBe('refused');
      expect(outcome.status === 'refused' && outcome.reason).toBe(error);
    }
  });

  it('never reports unlocked for any refusal', async () => {
    // The single property this whole module exists to hold.
    for (const error of [
      'user_cancel', 'app_cancel', 'system_cancel', 'authentication_failed',
      'lockout', 'timeout', 'unable_to_process', 'unknown', 'invalid_context',
    ]) {
      localAuth.__test.result = { success: false, error };
      expect((await unlockApp()).status).not.toBe('unlocked');
    }
  });

  it('lets the owner in when the phone has no lock configured', async () => {
    // Nothing to ask. Refusing entry here would strand someone with no way to
    // approve and no way to unpair — and the signing key is still OS-protected.
    localAuth.__test.level = 0; // SecurityLevel.NONE
    expect(await unlockApp()).toEqual({ status: 'unprotected' });
  });
});

describe('switching the lock off', () => {
  beforeEach(async () => {
    await setAppLockEnabled(true);
  });

  it('asks before turning it off', async () => {
    localAuth.__test.result = { success: true };
    const outcome = await disableAppLockWithAuth();

    expect(outcome.status).toBe('unlocked');
    expect(LocalAuthentication.authenticateAsync).toHaveBeenCalled();
    expect(await isAppLockEnabled()).toBe(false);
  });

  it('stays ON when the prompt is refused', async () => {
    // The attack this closes: nothing re-locks while the app stays in the
    // foreground, so a phone left unlocked on a desk could otherwise have its
    // lock removed — permanently and silently — by whoever picked it up.
    for (const error of ['user_cancel', 'authentication_failed', 'lockout']) {
      await setAppLockEnabled(true);
      localAuth.__test.result = { success: false, error };

      const outcome = await disableAppLockWithAuth();

      expect(outcome.status).toBe('refused');
      expect(await isAppLockEnabled()).toBe(true);
    }
  });

  it('turns off on a phone with no lock, rather than stranding the setting', async () => {
    // Nothing to prompt with, so requiring a prompt would make the setting
    // impossible to switch off — and it is doing nothing anyway.
    localAuth.__test.level = 0; // SecurityLevel.NONE
    const outcome = await disableAppLockWithAuth();

    expect(outcome.status).toBe('unprotected');
    expect(await isAppLockEnabled()).toBe(false);
  });
});

describe('what the owner is told when it fails', () => {
  it('names a lockout, because otherwise the app just looks broken', () => {
    // The OS has paused biometrics, not us. Without saying so, the only
    // reading available to the owner is that the app is at fault.
    expect(unlockFailureMessage('lockout')).toMatch(/passcode|wait/i);
  });

  it('explains a phone that no longer has a lock set up', () => {
    expect(unlockFailureMessage('passcode_not_set')).toMatch(/phone settings|switch the app lock off/i);
  });

  it('has something to say about an error it has never seen', () => {
    expect(unlockFailureMessage('something_new_from_a_future_os')).toBeTruthy();
  });
});
