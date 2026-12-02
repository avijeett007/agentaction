/**
 * The whole app: two tabs and a small pushed-screen stack.
 *
 * There is no navigation library on purpose. Six screens and one level of
 * depth do not need one, and a hand-rolled stack keeps the notification
 * deep-link (open *this* request on *that* account) to three lines rather than
 * a linking configuration.
 *
 * `SafeAreaProvider` wraps everything because every screen below measures the
 * system insets itself. Without it `useSafeAreaInsets` reports zero, and on a
 * foldable that puts the tab bar under the gesture bar, where it cannot be
 * tapped at all.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState, StyleSheet, View } from 'react-native';
import { StatusBar } from 'expo-status-bar';
import { SafeAreaProvider, initialWindowMetrics } from 'react-native-safe-area-context';
import type { Account } from './lib/accounts';
import { listAccounts } from './lib/accounts';
import { usePendingRequests } from './lib/pending';
import {
  addRequestOpenListener,
  configureNotificationHandler,
  getInitialRequestTarget,
  syncPushToken,
} from './lib/push';
import type { RequestTarget } from './lib/push';
import { palette } from './lib/theme';
import { Loading } from './components/ui';
import { TabBar } from './components/TabBar';
import type { TabKey } from './components/TabBar';
import { isAppLockEnabled } from './lib/applock';
import { osPromptInFlight } from './lib/osPrompt';
import { AboutScreen } from './screens/AboutScreen';
import { AccountsScreen } from './screens/AccountsScreen';
import { LockScreen, PrivacyCover } from './screens/LockScreen';
import { PairScreen } from './screens/PairScreen';
import { PendingScreen } from './screens/PendingScreen';
import { RequestScreen } from './screens/RequestScreen';
import { SettingsScreen } from './screens/SettingsScreen';

configureNotificationHandler();

type Pushed =
  | { name: 'pair' }
  | { name: 'about' }
  | { name: 'request'; deviceId: string; requestId: string }
  | { name: 'settings'; deviceId: string };

export default function App() {
  return (
    <SafeAreaProvider initialMetrics={initialWindowMetrics}>
      <StatusBar style="light" />
      <Root />
    </SafeAreaProvider>
  );
}

/**
 * The optional app lock, as React sees it.
 *
 * It locks the moment the app stops being frontmost — no grace period. This is
 * a security app: any window in which a phone someone else is holding still
 * shows a pending request, and still offers to unpair, is a window worth
 * closing. Locking on the way OUT also means the screenshot both platforms take
 * for the task switcher is of the lock screen, so the switcher cannot be used
 * to read a recipient or an amount without unlocking.
 *
 * The one exception is our own OS biometric sheet, which takes focus exactly
 * like a user leaving would. Without `osPromptInFlight`, tapping Approve would
 * lock the app and unlocking would raise the sheet again, forever.
 *
 * `locked === null` means "not decided yet" and renders nothing but the loading
 * state. Starting at `false` would flash the waiting list — with its recipients
 * and amounts — for a frame before the lock arrived.
 */
function useAppLock() {
  const [locked, setLocked] = useState<boolean | null>(null);
  /** Not active, but not locked either — the window our own sheet creates. */
  const [covered, setCovered] = useState(false);
  const enabled = useRef(false);
  const leftAt = useRef<number | null>(null);

  useEffect(() => {
    void isAppLockEnabled().then(on => {
      enabled.current = on;
      setLocked(on);
    });
  }, []);

  useEffect(() => {
    const sub = AppState.addEventListener('change', next => {
      if (next === 'active') {
        const wasAway = leftAt.current !== null;
        leftAt.current = null;
        setCovered(false);
        // Checked on the way IN as well as the way out. Leaving while our own
        // sheet was up skips the lock by design; if the owner really did go
        // elsewhere, that skip would otherwise never be made good.
        if (wasAway && enabled.current && !osPromptInFlight()) setLocked(true);
        return;
      }

      if (leftAt.current === null) leftAt.current = Date.now();
      if (!enabled.current) return;

      // Covered unconditionally, including during our own prompt: this is what
      // the task switcher gets to photograph, and the photograph is taken
      // whether or not we consider the owner to have left.
      setCovered(true);
      // Locked unless the only reason we lost focus is a sheet we raised.
      if (!osPromptInFlight()) setLocked(true);
    });
    return () => sub.remove();
  }, []);

  const unlock = useCallback(() => setLocked(false), []);
  /** Keeps the lock honest when the setting changes mid-session. */
  const setEnabled = useCallback((on: boolean) => {
    enabled.current = on;
    if (!on) setLocked(false);
  }, []);
  return { locked, covered, unlock, setEnabled };
}

function Root() {
  const [accounts, setAccounts] = useState<Account[] | null>(null);
  const [tab, setTab] = useState<TabKey>('pending');
  const [pushed, setPushed] = useState<Pushed | null>(null);
  const lock = useAppLock();

  const pending = usePendingRequests(accounts ?? EMPTY_ACCOUNTS);

  const refresh = useCallback(async () => {
    const next = await listAccounts();
    setAccounts(next);
    return next;
  }, []);

  /** Opens a request from a notification, but only for an account we still hold. */
  const openTarget = useCallback((target: RequestTarget, known: Account[]) => {
    if (!known.some(a => a.deviceId === target.deviceId)) return;
    setPushed({ name: 'request', deviceId: target.deviceId, requestId: target.requestId });
  }, []);

  useEffect(() => {
    void (async () => {
      const loaded = await refresh();
      // Fire and forget: a failed token sync must not hold up the first screen.
      // Whatever went wrong is recorded and shown in Settings → Notifications.
      void syncPushToken(loaded);

      // A notification may have cold-started the app.
      const initial = await getInitialRequestTarget();
      if (initial) openTarget(initial, loaded);
    })();
  }, [refresh, openTarget]);

  useEffect(() => {
    return addRequestOpenListener(target => {
      // Read the list at tap time: the app may have paired since mount.
      void listAccounts().then(known => openTarget(target, known));
    });
  }, [openTarget]);

  // Before anything else, including the account load: whatever is behind the
  // lock must never render, not even for the frame it takes to decide.
  if (lock.locked === null) {
    return (
      <View style={styles.flex}>
        <Loading label="Opening AgentAction…" />
      </View>
    );
  }
  if (lock.locked) {
    return (
      <View style={styles.flex}>
        <LockScreen onUnlocked={lock.unlock} />
      </View>
    );
  }

  // Not locked, but not frontmost either: show the cover, so the snapshot the
  // OS is taking right now is of this and not of someone's approval.
  if (lock.covered) {
    return (
      <View style={styles.flex}>
        <PrivacyCover />
      </View>
    );
  }

  if (accounts === null) {
    return (
      <View style={styles.flex}>
        <Loading label="Opening AgentAction…" />
      </View>
    );
  }

  const pushedAccount =
    pushed && (pushed.name === 'request' || pushed.name === 'settings')
      ? accounts.find(a => a.deviceId === pushed.deviceId)
      : undefined;

  // A pushed screen whose account has gone (unpaired elsewhere) falls back to
  // the tabs rather than rendering against nothing.
  if (pushed && (pushed.name === 'request' || pushed.name === 'settings') && !pushedAccount) {
    setPushed(null);
  }

  if (pushed?.name === 'pair') {
    return (
      <View style={styles.flex}>
        <PairScreen
          onCancel={() => setPushed(null)}
          onPaired={async () => {
            await refresh();
            await pending.reload();
            setPushed(null);
            setTab('accounts');
          }}
        />
      </View>
    );
  }

  if (pushed?.name === 'about') {
    return (
      <View style={styles.flex}>
        <AboutScreen onBack={() => setPushed(null)} />
      </View>
    );
  }

  if (pushed?.name === 'request' && pushedAccount) {
    return (
      <View style={styles.flex}>
        <RequestScreen
          account={pushedAccount}
          requestId={pushed.requestId}
          onBack={() => setPushed(null)}
          onDecided={async () => {
            setPushed(null);
            await pending.reload();
          }}
        />
      </View>
    );
  }

  if (pushed?.name === 'settings' && pushedAccount) {
    return (
      <View style={styles.flex}>
        <SettingsScreen
          account={pushedAccount}
          onBack={() => setPushed(null)}
          onChanged={refresh}
          onAbout={() => setPushed({ name: 'about' })}
          onUnpaired={async () => {
            await refresh();
            await pending.reload();
            setPushed(null);
          }}
        />
      </View>
    );
  }

  return (
    <View style={styles.flex}>
      <View style={styles.flex}>
        {tab === 'pending' ? (
          <PendingScreen
            accounts={accounts}
            pending={pending}
            onPair={() => setPushed({ name: 'pair' })}
            onOpen={(account, requestId) =>
              setPushed({ name: 'request', deviceId: account.deviceId, requestId })
            }
          />
        ) : (
          <AccountsScreen
            accounts={accounts}
            onPair={() => setPushed({ name: 'pair' })}
            onAbout={() => setPushed({ name: 'about' })}
            onOpenAccount={account => setPushed({ name: 'settings', deviceId: account.deviceId })}
            onLockSettingChanged={lock.setEnabled}
          />
        )}
      </View>
      <TabBar tab={tab} onSelect={setTab} waitingCount={pending.items.length} />
    </View>
  );
}

/** A stable empty list, so the pending hook does not refetch on every render. */
const EMPTY_ACCOUNTS: Account[] = [];

const styles = StyleSheet.create({
  flex: { flex: 1, backgroundColor: palette.ink },
});
