// First run of a Trustme app: one screen, "Sign in to Trustme", with Cloudflare Access's own sign-in page in it (access.ts). The
// person signs in there as on the web page, and the app connects as them: no code, server, password or host choice. The web page
// never shows it: Access already signed the person in, so the page only says when the server can't be reached.
import { cleanup, Image, platform, Scroll, signal, untracked, View, WebView, type JSX } from "nsh";
import { navigate } from "../../app";
import { safeInset } from "../../app/platform/safe-area";
import { useCore } from "../../core";
import { Alert, Button, Spinner, UiText } from "../../ui";
import mark from "../../../assets/images/source/trustme-mark.svg";
import {
  ACCESS_MESSAGE_TYPE,
  ACCESS_SIGN_IN_PATH,
  accessOrigin,
  accessRoute,
  accessRouteHeaders,
  accessSignInUrl,
  accessTokenEmail,
  accessTokenOf,
  browserUserAgent,
  googleRefusedSignIn,
  newSignInState,
  readAccessReply,
  renewalRefusal,
  signInHosts,
} from "./access";
import { handOffScript } from "./hand-off";
import { builtInHostOf, usableServer } from "./host";
import { buildServer } from "./server";
import type { TrustmeServer } from "./types";

/** What this device is called in the person's device list. */
export function deviceLabel(os: string): string {
  switch (os) {
    case "macos":
      return "Mac";
    case "ios":
      return "iPhone or iPad";
    case "android":
      return "Android";
    default:
      return "Web browser";
  }
}

/** What the sign-in screen gives the web view that shows Cloudflare's page. */
export interface AccessWebViewProps {
  src: string;
  userAgent: string | undefined;
  allowOrigin: string;
  allowNavigation: string[];
  /** The app's own hand-off (hand-off.ts), run in each page once it has loaded. */
  injectedJavaScript: string;
  onMessage: (event: { data: string }) => void;
  onNavigationStateChange: (event: { url: string; loading: boolean }) => void;
  onError: (event: { message: string; code?: string }) => void;
}

export interface SignInProps {
  /** The build's server (tests give their own). */
  server?: TrustmeServer;
  /** The web view Cloudflare's page shows in (tests give a stand-in; the platform's web view otherwise). */
  webView?: (props: AccessWebViewProps) => JSX.Element;
}

function PlatformWebView(props: AccessWebViewProps) {
  return (
    <WebView
      src={props.src}
      userAgent={props.userAgent}
      allowOrigin={props.allowOrigin}
      allowNavigation={props.allowNavigation}
      injectedJavaScript={props.injectedJavaScript}
      onMessage={props.onMessage}
      onNavigationStateChange={props.onNavigationStateChange}
      onLoad={props.onNavigationStateChange}
      onError={props.onError}
      accessibilityLabel="Sign in with Cloudflare"
      testID="sign-in-cloudflare-page"
      class="flex-1"
    />
  );
}

function TrustmeMark(props: { size: number }) {
  return <Image src={mark} class="tint-accent" style={{ width: props.size, height: props.size }} accessibilityElementsHidden testID="trustme-mark" />;
}

function Centered(props: { children?: JSX.Element }) {
  return (
    <View class="flex-1 bg-surface0">
      <Scroll
        class="flex-1"
        contentClass="grow items-center justify-center px-6 pt-6"
        contentStyle={{ paddingBottom: safeInset("bottom", 24) }}
        scrollbar={false}
        testID="sign-in-screen"
      >
        <View class="w-full max-w-[360px] items-center gap-6">
          <TrustmeMark size={72} />
          {props.children}
        </View>
      </Scroll>
    </View>
  );
}

/** A build without a server can't sign in anywhere. */
function Incomplete() {
  return (
    <Centered>
      <UiText size="2xl" weight="medium" class="text-center" testID="sign-in-title">
        Sign in to Trustme
      </UiText>
      <Alert variant="error" description="This copy of Trustme is incomplete. Install an update." testID="sign-in-no-server" />
    </Centered>
  );
}

/** A device signing in again: it keeps its device token and takes only a new Access token, for the same account. */
interface Renewal {
  password: string;
  /** The account the device's Access token was issued to, when the token says. */
  email: string | null;
}

/**
 * The sign-in screen: the title, then Cloudflare's sign-in page, which hands this device its credential when the person is in. A
 * device that has its credential already only signs in to Cloudflare again (its Access sign-in ran out, or the person asked).
 */
export function SignInScreen(props: SignInProps = {}) {
  const core = useCore();
  const server = usableServer(props.server ?? buildServer);
  const route = server ? accessRoute(server) : null;
  const host = server ? builtInHostOf(server) : null;
  if (!route || !host) return <Incomplete />;
  const saved = untracked(() => core.registry.entry(host.id));
  const token = accessTokenOf(saved);
  const renew = saved?.password ? { password: saved.password, email: token ? accessTokenEmail(token) : null } : null;
  return <CloudflareSignIn route={route} host={host} renew={renew} webView={props.webView ?? PlatformWebView} />;
}

function RenewHint() {
  return (
    <View class="items-center gap-3 px-6 pb-4" testID="sign-in-renew">
      <UiText size="sm" color="foreground-muted" class="text-center" testID="sign-in-renew-hint">
        This device stays set up. Sign in with the same account to keep connecting from anywhere.
      </UiText>
      <Button variant="outline" size="sm" testID="sign-in-not-now" onPress={() => navigate({ kind: "dashboard" }, { replace: true })}>
        Not now
      </Button>
    </View>
  );
}

/**
 * How long the server's own sign-in page may take, once loaded, to hand this app its answer; then the screen says so and
 * offers Try again. (The hand-off's POST gives up after 15 s and hands an error itself; this covers a hand-off that never
 * runs, as when an edge proxy rewrote the script of a server's page from before the app ran it.)
 */
export const SIGN_IN_HANDOFF_TIMEOUT_MS = 20_000;
export const SIGN_IN_HANDOFF_TIMEOUT_TEXT = "Trustme didn't finish signing you in. Try again.";
/** While Google refuses its sign-in in this web view: Access's email code ("Get a login code emailed to you") still works. */
export const GOOGLE_REFUSED_TEXT = "Google won't sign you in here. Try again and get a login code by email instead.";

function CloudflareSignIn(props: {
  route: NonNullable<ReturnType<typeof accessRoute>>;
  host: NonNullable<ReturnType<typeof builtInHostOf>>;
  renew: Renewal | null;
  webView: (props: AccessWebViewProps) => JSX.Element;
}) {
  const core = useCore();
  const origin = accessOrigin(props.route);
  const pageFor = (state: string) =>
    accessSignInUrl(props.route, { state, name: deviceLabel(platform.os), platform: platform.os, ...(props.renew ? { renew: true } : {}) });
  let state = newSignInState();
  const src = signal(pageFor(state));
  const loading = signal(true);
  const busy = signal(false);
  const error = signal<string | null>(null);
  // Where the web view is: a reply counts only from the server's own page.
  let pageUrl: string | null = null;
  let disposed = false;
  // Armed while the server's page is loaded and hasn't answered.
  let handoff: ReturnType<typeof setTimeout> | undefined;
  function stopHandoffTimer() {
    if (handoff !== undefined) clearTimeout(handoff);
    handoff = undefined;
  }
  function watchHandoff(url: string, pageLoading: boolean) {
    const onServerPage = url.startsWith(`${origin}${ACCESS_SIGN_IN_PATH}`);
    if (!onServerPage) stopHandoffTimer();
    if (!onServerPage || pageLoading || handoff !== undefined) return;
    handoff = setTimeout(() => {
      handoff = undefined;
      if (!disposed && !busy() && !error()) error.set(SIGN_IN_HANDOFF_TIMEOUT_TEXT);
    }, SIGN_IN_HANDOFF_TIMEOUT_MS);
  }
  cleanup(() => {
    disposed = true;
    stopHandoffTimer();
  });
  /** The email-code hint shows while the web view is on Google's refusal, and goes once it has left it. */
  function noteGoogleRefusal(url: string) {
    if (googleRefusedSignIn(url)) {
      if (!busy()) error.set(GOOGLE_REFUSED_TEXT);
    } else if (error() === GOOGLE_REFUSED_TEXT) error.set(null);
  }

  async function save(token: string, accessToken: string) {
    busy.set(true);
    try {
      await core.registry.signInBuiltIn(token, accessRouteHeaders(props.host, accessToken));
      if (!disposed) navigate({ kind: "dashboard" }, { replace: true });
    } catch (failure) {
      console.warn("Trustme could not save its sign-in", failure);
      if (!disposed) error.set("Could not sign in. Try again.");
    } finally {
      if (!disposed) busy.set(false);
    }
  }

  function onMessage(event: { data: string }) {
    if (busy()) return;
    const reply = readAccessReply(event.data, state, pageUrl, origin);
    if (!reply) return;
    stopHandoffTimer();
    if ("error" in reply) {
      error.set(reply.error);
      return;
    }
    const renew = props.renew;
    if (!renew) {
      if (reply.token) void save(reply.token, reply.accessToken);
      return;
    }
    const refusal = renewalRefusal(renew.email, reply.accessToken);
    if (refusal) error.set(refusal);
    else void save(renew.password, reply.accessToken);
  }

  function retry() {
    stopHandoffTimer();
    state = newSignInState();
    error.set(null);
    loading.set(true);
    src.set(pageFor(state));
  }

  return (
    <View class="flex-1 bg-surface0" style={{ paddingTop: safeInset("top"), paddingBottom: safeInset("bottom") }} testID="sign-in-screen">
      <View class="flex-row items-center justify-center gap-3 px-6 py-4">
        <TrustmeMark size={32} />
        <UiText size="xl" weight="medium" testID="sign-in-title">
          {props.renew ? "Sign in again" : "Sign in to Trustme"}
        </UiText>
      </View>
      <If when={props.renew}>
        <RenewHint />
      </If>
      <View class="relative flex-1 overflow-hidden bg-surface1 md:mx-6 md:mb-6 md:rounded-(--radius-container) md:border md:border-border" testID="sign-in-cloudflare">
        {props.webView({
          get src() {
            return src();
          },
          userAgent: browserUserAgent(platform.os),
          allowOrigin: origin,
          allowNavigation: signInHosts(props.route),
          injectedJavaScript: handOffScript(origin, ACCESS_SIGN_IN_PATH, ACCESS_MESSAGE_TYPE),
          onMessage,
          onNavigationStateChange: (event) => {
            pageUrl = event.url;
            loading.set(event.loading);
            watchHandoff(event.url, event.loading);
            noteGoogleRefusal(event.url);
          },
          onError: (event) => {
            loading.set(false);
            error.set(event.code === "ERR_ACCESS_DENIED" ? "This sign-in page can't open in Trustme." : "The sign-in page could not load. Check your connection.");
          },
        })}
        <If when={loading() || busy()}>
          <View class="absolute inset-0 items-center justify-center bg-surface0" testID="sign-in-loading-page">
            <Spinner size={24} />
          </View>
        </If>
      </View>
      <If when={error()}>
        <View class="items-center gap-3 px-6 pb-4" testID="sign-in-failed">
          <Alert variant="error" size="sm" description={error() ?? ""} testID="sign-in-error" />
          <Button variant="default" size="md" testID="sign-in-retry" onPress={retry}>
            Try again
          </Button>
        </View>
      </If>
    </View>
  );
}

function reloadPage(): void {
  (globalThis as { location?: { reload(): void } }).location?.reload();
}

/** The web page's first screen when the shell could not reach the server it was served from. */
export function WebUnreachable() {
  return (
    <Centered>
      <View class="items-center gap-2">
        <UiText size="2xl" weight="medium" class="text-center" testID="web-unreachable-title">
          Trustme can't be reached
        </UiText>
        <UiText size="base" color="foreground-muted" class="text-center">
          Check your connection, then reload this page.
        </UiText>
      </View>
      <Button variant="default" size="md" testID="web-reload" onPress={reloadPage}>
        Reload
      </Button>
    </Centered>
  );
}

/** What the welcome route shows in a Trustme build. */
export function TrustmeFirstRun() {
  return platform.os === "web" ? <WebUnreachable /> : <SignInScreen />;
}