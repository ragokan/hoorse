// Trustme's Settings pages load on first use: nothing of them is in the startup graph (as the Dashboard screen).
import { signal, type JSX, untracked, View } from "nsh";
import { Spinner, UiText } from "../../ui";

/** A page whose module loads when it is first shown; until then a spinner (or a note when the load failed). */
export function lazySettingsPage(load: () => Promise<() => JSX.Element>): () => JSX.Element {
  const loaded = signal<(() => JSX.Element) | null>(null);
  const failed = signal(false);
  let pending: Promise<void> | null = null;
  function start() {
    if (loaded() || pending) return;
    pending = load()
      .then((page) => {
        loaded.set(page);
      })
      .catch((error) => {
        console.warn("Trustme's Settings page could not load", error);
        failed.set(true);
      });
  }
  return function LazySettingsPage() {
    start();
    return (
      <If
        when={loaded()}
        else={
          <View class="min-h-0 flex-1 items-center justify-center gap-2 p-4" testID="trustme-settings-loading">
            <If when={failed()} else={<Spinner size={24} />}>
              <UiText size="sm" color="foreground-muted">
                This page could not be loaded.
              </UiText>
            </If>
          </View>
        }
      >
        {(page) => untracked(() => page()())}
      </If>
    );
  };
}