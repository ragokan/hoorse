// Hoorse: the macOS client of Hoorse (the NSH app). The shell (window, layout, routes, actions) is src/app,
// the data layer src/core, the styled controls src/ui. See src/app/README.md.
// First, before anything else loads: the Intl fallbacks (src/core/intl.ts), as an extra guard.
// The dev bundle (nsh dev, nsh run) resolves an import through a re-exporting module to the
// module that defines the name, skipping that module's side-effect imports, so the vendored
// session-notification module (which builds an Intl.Segmenter when it loads) could evaluate
// before the fallback. src/core/notifications.ts declares its vendored functions instead of
// re-exporting them for the same reason; this import keeps the entry safe regardless.
import "./src/core/intl";
import { mount, platform } from "nsh";
import { trustme } from "#trustme";
import {
  createCore,
  readAppState,
  useNativeE2eeCrypto,
  useNativeTextFrames,
  watchAppState,
  type Core,
} from "./src/core";
import { loadNativeModules } from "./src/core/native";
import { configureLeaveApp } from "./src/app/platform/leave-app";
import { configureLocalNetworkPermissionModule } from "./src/core/hosts/local-network-permission";
import { includeLocalHost, localDaemonFor } from "./src/core/hosts/local-policy";
import { createCoreReloader, HoorseApp, registerReloadFlush } from "./src/app";
import { prepareBundledFonts } from "./src/ui/appearance";
import { flushComposerDrafts } from "./src/features/composer";
import { captureReadingPositions } from "./src/features/timeline";
import { registerFeatures } from "./src/features";

const natives = await loadNativeModules();
// The first encrypted route checks it against the known answers; without it (the web) or when it
// fails, encrypted routes fail with the reason. Trustme's web shell supplies the browser's
// pure-JS primitives (src/trustme/web/e2ee.ts) in place of the native module.
if (platform.os === "web" && trustme?.web) await trustme.web.installE2ee();
else useNativeE2eeCrypto(natives.crypto);
// The same module inflates the daemon's compressed text frames (src/core/hosts/text-frames.ts); without it the hello doesn't offer them.
useNativeTextFrames(natives.textFrames);
// Android's Back that nothing in the app consumed moves the task to the background (src/app/platform/leave-app.ts).
configureLeaveApp(natives.androidTask);
// The same module answers the local-network permission state and ask (hosts/local-network-permission.ts).
configureLocalNetworkPermissionModule(natives.androidTask);
// Saved hosts' passwords go to the Keychain or the Android Keystore where the module is linked.
// A local daemon exists only in the Mac app of a build that runs one: a phone, a tablet or the web has no local host, only
// the hosts the user adds. A Trustme build has no local host on any platform and exactly one host of its own: the Trustme
// server its build carries, saved when the person signs in (src/trustme/connect). The web page adopts its server below.
const withLocalHost = includeLocalHost(platform.os, trustme);
function makeCore(): Core {
  return createCore({
    secureStore: natives.secureStore,
    includeLocal: withLocalHost,
    ...(trustme?.builtInHost ? { builtInHost: trustme.builtInHost } : {}),
  });
}

// The Mac app runs the local daemon while open when Settings › Saved hosts › Local daemon says so: started
// or adopted at launch, and stopped on quit if this app started it (src/features/system/local-daemon).
// Cmd+R (app.reload, lifecycle/reload.ts): reloadApp flushes pending saves (the composer drafts
// here, the route there), then the reloader swaps in a fresh Core and HoorseApp remounts the
// window's content over it. The route, panel state and drafts carry over.
registerReloadFlush(flushComposerDrafts);
registerReloadFlush(captureReadingPositions);
const reloader = createCoreReloader({
  makeCore,
  registerFeatures: (core) => registerFeatures(core, { localDaemon: localDaemonFor(platform.os, trustme, natives.localDaemon) }),
  seedAppState: (core) => core.setAppState(readAppState()),
});

// Trustme's web shell: /trustme/bootstrap.json saves the daemon that served the page as the host
// before the first frame (no pairing). A failure leaves the shell usable and is logged.
if (platform.os === "web" && trustme?.web) {
  try {
    await trustme.web.adopt(reloader.current());
  } catch (error) {
    console.error("[trustme] the web shell could not read its bootstrap:", error);
  }
}

function Root() {
  // The app's lifecycle, network and wakes reach every host for as long as the app lives: the
  // proxy follows whichever Core a reload swapped in.
  watchAppState({ setAppState: (state) => reloader.current().setAppState(state) });
  return <HoorseApp core={reloader.current()} recreateCore={() => reloader.recreate()} />;
}

// Only the bundled fonts the saved settings choose are registered before the root mounts; System registers none.
await prepareBundledFonts();
mount(() => <Root />);
