// Settings › Shortcuts: the default shortcuts on this platform, by section, read-only. They can't be
// changed: each row is its label and keys, or "Not set".
import { type JSX, View } from "nsh";
import { buildShortcutHelpSections, type ShortcutHelpRow } from "../../shortcuts";
import { Kbd, SettingsCard, SettingsSection, UiText } from "../../../ui";

/** A row: label `base` (shrinks) and the keys, padding 12, gap 8; a 1 px `border` line between rows. */
function ShortcutRow(props: { row: ShortcutHelpRow; first: boolean }) {
  return (
    <View>
      <If when={!props.first}>
        <View class="h-px bg-border" />
      </If>
      <View class="flex-row items-center justify-between gap-2 p-3" testID={`shortcut-row-${props.row.id}`}>
        <UiText size="base" class="shrink">
          {props.row.label}
        </UiText>
        <View class="items-end" testID={`shortcut-keys-${props.row.id}`}>
          <If
            when={props.row.chord}
            else={
              <UiText size="base" color="foreground-muted">
                Not set
              </UiText>
            }
          >
            <Kbd chord={props.row.chord ?? undefined} />
          </If>
        </View>
      </View>
    </View>
  );
}

export function ShortcutsPage(): JSX.Element {
  const sections = buildShortcutHelpSections();
  return (
    <View testID="settings-shortcuts">
      <Each of={sections} key={(section) => section.id}>
        {(section) => (
          <SettingsSection title={section().title} testID={`shortcuts-section-${section().id}`}>
            <SettingsCard>
              <Each of={section().rows} key={(row) => row.id}>
                {(row, index) => <ShortcutRow row={row()} first={index() === 0} />}
              </Each>
            </SettingsCard>
          </SettingsSection>
        )}
      </Each>
    </View>
  );
}
