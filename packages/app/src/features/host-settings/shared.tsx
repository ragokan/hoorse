// Shared pieces of the host settings pages: the host a page shows, the write scope (version-status.tsx
// SettingsWriteScope), and the plain card rows the source draws with settingsStyles directly.
import { context, View, type JSX } from "nsh";
import { useCore, type HostStore } from "../../core";
import { hostOverview, retainWhileMounted, settingsWritesAllowed } from "../../core/ext";
import { cx, SettingsRow, UiText } from "../../ui";

/** The host a page renders for (null: the frame shows "Host not found" before this). */
export function useHost(hostId: string | undefined): () => HostStore | null {
  const core = useCore();
  return () => (hostId ? (core.host(hostId) ?? null) : null);
}

/** `useSettingsWritesAllowed()`: true outside a scope, else the scope's verdict (tracked). */
const WritesAllowed = context<() => boolean>(() => true);

export function useSettingsWritesAllowed(): () => boolean {
  return WritesAllowed();
}

/**
 * SettingsWriteScope: writes need a connected OpenCode at a supported version and no transport version
 * mismatch; the banner row says why not.
 */
export function SettingsWriteScope(props: { host: HostStore; showBanner?: boolean; children?: JSX.Element }) {
  const overview = retainWhileMounted(hostOverview(props.host));
  const verdict = () => settingsWritesAllowed(overview.opencode.state(), props.host.versionMismatch());
  return (
    <WritesAllowed.Provider value={() => verdict().allowed}>
      <If when={props.showBanner !== false && verdict().banner}>
        <SettingsRow label="OpenCode version" error={verdict().banner} />
      </If>
      {props.children}
    </WritesAllowed.Provider>
  );
}

/**
 * A row drawn with `settingsStyles.row` + `rowContent` (not the components' `SettingsRow`): padding 16,
 * the text column flex 1 with 12 pt to the control. `border` adds `rowBorder`.
 */
export function PlainRow(props: {
  title?: string;
  hint?: string;
  border?: boolean;
  testID?: string;
  children?: JSX.Element;
}) {
  return (
    <View class={cx("flex-row items-center justify-between p-4", props.border && "border-t border-border")} testID={props.testID}>
      <View class="mr-3 flex-1">
        <If when={props.title}>
          <UiText size="base">{props.title ?? ""}</UiText>
        </If>
        <If when={props.hint}>
          <UiText size="sm" color="foreground-muted" class="mt-1">
            {props.hint ?? ""}
          </UiText>
        </If>
      </View>
      {props.children}
    </View>
  );
}

/** An error's message for display. */
export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}