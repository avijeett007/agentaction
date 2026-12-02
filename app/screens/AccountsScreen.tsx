/** Every account this phone is paired with, each in its agency's colour. */
import { useCallback, useEffect, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import type { Account } from '../lib/accounts';
import {
  canUseAppLock,
  disableAppLockWithAuth,
  isAppLockEnabled,
  setAppLockEnabled,
  unlockApp,
  unlockFailureMessage,
} from '../lib/applock';
import { DESCRIPTOR, SLOGAN, palette, themeFor, type } from '../lib/theme';
import {
  AppHeader,
  Button,
  Card,
  EmptyState,
  Heading,
  Row,
  Screen,
  SectionLabel,
  StatusLine,
} from '../components/ui';

export function AccountsScreen({
  accounts,
  onPair,
  onAbout,
  onOpenAccount,
  onLockSettingChanged,
}: {
  accounts: Account[];
  onPair: () => void;
  onAbout: () => void;
  onOpenAccount: (account: Account) => void;
  /** So the privacy cover knows about a change made during this session. */
  onLockSettingChanged: (enabled: boolean) => void;
}) {
  const empty = accounts.length === 0;

  return (
    <View style={styles.flex}>
      {/* The one place the app says what it is. Once accounts exist, the
          descriptor goes: the owner knows by then. */}
      <AppHeader subtitle={SLOGAN} descriptor={empty ? DESCRIPTOR : undefined} />
      <Screen>
        {empty ? (
          <EmptyState
            icon="qr-code-outline"
            title="Pair this phone"
            action={
              <Button title="Pair a phone" tone="primary" icon="qr-code-outline" onPress={onPair} />
            }
          >
            In your portal, open Approvals and choose “Add a phone”. Scan the code it shows and
            this phone becomes the last step before an agent can act.
          </EmptyState>
        ) : (
          <>
            <SectionLabel>
              {accounts.length === 1 ? 'Paired account' : `Paired accounts · ${accounts.length}`}
            </SectionLabel>
            {accounts.map(account => {
              const accent = themeFor(account.brand).legible;
              return (
                <Row
                  key={account.deviceId}
                  tone={accent}
                  title={account.brand.name}
                  subtitle={account.subjectLabel}
                  meta={
                    account.approvalKeyMode === 'app-gated'
                      ? `${account.deviceLabel} · no hardware lock`
                      : account.deviceLabel
                  }
                  onPress={() => onOpenAccount(account)}
                  accessibilityLabel={`${account.brand.name}, ${account.subjectLabel}. Open settings.`}
                />
              );
            })}
            <Button title="Pair another account" icon="add" onPress={onPair} />
          </>
        )}

        <AppLockCard onChanged={onLockSettingChanged} />

        <Button
          title="About AgentAction"
          tone="ghost"
          icon="information-circle-outline"
          onPress={onAbout}
        />
      </Screen>
    </View>
  );
}

/**
 * The app lock, which is install-wide rather than per account — which is why it
 * lives here and not on an account's settings screen.
 *
 * Switching it ON prompts first. Saving the setting and only discovering at the
 * next launch that the phone will not accept your face is how a lock becomes a
 * lockout, and this is an app someone opens because something is waiting.
 */
function AppLockCard({ onChanged }: { onChanged: (enabled: boolean) => void }) {
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const [available, setAvailable] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  useEffect(() => {
    void (async () => {
      const [on, can] = await Promise.all([isAppLockEnabled(), canUseAppLock()]);
      setEnabled(on);
      setAvailable(can);
    })();
  }, []);

  const toggle = useCallback(async () => {
    setBusy(true);
    setProblem(null);
    try {
      if (enabled) {
        // Asks first. Being inside the app is not proof of being the owner —
        // nothing re-locks while it stays in the foreground, so a phone left
        // on a desk could otherwise have its lock removed by whoever picks it up.
        const off = await disableAppLockWithAuth();
        if (off.status === 'refused') {
          setProblem(unlockFailureMessage(off.reason));
          return;
        }
        setEnabled(false);
        onChanged(false);
        return;
      }
      // Prove it works before committing to it.
      const outcome = await unlockApp();
      if (outcome.status === 'refused') {
        setProblem(unlockFailureMessage(outcome.reason));
        return;
      }
      await setAppLockEnabled(true);
      setEnabled(true);
      onChanged(true);
      // Deliberately does NOT lock right now. The owner authenticated a second
      // ago to get here; throwing the lock screen up and prompting again is a
      // second dialog for no new information. It takes effect on the next
      // return to the app, which is when it is actually protecting something.
    } catch {
      setProblem('Could not change the app lock. Try again.');
    } finally {
      setBusy(false);
    }
  }, [enabled, onChanged]);

  if (enabled === null || available === null) return null;

  return (
    <Card>
      <Heading>App lock</Heading>
      <StatusLine
        label="Status"
        value={
          !available ? 'Unavailable on this phone'
          : enabled ? 'On — unlock required to open'
          : 'Off'
        }
        colour={enabled && available ? palette.approve : palette.muted}
        icon={enabled && available ? 'lock-closed' : 'lock-open-outline'}
      />
      <Text style={type.meta}>
        Approving and denying always ask for Face ID or a fingerprint, lock or no lock. This adds
        the same check to opening the app — so a request you have not answered yet, and unpairing,
        are not readable by whoever happens to be holding your phone.
      </Text>
      {!available ? (
        <Text style={type.meta}>
          This phone has no screen lock set up, so there is nothing to unlock with. Add a passcode,
          pattern or biometric in your phone settings and this becomes available.
        </Text>
      ) : (
        <Button
          title={enabled ? 'Turn the app lock off' : 'Turn the app lock on'}
          icon={enabled ? 'lock-open-outline' : 'lock-closed'}
          busy={busy}
          disabled={busy}
          onPress={toggle}
        />
      )}
      {problem ? <Text style={styles.problem}>{problem}</Text> : null}
    </Card>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1, backgroundColor: palette.ink },
  problem: { ...type.meta, color: palette.deny },
});
