// Only Android registers; iOS, the Mac and the web register nothing. The Expo push token is cached per
// server (`@hoorse:expo-push-token:<serverId>`), registered on every connect and revoked with the host.
// expo-notifications' parts are ours: the permission (NSH `Notifications`), the FCM token (nsh-extra
// `Push` over ext/hoorse-push, which also creates the "default" channel before it registers), the Expo
// token (expo-token.ts) and, as expo's DevicePushTokenAutoRegistration does, a token FCM changes posted
// to Expo again. Each registration says whether the host pushes this device the Board's alerts (`boardAlerts`,
// board-alerts.ts); a change of that flag registers again.
import { computed, effect } from "nsh";
import { EXPO_APP_ID, EXPO_PROJECT_ID, fetchExpoPushToken, type FetchLike } from "./expo-token";

const STORAGE_PREFIX = "@hoorse:expo-push-token:";
/** expo-notifications' InstallationId: one UUID per installation, the `deviceId` Expo keys the token by. */
export const INSTALLATION_ID_KEY = "@hoorse:push-installation-id";

export function storageKey(serverId: string): string {
  return `${STORAGE_PREFIX}${serverId}`;
}

/** The part of nsh-extra's `Push` used here; tests pass a fake. */
export interface PushApi {
  available(): Promise<boolean>;
  register(): Promise<{ token: string }>;
  on(event: "token", listener: (event: { token: string }) => void): () => void;
  on(event: "press", listener: (event: { id?: string; threadId?: string; payload: unknown }) => void): () => void;
}

export type PermissionState = "default" | "granted" | "denied" | "unavailable";

export interface PushDeps {
  push: PushApi;
  notifications: { permission(): Promise<PermissionState>; requestPermission(): Promise<PermissionState> };
  storage: {
    getItem(key: string): Promise<string | null>;
    setItem(key: string, value: string): Promise<void>;
    removeItem(key: string): Promise<void>;
  };
  fetch: FetchLike;
  randomUUID(): string;
  projectId?: string;
  appId?: string;
}

/** The DaemonClient calls the source makes (`registerPushToken`, `unregisterPushToken`, connection status). */
export interface PushClient {
  readonly isConnected: boolean;
  registerPushToken(token: string, options?: { boardAlerts?: boolean }): void;
  unregisterPushToken(token: string): Promise<void>;
  subscribeConnectionStatus(listener: (state: { status: string }) => void): () => void;
}

async function readToken(deps: PushDeps, key: string): Promise<string | null> {
  const raw = await deps.storage.getItem(key).catch(() => null);
  const trimmed = typeof raw === "string" ? raw.trim() : "";
  return trimmed ? trimmed : null;
}

/**
 * The tokens of this app run: FCM's (one `Push.register()` per run, as nsh-extra asks, then each token FCM
 * changes) and the Expo token made from it, fetched once per FCM token for every server.
 */
export class PushTokens {
  private fcm: Promise<string> | null = null;
  private expo: { fcm: string; token: Promise<string> } | null = null;
  private readonly changes = new Set<() => void>();
  private stopToken: (() => void) | null = null;

  constructor(private readonly deps: PushDeps) {}

  /** Calls `listener` when FCM changes the token (the Expo token is fetched again). */
  onChange(listener: () => void): () => void {
    this.changes.add(listener);
    return () => this.changes.delete(listener);
  }

  fcmToken(): Promise<string> {
    if (!this.fcm) {
      this.listen();
      const asked = this.deps.push.register().then(({ token }) => token.trim());
      this.fcm = asked;
      // A failed registration is asked again by the next connect.
      asked.catch(() => {
        if (this.fcm === asked) this.fcm = null;
      });
    }
    return this.fcm;
  }

  async expoToken(): Promise<string> {
    const fcm = await this.fcmToken();
    if (!fcm) return "";
    if (this.expo?.fcm !== fcm) {
      const token = this.installationId().then((deviceId) =>
        fetchExpoPushToken(
          { deviceToken: fcm, deviceId, projectId: this.deps.projectId ?? EXPO_PROJECT_ID, appId: this.deps.appId ?? EXPO_APP_ID },
          this.deps.fetch,
        ),
      );
      const entry = { fcm, token };
      this.expo = entry;
      token.catch(() => {
        if (this.expo === entry) this.expo = null;
      });
    }
    return (await this.expo!.token).trim();
  }

  dispose(): void {
    this.stopToken?.();
    this.stopToken = null;
    this.changes.clear();
  }

  private listen(): void {
    if (this.stopToken) return;
    try {
      const stop = this.deps.push.on("token", ({ token }) => {
        const next = typeof token === "string" ? token.trim() : "";
        if (!next) return;
        void (this.fcm ?? Promise.resolve("")).catch(() => "").then((current) => {
          if (current === next) return;
          this.fcm = Promise.resolve(next);
          for (const listener of [...this.changes]) listener();
        });
      });
      this.stopToken = typeof stop === "function" ? stop : () => {};
    } catch {
      this.stopToken = () => {};
    }
  }

  private async installationId(): Promise<string> {
    const saved = await readToken(this.deps, INSTALLATION_ID_KEY);
    if (saved) return saved;
    const id = this.deps.randomUUID();
    await this.deps.storage.setItem(INSTALLATION_ID_KEY, id).catch(() => {});
    return id;
  }
}

async function ensurePushPermission(deps: PushDeps): Promise<boolean> {
  const existing = await deps.notifications.permission();
  if (existing === "granted") return true;
  // "denied": Android asks no more (expo's canAskAgain false); "unavailable": no notifications here.
  if (existing !== "default") return false;
  return (await deps.notifications.requestPermission()) === "granted";
}

export async function resolveToken(deps: PushDeps, tokens: PushTokens, serverId: string): Promise<string | null> {
  const key = storageKey(serverId);
  const cached = await readToken(deps, key);
  if (!(await ensurePushPermission(deps))) {
    await deps.storage.removeItem(key).catch(() => {});
    return null;
  }
  const token = await tokens.expoToken();
  if (!token) return cached;
  // A token the disk refuses to keep still registers.
  await deps.storage.setItem(key, token).catch(() => {});
  return token;
}

export function startSubscription(
  deps: PushDeps,
  tokens: PushTokens,
  input: { client: PushClient; serverId: string; boardAlerts?: boolean },
): () => void {
  let stopped = false;
  let token: string | null = null;
  const register = () => {
    if (!stopped && token && input.client.isConnected) input.client.registerPushToken(token, { boardAlerts: input.boardAlerts === true });
  };
  const resolve = () =>
    resolveToken(deps, tokens, input.serverId)
      .then((resolved) => {
        if (stopped || resolved === token) return undefined;
        token = resolved;
        register();
        return undefined;
      })
      .catch((error: unknown) => console.warn("[PushNotifications] Failed to register push token", error));

  void resolve();
  const unsubscribe = input.client.subscribeConnectionStatus((state) => {
    if (state.status === "connected") register();
  });
  const stopChanges = tokens.onChange(() => void resolve());

  return () => {
    stopped = true;
    unsubscribe();
    stopChanges();
  };
}

/**
 * One connected host's subscription, started again with the new flag whenever `boardAlerts` (tracked) changes, so the
 * host learns at once that it now alerts this device about the Board, or no longer does. Call it inside an owner (an
 * effect): its subscription ends with it.
 */
export function hostSubscription(
  deps: PushDeps,
  tokens: PushTokens,
  input: { client: PushClient; serverId: string; boardAlerts: () => boolean },
): void {
  const boardAlerts = computed(input.boardAlerts);
  effect(() => startSubscription(deps, tokens, { client: input.client, serverId: input.serverId, boardAlerts: boardAlerts() }));
}

export async function revokeSubscription(deps: Pick<PushDeps, "storage">, input: { client: PushClient | null; serverId: string }): Promise<void> {
  const key = storageKey(input.serverId);
  const token = await readToken(deps as PushDeps, key);
  if (token && input.client?.isConnected) {
    try {
      await input.client.unregisterPushToken(token);
    } catch (error) {
      console.warn("[PushNotifications] Failed to revoke push token", error);
    }
  }
  await deps.storage.removeItem(key);
}
