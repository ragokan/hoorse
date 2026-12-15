// Trustme's part of the app: the household's app, made from Hoorse's code. Only a build with the `hoorse-trustme` resolve
// condition bundles this module (scripts/channel.mjs trustme adds it): Hoorse's and the beta's import off.ts in its place
// through package.json's "imports" `#trustme`, and scripts/check-release-bundle.mjs fails a Hoorse bundle that holds it.
// `nsh check` type-checks it in every build (tsconfig's `source` condition). Keep Trustme's values here, not in shared code.
import { TRUSTME_DAEMON_PORT } from "@hoorse/protocol/daemon-endpoints";
import type { TrustmeBuild } from "./types";

export const trustme: TrustmeBuild | null = {
  marker: "hoorse-trustme-build",
  scheme: "trustme",
  daemonListen: `127.0.0.1:${TRUSTME_DAEMON_PORT}`,
  // The Trustme daemon runs on one host as a launchd service; the app never starts one.
  desktopProfile: {
    channel: "trustme",
    appName: "Trustme",
    urlScheme: "trustme",
    machineSuffix: "Trustme",
    daemon: {
      homeName: ".trustme/daemon",
      honorsHomeEnvironment: false,
      binaryName: "hoorse",
      launchdLabel: "com.ragokan.trustme-daemon",
      runWhileOpen: false,
    },
  },
  // The old app's Ink (dark) palette with the logo's blue as the accent: the fill under white labels, and its light
  // glyph blue as the mark (rings, checks, the selected row's edge).
  ink: {
    background: "#1b1c1e",
    backgroundDark: "#151618",
    text: "#eceae6",
    dimmed: "#a2a5ab",
    red: "#f89c92",
    orange: "#f2a65a",
    yellow: "#f2cd5c",
    green: "#8fd19e",
    cyan: "#7cc8e0",
    purple: "#bdaef6",
    accent: "#1a73e8",
    accentBright: "#84b8ff",
    accentForeground: "#ffffff",
    destructive: "#c64f43",
  },
  // Dynamic imports: native Trustme builds never load the web shell's JavaScript E2EE primitives.
  web: {
    async installE2ee() {
      const { installWebE2ee } = await import("./web/e2ee");
      installWebE2ee();
    },
    async adopt(core) {
      const { adoptBootstrap } = await import("./web/host");
      await adoptBootstrap(core);
    },
  },
};