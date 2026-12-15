// The app's nshms (native/), which App.tsx loads at launch:
// `hoorse-crypto`, the encrypted routes' only crypto, and `hoorse-secure-store`, the Keychain or the
// Android Keystore. They're linked on macOS, iOS and Android (nsh.json "dependencies" targets).
// `hoorse-local-daemon`, the Mac app's access to the local daemon's processes and files (Settings ›
// Saved hosts › Local daemon), is linked on macOS only and loaded only there. `hoorse-android-task`, which
// moves the Android task to the background on a Back nothing consumed (src/app/platform/leave-app.ts), is
// linked on Android only.
// Elsewhere (the web) their `import()` would reject, so it isn't made: encrypted routes then fail
// with `E2eeUnavailableError` and secrets stay in Storage. The secure store is used only where it
// was built for this platform (`secureStoreFor`), never by the Mac's build that `nsh test` runs
// headless as iOS; the local daemon module likewise only where it was built for the Mac.
import { platform } from "nsh";
import type { HoorseAndroidTaskModule } from "hoorse-android-task";
import type { HoorseLocalDaemonModule } from "hoorse-local-daemon";
import type { NativeE2eeCrypto } from "./e2ee-primitives";
import { secureStoreFor, type SecureStoreModule } from "./secure-token-store";

/** What `hoorse-crypto` gives the text frame reader (src/core/hosts/text-frames.ts). */
export interface NativeTextFrames {
  inflateText(blocks: Uint8Array, dictionary: Uint8Array, length: number, checksum: number): Uint8Array;
}

export interface NativeModules {
  /** For `useNativeE2eeCrypto`. */
  crypto: NativeE2eeCrypto | null;
  /** For `useNativeTextFrames`: the same module. */
  textFrames: NativeTextFrames | null;
  /** For `createCore({ secureStore })`: the saved hosts' passwords and route headers. */
  secureStore: SecureStoreModule | null;
  /**
   * For `registerFeatures(core, { localDaemon })`: the Mac app runs the local daemon while open. Null
   * off the Mac, where the feature is unavailable.
   */
  localDaemon: HoorseLocalDaemonModule | null;
  /** For `configureLeaveApp`: Android's `moveTaskToBack`, for a Back nothing in the app consumed. */
  androidTask: HoorseAndroidTaskModule | null;
}

/** `hoorse-local-daemon` on the Mac it was built for (headless runs that play macOS get its fake Mac). */
async function loadLocalDaemonModule(): Promise<HoorseLocalDaemonModule | null> {
  if (platform.os !== "macos") return null;
  try {
    const { HoorseLocalDaemon } = await import("hoorse-local-daemon");
    return HoorseLocalDaemon.builtFor() === "macos" ? HoorseLocalDaemon : null;
  } catch {
    return null;
  }
}

export async function loadNativeModules(): Promise<NativeModules> {
  if (platform.os !== "macos" && platform.os !== "ios" && platform.os !== "android") return { crypto: null, textFrames: null, secureStore: null, localDaemon: null, androidTask: null };
  const [crypto, store, localDaemon, androidTask] = await Promise.allSettled([import("hoorse-crypto"), import("hoorse-secure-store"), loadLocalDaemonModule(), loadAndroidTaskModule()]);
  return {
    crypto: crypto.status === "fulfilled" ? crypto.value.HoorseCrypto : null,
    textFrames: crypto.status === "fulfilled" ? crypto.value.HoorseCrypto : null,
    secureStore: store.status === "fulfilled" ? secureStoreFor(store.value.HoorseSecureStore) : null,
    localDaemon: localDaemon.status === "fulfilled" ? localDaemon.value : null,
    androidTask: androidTask.status === "fulfilled" ? androidTask.value : null,
  };
}

/** `hoorse-android-task` on Android, or null (the module is missing or the platform is not Android). */
async function loadAndroidTaskModule(): Promise<HoorseAndroidTaskModule | null> {
  if (platform.os !== "android") return null;
  try {
    const { HoorseAndroidTask } = await import("hoorse-android-task");
    return HoorseAndroidTask;
  } catch {
    return null;
  }
}

/** The Mac's `hoorse-local-daemon` for a dev entry or test app (the fake Mac in headless runs), or null. */
export const loadLocalDaemonNativeModule = loadLocalDaemonModule;
