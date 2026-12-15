// The welcome route's content in a Trustme build: tiny, in the main chunk; the screen loads on first use.
import { signal, View, type JSX, untracked } from "nsh";
import { Spinner } from "../../ui";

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
      else={
        <View class="flex-1 items-center justify-center bg-surface0" testID="sign-in-loading">
          <Spinner size={24} />
        </View>
      }
    >
      {(module) => untracked(() => module().TrustmeFirstRun())}
    </If>
  );
}
