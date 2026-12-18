// Android asks through native/hoorse-android-task before dialing a non-loopback host.
// DNS and routing decide whether an address needs local access, including IPv6 and VPN routes.
import { platform } from "nsh";
import { AlertDialog } from "nsh/base";
import { AppSettings } from "nsh/mobile";
import { APP_NAME } from "../native/app-channel";

/** A permission's state, in NSH's Android spelling (`nsh::permissions::Permission::as_str`). */
export type LocalNetworkPermissionState = "granted" | "denied" | "default" | "undeclared" | "unavailable";

/** One action of the guidance alert. */
export interface LocalNetworkAlertAction {
  id: string;
  label: string;
  role?: "cancel" | "default" | "destructive";
}

/** What the guidance alert shows. */
export interface LocalNetworkAlertOptions {
  title: string;
  description: string;
  actions: LocalNetworkAlertAction[];
}

/** The platform pieces the flow needs; the default port is built below, tests give a fake. */
export interface LocalNetworkPermissionPort {
  isAndroid(): boolean;
  state(): Promise<LocalNetworkPermissionState>;
  request(): Promise<LocalNetworkPermissionState>;
  alert(options: LocalNetworkAlertOptions): Promise<string | null>;
  openSettings(): Promise<void>;
}

/** `hoorse-android-task`'s permission answers, when the linked module has them. */
export interface LocalNetworkNativeModule {
  localNetworkPermissionState?: () => Promise<string>;
  requestLocalNetworkPermission?: () => Promise<string>;
}

export class LocalNetworkPermissionError extends Error {
  constructor(
    message = `Allow Nearby devices in Android settings so ${APP_NAME} can connect to your computer on the local network, then retry the connection.`,
  ) {
    super(message);
    this.name = "LocalNetworkPermissionError";
  }
}

/** The hostname in a TCP endpoint or WebSocket URL. */
export function endpointHostname(endpoint: string): string | null {
  const trimmed = endpoint.trim();
  if (!trimmed) return null;
  try {
    return new URL(trimmed.includes("://") ? trimmed : `http://${trimmed}`).hostname.toLowerCase() || null;
  } catch {
    return null;
  }
}

function isLoopback(hostname: string): boolean {
  // The default's rule (local-network-permission.ts): localhost, ::1 (URL keeps the brackets),
  // any 127.x. DNS and routing decide locality beyond that (tailnet names included), so any
  // other hostname asks.
  return hostname === "localhost" || hostname === "[::1]" || hostname === "::1" || /^127\.\d+\.\d+\.\d+$/.test(hostname);
}

function normalizeState(value: string): LocalNetworkPermissionState {
  switch (value) {
    case "granted":
    case "denied":
    case "default":
    case "undeclared":
      return value;
    case "never_ask_again":
      return "denied";
    default:
      return "unavailable";
  }
}

let nativeModule: LocalNetworkNativeModule | null = null;

/** App.tsx gives the loaded `hoorse-android-task` module alongside leave-app's; tests pass null. */
export function configureLocalNetworkPermissionModule(next: LocalNetworkNativeModule | null): void {
  nativeModule = next;
}

const defaultPort: LocalNetworkPermissionPort = {
  isAndroid: () => platform.os === "android",
  async state(): Promise<LocalNetworkPermissionState> {
    if (!nativeModule?.localNetworkPermissionState) return "unavailable";
    try {
      return normalizeState(await nativeModule.localNetworkPermissionState());
    } catch {
      return "unavailable";
    }
  },
  async request(): Promise<LocalNetworkPermissionState> {
    if (!nativeModule?.requestLocalNetworkPermission) return "unavailable";
    try {
      return normalizeState(await nativeModule.requestLocalNetworkPermission());
    } catch {
      return "unavailable";
    }
  },
  alert: (options) =>
    AlertDialog.show({
      title: options.title,
      description: options.description,
      actions: options.actions.map((action) => ({ id: action.id, label: action.label, role: action.role ?? "default" })),
    }).then((result) => result.action ?? null),
  async openSettings(): Promise<void> {
    const result = await AppSettings.open();
    if (!result.opened) throw new Error("Android settings did not open.");
  },
};

let port: LocalNetworkPermissionPort = defaultPort;
let pendingRequest: Promise<void> | null = null;
let denied = false;
const REQUEST_TIMEOUT_MS = 30_000;

/**
 * Swaps the port (tests): the refusal state belongs to the environment that refused, so a swap
 * starts the flow clean. Returns a restorer with the same rule.
 */
export function configureLocalNetworkPermission(next: LocalNetworkPermissionPort): () => void {
  const previous = port;
  port = next;
  denied = false;
  pendingRequest = null;
  return () => {
    port = previous;
    denied = false;
    pendingRequest = null;
  };
}

const GUIDANCE = {
  title: "Allow local network access",
  description:
    `Allow Nearby devices in Android settings so ${APP_NAME} can connect to your computer on the local network, then retry the connection.`,
  actions: [
    { id: "cancel", label: "Cancel", role: "cancel" },
    { id: "retry", label: "Retry" },
    { id: "settings", label: "Open settings" },
  ],
} satisfies LocalNetworkAlertOptions;

async function requestAccess(active: LocalNetworkPermissionPort, signal: AbortSignal): Promise<void> {
  const state = await active.state();
  signal.throwIfAborted();
  if (state === "granted" || state === "undeclared") {
    denied = false;
    return;
  }
  if (denied) throw new LocalNetworkPermissionError();
  const answer = await active.request();
  signal.throwIfAborted();
  // A missing activity or JNI error doesn't tell us whether the OS granted access.
  const result = answer === "unavailable" ? await active.state() : answer;
  signal.throwIfAborted();
  if (result === "granted" || result === "undeclared") return;
  // If the system couldn't show the prompt, fail the dial but let the next connection ask.
  denied = answer !== "unavailable";
  // The alert does not hold the connect: the refusal fails it now (the host shows the error),
  // and the alert's Retry asks again in the background, as the default's Alert.alert did. The
  // next connect attempt (a manual retry, a probe) finds the grant, or the refusal flag.
  void active
    .alert(GUIDANCE)
    .then(async (action) => {
      if (action === "retry") {
        denied = false;
        // A refusal shows this alert again from inside the call, and the connection attempt that follows reports it.
        await requestLocalNetworkAccess(active).catch(() => undefined);
      } else if (action === "settings") {
        try {
          await active.openSettings();
        } catch {
          await active
            .alert({
              title: "Error",
              description: `Unable to open Android settings. Open ${APP_NAME} app permissions from Android Settings.`,
              actions: [{ id: "ok", label: "OK" }],
            })
            .catch(() => undefined);
        }
      }
    })
    .catch(() => undefined);
  throw new LocalNetworkPermissionError();
}

function requestLocalNetworkAccess(active: LocalNetworkPermissionPort): Promise<void> {
  // Multiple saved hosts can begin probing together on startup.
  if (pendingRequest) return pendingRequest;
  // A missing native callback must neither hold saved connections forever nor apply a stale
  // refusal after a new request starts. Individual probes can stop waiting earlier.
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      const error = new LocalNetworkPermissionError("Timed out waiting for Nearby devices permission. Try connecting again.");
      controller.abort(error);
      reject(error);
    }, REQUEST_TIMEOUT_MS);
  });
  const request = Promise.race([requestAccess(active, controller.signal), deadline]).finally(() => {
    clearTimeout(timer);
    if (pendingRequest === request) pendingRequest = null;
  });
  pendingRequest = request;
  return request;
}

export interface LocalNetworkPermissionOptions {
  /** Ask again even though an earlier refusal is on record (an explicit add-host retry). */
  retryAfterDenial?: boolean;
}

/**
 * Asks for local-network access when `endpoint` is not this device, on Android only. Resolves
 * when access is granted or the permission does not apply (off Android, loopback, undeclared);
 * rejects with `LocalNetworkPermissionError` when access cannot be confirmed.
 */
export async function ensureLocalNetworkPermission(
  endpoint: string,
  options?: LocalNetworkPermissionOptions,
): Promise<void> {
  if (!port.isAndroid() || !endpoint.trim()) return;
  const hostname = endpointHostname(endpoint);
  // Only a known loopback can skip the gate. URL may not accept a link-local zone ID.
  if (hostname && isLoopback(hostname)) return;
  if (options?.retryAfterDenial) denied = false;
  await requestLocalNetworkAccess(port);
}
