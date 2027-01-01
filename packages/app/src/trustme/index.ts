// Trustme's part of the app: the household's app, made from Hoorse's code. Only a build with the `hoorse-trustme` resolve
// condition bundles this module (scripts/channel.mjs trustme adds it): Hoorse's and the beta's import off.ts in its place
// through package.json's "imports" `#trustme`, and scripts/check-release-bundle.mjs fails a Hoorse bundle that holds it.
// `nsh check` type-checks it in every build (tsconfig's `source` condition). Keep Trustme's values here, not in shared code.
import { signal } from "nsh";
import { TRUSTME_DAEMON_PORT } from "@hoorse/protocol/daemon-endpoints";
import type { Core } from "../core";
import type { TrustmeRuntime } from "./agents/runtime";
import { builtInHostOf, usableServer } from "./connect/host";
import { buildServer } from "./connect/server";
import { TrustmeFirstRunSlot } from "./connect/slot";
import { genuiBuild } from "./genui/slot";
import { registerGenui } from "../features/timeline/logic/genui-registry";
import { householdChrome } from "../app/layout/household-chrome";
import { TRUSTME_CHROME } from "./chrome";
import type { TrustmeBuild } from "./types";

// Trustme's UI modules are loaded when this build starts (not while the theme module evaluates this file: the dynamic
// import runs after the current module graph settles, so there is no cycle through ui/tokens.ts). Until it arrives,
// the hooks below queue registration; the runtime signal re-renders what read it when it lands.
const runtime = signal<TrustmeRuntime | null>(null);
let loading: Promise<TrustmeRuntime> | null = null;
function loadRuntime(): Promise<TrustmeRuntime> {
  if (!loading) {
    loading = import("./agents/runtime").then((module) => {
      runtime.set(module);
      return module;
    });
  }
  return loading;
}
void loadRuntime().catch((error) => console.warn("Trustme's UI could not load", error));
// The household chrome from the first render: no coding tools, before the runtime registers.
householdChrome.set(TRUSTME_CHROME);
// The timeline's GenUI cards: its tool rows and grouping read the registry, so it is filled before any screen mounts.
registerGenui(genuiBuild);

function whenLoaded(run: (module: TrustmeRuntime) => () => void): () => void {
  let dispose: (() => void) | null = null;
  let cancelled = false;
  void loadRuntime()
    .then((module) => {
      if (!cancelled) dispose = run(module);
    })
    .catch((error) => console.warn("Trustme's UI could not register", error));
  return () => {
    cancelled = true;
    dispose?.();
    dispose = null;
  };
}

// The connection features (Settings → Devices, the sign-out of a refused credential) load on first use as the agents runtime does.
const SCHEME = "trustme";
let connectLoading: Promise<typeof import("./connect/register")> | null = null;

function registerConnect(core: Core): () => void {
  let dispose: (() => void) | null = null;
  let cancelled = false;
  connectLoading ??= import("./connect/register");
  void connectLoading
    .then((module) => {
      if (!cancelled) dispose = module.registerTrustmeConnect(core);
    })
    .catch((error) => console.warn("Trustme's connection features could not register", error));
  return () => {
    cancelled = true;
    dispose?.();
    dispose = null;
  };
}

function registerFeatures(core: Core): () => void {
  const stopAgents = whenLoaded((module) => module.registerTrustme(core));
  const stopConnect = registerConnect(core);
  return () => {
    stopConnect();
    stopAgents();
  };
}

function registerSidebar(): () => void {
  return whenLoaded((module) => module.registerTrustmeSidebar());
}

function sessionTitle(hostId: string, directory: string | undefined, sessionId?: string): string | null {
  return runtime()?.agentTitle(hostId, directory, sessionId) ?? null;
}

const server = usableServer(buildServer);

export const trustme: TrustmeBuild | null = {
  marker: "hoorse-trustme-build",
  scheme: SCHEME,
  server,
  builtInHost: server ? builtInHostOf(server) : null,
  signIn: TrustmeFirstRunSlot,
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
  // Trustme Dark: the old app's Ink palette with the logo's blue as the accent: the fill under white labels, and its
  // light glyph blue as the mark (rings, checks, the selected row's edge).
  ink: {
    background: "#151618",
    text: "#eceae6",
    dimmed: "#a2a5ab",
    lines: "strong",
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
  // Trustme Light: the old app's Paper page, its signals in the dark tones a light page needs, and the same blue, with
  // Google's darker blue as the mark. Comments take a darker grey than the dimmed text, and the
  // yellow and purple are a shade darker than the old app's, so code reads at 4.5 : 1 on the light code well.
  lightInk: {
    scheme: "light",
    background: "#fbfaf8",
    text: "#1f2023",
    dimmed: "#5f6165",
    lines: "strong",
    syntax: { comment: "#525458" },
    red: "#962019",
    orange: "#7f3d0a",
    yellow: "#6a5100",
    green: "#175428",
    cyan: "#074f61",
    purple: "#5941ac",
    accent: "#1a73e8",
    accentBright: "#1967d2",
    accentForeground: "#ffffff",
    destructive: "#b3261e",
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
  registerFeatures,
  registerSidebar,
  sessionTitle,
};
