// The completion list above the composer (pointer sizing): surface1, 1 px border-accent, radius lg,
// shadow md; rows min 36, px 12, py 8, a leading slot 18 wide, `surface2` while highlighted. A `#` row (an issue or
// pull request) is the Work card's link row in a list: its kind glyph, the number, the title, the state of a draft, merged
// or closed one and, with more than one repository, the repository's name; touch-sized it is 44 pt tall.
// It sits 12 pt above the composer (`OFFSET_FROM_ANCHOR`), and its height stops at the room above it
// (`anchorRoom`, the composer's top measured at rest, less the keyboard's
// lift and the top inset), though never under one whole row (min 46).
import { effect, Scroll, View, windowSize, type ViewRef } from "nsh";
import { isNative } from "../../../app";
import { anchorRoom, cx, FileIcon, Icon, sizingClass, Spinner, UiText } from "../../../ui";
import { LinkRowStatusValue, stateColor } from "../../work";
import type { CompletionsState } from "../completions";
import { removeBoltGlyphs, resolveAutocompleteEmptyText, resolveAutocompleteLoadingText } from "../logic/autocomplete";

const HASH_ROW_HEIGHT = sizingClass("min-h", { touch: 44, pointer: 36 });
/** The Work card's status for a `#` row's state: an open issue or pull request says nothing. */
const hashStatus = (state: "open" | "draft" | "merged" | "closed") => (state === "open" ? ({ kind: "none" } as const) : ({ kind: state } as const));

export function CompletionsPopover(props: { completions: CompletionsState }) {
  const c = props.completions;
  const room = anchorRoom(c.open);
  const cap = () => (isNative ? Math.min(320, windowSize().height * 0.4) : 320);
  // The rows by option id, for the reveal below.
  const rows = new Map<string, ViewRef | undefined>();
  // Keep the highlighted row in view: a fresh result set rests at the composer end
  // (its last, best row), and moving the highlight reveals that row. The reveal measures the row itself, so a row of
  // any text size comes into view whole, with no row-height model or scroll offset of the list's own.
  effect(() => {
    const option = c.options()[c.activeIndex()];
    if (option) rows.get(option.id)?.reveal({ vertical: "nearest", animated: false });
  });
  return (
    <If when={c.open()}>
      <room.Probe />
      <View
        class="absolute inset-x-0 bottom-full z-10 mb-3 min-h-[46px] overflow-hidden rounded-(--radius-legacy-8) border border-border bg-surface1 shadow-md"
        style={{ maxHeight: Math.min(cap(), room.maxHeight() ?? cap()) }}
        testID="composer-autocomplete"
      >
        <If
          when={c.options().length}
          else={
            <View class="min-h-9 flex-row items-center gap-2 px-3 py-2">
              <If when={c.loading()}>
                <Spinner size={14} color="foreground-muted" />
              </If>
              <UiText size="base" color="foreground-muted">
                {c.loading()
                  ? resolveAutocompleteLoadingText(c.kind())
                  : c.needsProject() && c.kind() === "command"
                    ? "Choose a project to see commands"
                    : (c.failure() ?? c.emptyText() ?? resolveAutocompleteEmptyText(c.kind()))}
              </UiText>
            </View>
          }
        >
          <Scroll class="shrink" contentClass="py-1" keyboardShouldPersistTaps="handled" testID="composer-autocomplete-list">
            <Each of={c.options()} key={(option) => option.id}>
              {(option, index) => (
                <View
                  class={cx(
                    option().item ? HASH_ROW_HEIGHT : "min-h-9",
                    "flex-row items-center px-3 py-2 hover:bg-surface2",
                    index() === c.activeIndex() && "bg-surface2"
                  )}
                  ref={(node) => rows.set(option().id, node)}
                  role="button"
                  // A press keeps the input focused: the list follows the input's focus.
                  focusable={false}
                  accessibilityState={{ selected: index() === c.activeIndex() }}
                  accessibilityLabel={option().label}
                  testID={`composer-autocomplete-option-${option().id}`}
                  onPress={() => c.select(option())}
                >
                  <If when={option().item}>
                    {(item) => (
                      <View class="mr-1 items-center justify-center" style={{ width: 18 }}>
                        <Icon name={item().kind === "pr" ? "git-pull-request" : "circle-dot"} size={14} color={stateColor(item().kind, item().state)} />
                      </View>
                    )}
                  </If>
                  <If when={option().kind === "file" || option().kind === "directory"}>
                    <View class="mr-1 items-center justify-center" style={{ width: 18 }}>
                      <If when={option().kind === "directory"} else={<FileIcon fileName={option().label} size={14} />}>
                        <Icon name="folder" size={14} color="foreground-muted" />
                      </If>
                    </View>
                  </If>
                  <View class="min-w-0 flex-1 flex-row items-baseline gap-2">
                    <UiText size="base" numberOfLines={1} class="shrink-0">
                      {option().label}
                    </UiText>
                    <If when={removeBoltGlyphs(option().description)}>
                      {(description) => (
                        <UiText size="sm" color="foreground-muted" numberOfLines={1} class="shrink">
                          {description()}
                        </UiText>
                      )}
                    </If>
                  </View>
                  <If when={option().item}>
                    {(item) => (
                      <View class="ml-2 shrink-0 flex-row items-center gap-2">
                        <LinkRowStatusValue status={hashStatus(item().state)} />
                        <If when={option().repo}>
                          {(repo) => (
                            <UiText size="sm" color="foreground-muted" numberOfLines={1} testID={`composer-autocomplete-repo-${option().id}`}>
                              {repo()}
                            </UiText>
                          )}
                        </If>
                      </View>
                    )}
                  </If>
                </View>
              )}
            </Each>
          </Scroll>
        </If>
      </View>
    </If>
  );
}
