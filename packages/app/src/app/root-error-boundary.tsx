// The root crash screen.
// When rendering throws, show the error and a Reload instead of a blank window.
import { ErrorBoundary, safeArea, View, type JSX } from "nsh";
import { APP_NAME } from "../core/native/app-channel";
import { isCompact } from "./platform/form-factor";
import { formatCaughtValue } from "./root-error-details";
import { AppWindow } from "./window/AppWindow";
import { Button, ScrollArea, UiText } from "../ui";

/** Reload first (it may remount the tree), then reset: resetting into the same crash would just catch again and latch the fallback. */
function reloadThenReset(onReload: () => void | Promise<unknown>, reset: () => void): void {
  void Promise.resolve(onReload())
    .catch(() => undefined)
    .then(() => reset());
}

/** The whole app's crash screen, for what the window shares with the services (and the window frame itself): the window shows it. */
export function RootErrorBoundary(props: { children?: JSX.Element; onReload: () => void | Promise<unknown> }) {
  return (
    <ErrorBoundary
      fallback={(error: unknown, reset: () => void) => (
        <AppWindow>
          <RootErrorFallback
            error={formatCaughtValue(error)}
            onReload={() => reloadThenReset(props.onReload, reset)}
          />
        </AppWindow>
      )}
    >
      {props.children}
    </ErrorBoundary>
  );
}

/**
 * The window's crash screen: a throw while rendering the window's content replaces it with the problem
 * screen and leaves the services as they are. Place it inside the window.
 */
export function WindowErrorBoundary(props: { children?: JSX.Element; onReload: () => void | Promise<unknown> }) {
  return (
    <ErrorBoundary
      fallback={(error: unknown, reset: () => void) => (
        <RootErrorFallback
          error={formatCaughtValue(error)}
          onReload={() => reloadThenReset(props.onReload, reset)}
        />
      )}
    >
      {props.children}
    </ErrorBoundary>
  );
}

function RootErrorFallback(props: { error: string; onReload: () => void }) {
  const id = "root-error-boundary";
  const reload = () => (
    <Button variant="default" testID={`${id}-reload`} onPress={props.onReload}>
      Reload
    </Button>
  );
  const insets = safeArea();
  return (
    <View
      class="flex-1 bg-surface0"
      style={{
        paddingTop: insets.top,
        paddingRight: insets.right,
        paddingBottom: insets.bottom,
        paddingLeft: insets.left,
      }}
      testID={id}
    >
      <View class="flex-1 items-center justify-center gap-6 px-6 py-8" testID={`${id}-header`}>
        <View class="w-full max-w-[420px] items-center gap-2">
          <UiText size="base" weight="medium" class="text-center">
            {APP_NAME} ran into a problem.
          </UiText>
          <UiText size="base" color="foreground-muted" leading="base" class="text-center">
            Try again to reload the app. If this keeps happening, include the details below when you report it.
          </UiText>
        </View>
        <View class="w-full max-w-[420px] shrink gap-2">
          <UiText size="sm" weight="medium" color="foreground-muted">
            Details
          </UiText>
          <View class="overflow-hidden rounded-(--radius-legacy-8) border border-border-over-page bg-surface1" testID={`${id}-details`}>
            <ScrollArea class={isCompact() ? "shrink" : "max-h-[300px] shrink"} contentClass="px-4 py-3">
              <ScrollArea horizontal>
                <UiText size="code" mono selectable leading="code">
                  {props.error}
                </UiText>
              </ScrollArea>
            </ScrollArea>
          </View>
        </View>
        <If when={!isCompact()}>{reload()}</If>
      </View>
      <If when={isCompact()}>
        <View class="w-full items-center px-6 pb-6">
          <View class="w-full max-w-[420px]">{reload()}</View>
        </View>
      </If>
    </View>
  );
}
