// The keyboard shortcuts dialog: "Shortcuts", a search row under the title (adaptive-modal-sheet.tsx
// `header.search`), then each section's rows in a bordered card.
import { signal, View } from "nsh";
import { Dialog, Kbd, SearchInput, UiText } from "../../../ui";
import { buildShortcutHelpSections, filterShortcutHelpSections } from "../help";
import { closeShortcutsDialog, shortcutsDialogOpen } from "../state";

export function ShortcutHelpDialog() {
  const query = signal("");
  // Shortcuts can't be rebound: the shipped keys (buildKeyboardShortcutHelpSections over DEFAULT_BINDINGS).
  const sections = buildShortcutHelpSections();
  const visible = () => filterShortcutHelpSections(sections, query());
  const close = () => {
    closeShortcutsDialog();
    query.set("");
  };
  return (
    <Dialog
      open={shortcutsDialogOpen()}
      onClose={close}
      title="Shortcuts"
      testID="keyboard-shortcuts-dialog"
      search={
        // The field takes the focus on open (the source's autoFocus), so it takes Escape first.
        <SearchInput
          variant="sheet"
          value={query()}
          onChange={(event) => query.set(event.value)}
          onEscape={close}
          autoFocus
          placeholder="Search shortcuts"
          testID="keyboard-shortcuts-search"
        />
      }
    >
      <View testID="keyboard-shortcuts-dialog-content" class="gap-4">
        <Each of={visible()} key={(section) => section.title}>
          {(section) => (
            <View class="gap-2">
              <UiText size="sm" weight="medium" color="foreground-muted">
                {section().title}
              </UiText>
              <View class="overflow-hidden rounded-lg border border-border">
                <Each of={section().rows} key={(row) => row.id}>
                  {(row) => (
                    <View
                      class="flex-row items-center justify-between gap-3 border-b border-border px-4 py-3"
                      testID={`shortcut-help-row-${row().id}`}
                    >
                      <View class="min-w-0 flex-1">
                        <UiText size="base">{row().label}</UiText>
                        <If when={row().note}>
                          <UiText size="sm" color="foreground-muted" class="mt-[2px]">
                            {row().note}
                          </UiText>
                        </If>
                      </View>
                      <If
                        when={row().chord}
                        else={
                          <UiText size="base" color="foreground-muted" class="self-start">
                            Not set
                          </UiText>
                        }
                      >
                        {(chord) => <Kbd chord={chord()} class="self-start" />}
                      </If>
                    </View>
                  )}
                </Each>
              </View>
            </View>
          )}
        </Each>
        <If when={visible().length === 0}>
          <UiText size="base" color="foreground-muted" class="py-6 text-center" testID="keyboard-shortcuts-empty">
            No results found
          </UiText>
        </If>
      </View>
    </Dialog>
  );
}
