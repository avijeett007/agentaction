/**
 * What stands in front of the app when the lock is on.
 *
 * It prompts once by itself, because an owner who has just opened the app to
 * answer something expects the prompt, not a button asking them to ask for it.
 * After a refusal it waits: repeatedly re-prompting a cancelled dialog is how
 * an app ends up fighting its owner, and on Android it walks straight into the
 * OS lockout.
 *
 * Deliberately says nothing about what is behind it. A lock screen that lists
 * "3 requests waiting, including a £4,000 payment" has given away most of what
 * it is for.
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { Lockup } from '../components/brand';
import { Button } from '../components/ui';
import { useScreenInsets } from '../components/ui';
import { unlockApp, unlockFailureMessage } from '../lib/applock';
import { palette, space, type as typeStyles } from '../lib/theme';

export function LockScreen({ onUnlocked }: { onUnlocked: () => void }) {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const insets = useScreenInsets();
  // StrictMode and a re-render must not fire two OS prompts at once; the
  // second lands on a dialog that is already up and resolves as a cancel.
  const prompting = useRef(false);

  const attempt = useCallback(async () => {
    if (prompting.current) return;
    prompting.current = true;
    setBusy(true);
    setMessage(null);
    try {
      const outcome = await unlockApp();
      // `unprotected` means the phone has no lock to prompt with. Letting the
      // owner in is the deliberate choice — see lib/applock.ts.
      if (outcome.status === 'unlocked' || outcome.status === 'unprotected') {
        onUnlocked();
        return;
      }
      setMessage(unlockFailureMessage(outcome.reason));
    } catch {
      setMessage('Something went wrong unlocking. Try again.');
    } finally {
      prompting.current = false;
      setBusy(false);
    }
  }, [onUnlocked]);

  // Prompt once on arrival, not on every render.
  useEffect(() => {
    void attempt();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <View
      style={[styles.root, { paddingTop: insets.top + space.xxl, paddingBottom: insets.bottom + space.xl }]}
      accessibilityViewIsModal
    >
      <View style={styles.middle}>
        <Lockup size={34} />
        <View style={styles.badge}>
          <Ionicons name="lock-closed" size={26} color={palette.muted} />
        </View>
        <Text style={styles.title}>Locked</Text>
        <Text style={styles.body}>Unlock to see and answer your approvals.</Text>
        {message ? <Text style={styles.problem}>{message}</Text> : null}
      </View>

      <View style={styles.actions}>
        <Button title="Unlock" icon="finger-print" tone="primary" busy={busy} onPress={attempt} />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: palette.ink,
    paddingHorizontal: space.xl,
    justifyContent: 'space-between',
  },
  middle: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: space.md },
  badge: {
    width: 56,
    height: 56,
    borderRadius: 28,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: palette.raised,
    marginTop: space.lg,
  },
  title: { ...typeStyles.title, color: palette.text, textAlign: 'center' },
  body: { ...typeStyles.body, color: palette.muted, textAlign: 'center' },
  problem: {
    ...typeStyles.meta,
    color: palette.deny,
    textAlign: 'center',
    marginTop: space.sm,
  },
  actions: { gap: space.sm },
});

/**
 * An opaque sheet for the moments the app is not frontmost but is not locked.
 *
 * There is exactly one such window, and it is deliberate: while our own
 * biometric sheet is up, the app is not "active" but the owner has not left, so
 * the lock stays down. Both platforms photograph the app for the task switcher
 * during that window, and the photograph would otherwise be of whatever is
 * underneath — a recipient, an amount.
 *
 * So the cover is unconditional whenever the lock is on and the app is not
 * active, with no exemption for our own prompt. It never prompts: covering
 * content and demanding a fingerprint are different jobs, and conflating them
 * is what made the first attempt at this re-lock mid-approval.
 */
export function PrivacyCover() {
  const insets = useScreenInsets();
  return (
    <View
      style={[styles.root, { paddingTop: insets.top + space.xxl, paddingBottom: insets.bottom + space.xl }]}
    >
      <View style={styles.middle}>
        <Lockup size={34} />
      </View>
    </View>
  );
}
