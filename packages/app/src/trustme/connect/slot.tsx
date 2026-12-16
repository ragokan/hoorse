// The welcome route's content in a Trustme build: tiny, in the main chunk; the screen loads on first use.
// src/trustme/index.ts imports this file, and ui/tokens.ts imports index.ts to read the Trustme theme while it loads: a
// static import of the UI here would run tokens.ts before index.ts has its value (a crash at start, before any host
// connects). The screen's chunk brings the UI; until it lands the page is its plain background.
import { signal, View, type JSX, untracked } from "nsh";

type FirstRun = typeof import("./sign-in");

let loading: Promise<FirstRun> | null = null;
const loaded = signal<FirstRun | null>(null);

export function loadFirstRun(): Promise<FirstRun> {
  loading ??= import("./sign-in").then((module) => {
    loaded.set(module);
    return module;
  });
  return loading;
}

export function TrustmeFirstRunSlot(): JSX.Element {
  void loadFirstRun().catch((error) => console.warn("Trustme's sign-in could not load", error));
  return (
    <If
      when={loaded()}
      else={<View class="flex-1 bg-surface0" testID="sign-in-loading" />}
    >
      {(module) => untracked(() => module().TrustmeFirstRun())}
    </If>
  );
}
