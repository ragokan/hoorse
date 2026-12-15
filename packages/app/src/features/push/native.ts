// nsh-extra's `Push` on Android (ext/hoorse-push as its FCM provider): loaded with `import()`, which rejects
// where nsh-extra is not linked. iOS links nsh-extra too, for the download service's `Share` (nsh.json
// `"targets": ["android", "ios"]`), but only Android loads Push here, so iOS, the Mac, the web and headless runs
// register nothing, as the source's index.ios.ts / index.web.ts.
import { platform } from "nsh";
import type { PushApi } from "./subscriptions";

/** nsh-extra's `Push` when remote notifications work here (`Push.available()`), else null. */
export async function loadPush(): Promise<PushApi | null> {
  if (platform.os !== "android") return null;
  try {
    // @ts-ignore: nsh-extra's declarations exist once nsh.json lists it.
    const mod = (await import("nsh-extra")) as { Push?: PushApi };
    const push = mod.Push;
    return push && (await push.available()) ? push : null;
  } catch (error) {
    console.warn("[PushNotifications] nsh-extra push is not linked", error);
    return null;
  }
}
