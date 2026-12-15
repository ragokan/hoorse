// Android remote push (the source's push-notifications/ and notification-open/): registers the Expo push token
// with every connected host (session-context.tsx `startPushNotifications`), revokes it when a host is removed
// (host-runtime.ts `removeHost`), and opens the session a pressed notification names (NotificationOpenRouter).
// iOS, the Mac and the web do nothing, as in the source, where iOS remote push is off. The native side is
// ext/hoorse-push (FCM as nsh-extra's push provider); see README.md.
import { appInfo, effect, Notifications, platform, signal, Storage } from "nsh";
import type { Core, HostStore } from "../../core";
import { dismissMobileAgentList, hostIdForServerId, navigate, openSessionTarget, registerService } from "../../app";
import { loadPush } from "./native";
import { createNotificationOpenRouter, createPushOpenSource } from "./open";
import { PushTokens, revokeSubscription, startSubscription, type PushApi, type PushClient, type PushDeps } from "./subscriptions";

export { loadPush } from "./native";
export * from "./expo-token";
export * from "./open";
export * from "./subscriptions";

/** The host's DaemonClient (`HostConnection.daemonClient()`; fixtures' FakeLink has none). */
function pushClient(host: HostStore): PushClient | null {
  const link = host.link as { daemonClient?: () => PushClient | null };
  return typeof link.daemonClient === "function" ? link.daemonClient() : null;
}

export function pushDeps(push: PushApi): PushDeps {
  return {
    push,
    notifications: Notifications,
    storage: Storage,
    fetch: (url, init) => fetch(url, init),
    randomUUID: () => crypto.randomUUID(),
    // The Android package (Hoorse Beta's is its own): Expo looks up the FCM credentials by it.
    appId: appInfo().id ?? undefined,
  };
}

/**
 * Revokes this device's push token on the host and forgets it (`revokePushNotifications`). The source
 * revokes after the removal is saved, over the connection that showing it closes; here core closes the
 * connection as the removal lands, so call this just before `core.registry.removeHost(id)`.
 */
export async function revokePushNotifications(core: Core, hostId: string): Promise<void> {
  if (platform.os !== "android" || core.fixture) return;
  const host = core.host(hostId);
  const serverId = host?.serverId() ?? core.registry.entry(hostId)?.serverId;
  if (!serverId) return;
  await revokeSubscription({ storage: Storage }, { client: host ? pushClient(host) : null, serverId }).catch((error: unknown) =>
    console.warn("[PushNotifications] Failed to remove local push subscription", error),
  );
}

function PushService(props: { core: Core }) {
  const loaded = signal<{ deps: PushDeps; tokens: PushTokens } | null>(null);
  let disposed = false;
  void loadPush().then((push) => {
    if (!disposed && push) loaded.set({ deps: pushDeps(push), tokens: new PushTokens(pushDeps(push)) });
  });

  // Every connected host gets the token, again on each reconnect (startPushNotifications per connection).
  effect(() => {
    const state = loaded();
    if (!state) return;
    for (const host of props.core.hosts()) {
      effect(() => {
        if (!host.connected()) return;
        const serverId = host.serverId();
        const client = pushClient(host);
        if (!serverId || !client) return;
        return startSubscription(state.deps, state.tokens, { client, serverId });
      });
    }
  });

  // A press opens its session at once, or once its host can be named (openSessionTarget queues it until then).
  effect(() => {
    const state = loaded();
    if (!state) return;
    const router = createNotificationOpenRouter({
      source: createPushOpenSource(state.deps.push),
      // A named host that is offline reconnects; its session opens meanwhile.
      onTarget: (target) => {
        const hostId = hostIdForServerId(target.serverId);
        const host = hostId ? props.core.host(hostId) : undefined;
        if (host && !host.connected()) host.link.retry();
      },
      openSession: openSessionTarget,
      openHost: (serverId) => {
        const hostId = hostIdForServerId(serverId);
        if (!hostId) return;
        dismissMobileAgentList();
        navigate({ kind: "new", hostId });
      },
    });
    return router.start();
  });

  effect(() => () => {
    disposed = true;
    loaded()?.tokens.dispose();
  });
  return null;
}

/** Registers the push service (Android only; a fixture Core has no real hosts). Returns a remover. */
export function registerPushFeature(core: Core): () => void {
  if (platform.os !== "android" || core.fixture) return () => {};
  return registerService(() => <PushService core={core} />);
}
