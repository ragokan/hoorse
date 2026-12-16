// First run of a Trustme app: one screen, "Sign in to Trustme". The code another signed-in device shows in Settings → Devices
// (or a phone's camera hands over through the sign-in link) becomes this device's credential. Nothing else: no server to name, no
// password, no host choice. The web page never shows it: Access already signed the person in, so the page only says when the
// server can't be reached.
import { cleanup, effect, Image, platform, Scroll, signal, View, type JSX } from "nsh";
import { navigate } from "../../app";
import { safeInset } from "../../app/platform/safe-area";
import { useCore } from "../../core";
import { Alert, Button, TextField, UiText } from "../../ui";
import mark from "../../../assets/images/source/trustme-mark.svg";
import { formatCodeInput, normalizeCode } from "./code";
import { builtInHostOf, usableServer } from "./host";
import { takePendingSignInCode, pendingSignInCode } from "./link";
import { RedeemError, redeemDeviceCode } from "./redeem";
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

export interface SignInProps {
  /** The build's server (tests give their own). */
  server?: TrustmeServer;
  /** Where the redeem call goes (tests give a fake daemon). */
  fetch?: typeof fetch;
}

function TrustmeMark() {
  return <Image src={mark} class="tint-accent" style={{ width: 72, height: 72 }} accessibilityElementsHidden testID="trustme-mark" />;
}

function Centered(props: { children?: JSX.Element }) {
  return (
    <View class="flex-1 bg-surface0">
      {/* The keyboard is up from typing the code: Sign in takes the first tap (without "handled" that tap only closed it). */}
      <Scroll
        class="flex-1"
        contentClass="grow items-center justify-center px-6 pt-6"
        contentStyle={{ paddingBottom: safeInset("bottom", 24) }}
        keyboardShouldPersistTaps="handled"
        scrollbar={false}
        testID="sign-in-screen"
      >
        <View class="w-full max-w-[360px] items-center gap-6">
          <TrustmeMark />
          {props.children}
        </View>
      </Scroll>
    </View>
  );
}

/** The sign-in screen's body: the title, the field and its button. */
export function SignInScreen(props: SignInProps = {}) {
  const core = useCore();
  const server = () => usableServer(props.server ?? buildServer);
  const code = signal("");
  const busy = signal(false);
  const error = signal<string | null>(null);
  let disposed = false;
  cleanup(() => {
    disposed = true;
  });
  // A code from the sign-in link fills the field, whether the link came first or the screen did.
  effect(() => {
    if (pendingSignInCode() === null) return;
    const linked = takePendingSignInCode();
    if (linked) code.set(formatCodeInput(linked));
  });
  const ready = () => normalizeCode(code()) !== null && !busy();

  async function submit() {
    const canonical = normalizeCode(code());
    const target = server();
    const host = target ? builtInHostOf(target) : null;
    if (!canonical || !target || !host || busy()) return;
    busy.set(true);
    error.set(null);
    try {
      const token = await redeemDeviceCode(target, { code: canonical, name: deviceLabel(platform.os), platform: platform.os }, props.fetch);
      await core.registry.signInBuiltIn(token);
      if (!disposed) navigate({ kind: "dashboard" }, { replace: true });
    } catch (failure) {
      if (disposed) return;
      error.set(failure instanceof RedeemError ? failure.message : "Could not sign in. Try again.");
    } finally {
      if (!disposed) busy.set(false);
    }
  }

  return (
    <Centered>
      <View class="items-center gap-2">
        <UiText size="2xl" weight="medium" class="text-center" testID="sign-in-title">
          Sign in to Trustme
        </UiText>
        <UiText size="base" color="foreground-muted" class="text-center" testID="sign-in-hint">
          Enter the code shown in Settings → Devices on your other device.
        </UiText>
      </View>
      <If
        when={server()}
        else={
          <Alert variant="error" description="This copy of Trustme is incomplete. Install an update." testID="sign-in-no-server" />
        }
      >
        <View class="w-full gap-3">
          <TextField
            value={code()}
            onChange={(value) => {
              code.set(formatCodeInput(value));
              error.set(null);
            }}
            onSubmit={() => void submit()}
            placeholder="XXXXX-XXXXX"
            mono
            size="md"
            maxLength={16}
            autoFocus
            autoCapitalize="characters"
            accessibilityLabel="Sign-in code"
            disabled={busy()}
            testID="sign-in-code"
          />
          <If when={error()}>
            <Alert variant="error" size="sm" description={error() ?? ""} testID="sign-in-error" />
          </If>
          <Button variant="default" size="md" loading={busy()} disabled={!ready()} testID="sign-in-submit" onPress={() => void submit()}>
            Sign in
          </Button>
        </View>
      </If>
    </Centered>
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
