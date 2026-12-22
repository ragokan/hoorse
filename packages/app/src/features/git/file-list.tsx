// The changed-files list: grouped Staged / Changes / Untracked (flat list on compact, with a tree
// toggle on wide rails), in NSH's List: a plain array of rows and a stable key per row. Each file
// row shows its status letter, name and +/− counts; section headers carry the bulk stage and
// unstage actions. Selection is owned by the Changes tab.
import { computed, List, signal, View } from "nsh";
import { cx, Icon, Pressable, sizingClass, UiText, type ColorToken } from "../../ui";
import type { FileGroup, GitListFile } from "./logic/files";
import { flatFileRows, treeFileRows, type FlatFileRow, type TreeFileRow } from "./logic/files";
import { inSheet, SHEET_ROW_SLOP } from "./shared";
import type { GitFileSection } from "./state";

export interface FileListProps {
  groups: readonly FileGroup[];
  /** `section:path` of the selected file. */
  selectedKey: () => string | null;
  /** Tree presentation (wide rail toggle). */
  tree: () => boolean;
  onSelect: (section: GitFileSection, file: GitListFile) => void;
  /** Stage every file of that section (only that section's files). */
  onStageAll: (section: GitFileSection) => void;
  /** Unstage every file of the Staged section. */
  onUnstageAll: (section: GitFileSection) => void;
  busy: () => boolean;
  testID?: string;
}

type Row = FlatFileRow | TreeFileRow;

function letterColor(letter: string, untracked: boolean): ColorToken {
  if (untracked || letter === "A") return "diff-addition";
  if (letter === "D") return "diff-deletion";
  if (letter === "U") return "destructive-text";
  if (letter === "R" || letter === "C") return "status-warning";
  return "foreground-secondary";
}

function SectionHeader(props: {
  section: GitFileSection;
  title: string;
  count: number;
  busy: boolean;
  /** Every file in the section is conflicted: there is nothing for Stage all to take. */
  conflictsOnly: boolean;
  onStageAll: () => void;
  onUnstageAll: () => void;
}) {
  return (
    <View class={cx(inSheet() ? "min-h-8 py-0" : cx(sizingClass("min-h", { touch: 44, pointer: 32 }), "py-1"), "flex-row items-center gap-1 bg-surface1 px-2")} testID={"git-group-" + props.section}>
      <UiText size="xs" weight="semibold" color="foreground-muted" tracking="wide" numberOfLines={1} class="min-w-0 shrink">
        {`${props.title} · ${props.count}`.toUpperCase()}
      </UiText>
      <View class="ml-auto shrink-0 flex-row items-center gap-1">
        <If
          when={props.section === "staged"}
          else={
            <Pressable
              role="button"
              highlight="interaction"
              accessibilityLabel="Stage all changes"
              disabled={props.busy || props.conflictsOnly}
              class={cx(inSheet() ? "min-h-8" : sizingClass("min-h", { touch: 44, pointer: 28 }), "flex-row items-center gap-1 rounded-(--radius-small) px-1.5")}
              hitSlop={inSheet() ? SHEET_ROW_SLOP : undefined}
              onPress={() => props.onStageAll()}
              testID={"git-stage-all-" + props.section}
            >
              <Icon name="plus" size={12} color="foreground-muted" />
              <UiText size="xs" color="foreground-secondary">Stage all</UiText>
            </Pressable>
          }
        >
          <Pressable
            role="button"
            highlight="interaction"
            accessibilityLabel="Unstage all changes"
            disabled={props.busy}
            class={cx(inSheet() ? "min-h-8" : sizingClass("min-h", { touch: 44, pointer: 28 }), "flex-row items-center gap-1 rounded-(--radius-small) px-1.5")}
              hitSlop={inSheet() ? SHEET_ROW_SLOP : undefined}
            onPress={() => props.onUnstageAll()}
            testID={"git-unstage-all-" + props.section}
          >
            <UiText size="xs" color="foreground-secondary">Unstage all</UiText>
          </Pressable>
        </If>
      </View>
    </View>
  );
}

function DirRow(props: { name: string; depth: number; expanded: boolean; onPress: () => void; testID: string }) {
  return (
    <Pressable
      highlight="surface2"
      role="button"
      accessibilityLabel={`${props.name} folder`}
      accessibilityState={{ expanded: props.expanded }}
      class={cx(sizingClass("min-h", { touch: 44, pointer: 36 }), "flex-row items-center gap-1.5 pr-2")}
      style={{ paddingLeft: 8 + props.depth * 14 }}
      onPress={() => props.onPress()}
      testID={props.testID}
    >
      <Icon name={props.expanded ? "chevron-down" : "chevron-right"} size={12} color="foreground-muted" />
      <UiText size="sm" color="foreground-secondary" numberOfLines={1}>{props.name}</UiText>
    </Pressable>
  );
}

/** One list row. \`row()\` is the recycled cell's accessor: this component reads it, so a reused cell
 * draws the new row's values. */
function FileListRow(props: {
  row: () => Row;
  tree: () => boolean;
  selectedKey: () => string | null;
  busy: () => boolean;
  expanded: () => ReadonlySet<string>;
  onSelect: (section: GitFileSection, file: GitListFile) => void;
  onToggleDir: (key: string) => void;
  onStageAll: (section: GitFileSection) => void;
  onUnstageAll: (section: GitFileSection) => void;
}) {
  const current = () => props.row();
  const kind = () => current().kind;
  const group = () => current().group;
  const file = (): GitListFile | undefined => {
    const value = current();
    return value.kind === "header" ? undefined : (value as FlatFileRow | TreeFileRow).file;
  };
  const tree = () => props.tree();
  const dirName = () => {
    const value = current();
    return value.kind === "dir" ? value.name : "";
  };
  const dirDepth = () => {
    const value = current();
    return value.kind === "dir" ? value.depth : 0;
  };
  const dirPath = () => {
    const value = current();
    return value.kind === "dir" ? value.path : "";
  };
  const fileDepth = () => {
    const value = current();
    if (value.kind !== "file") return 0;
    return tree() ? (value as TreeFileRow).depth : 0;
  };
  const fileName = () => {
    const value = current();
    if (value.kind !== "file") return "";
    return tree() ? (value as TreeFileRow).name : value.file!.path;
  };
  const selected = () => {
    const f = file();
    return !!f && props.selectedKey() === group().section + ":" + f.path;
  };
  return (
    <If
      when={kind() === "header"}
      else={
        <If
          when={kind() === "dir"}
          else={
            <If when={file()}>
              {(f) => (
                <Pressable
                  highlight="surface2"
                  role="button"
                  accessibilityLabel={`${f().path}, ${f().statusLabel}`}
                  accessibilityState={{ selected: selected() }}
                  class={cx(sizingClass("min-h", { touch: 44, pointer: 36 }), "flex-row items-center gap-2 pr-2", selected() && "bg-surface2")}
                  style={{ paddingLeft: 8 + fileDepth() * 14 }}
                  onPress={() => props.onSelect(group().section, f())}
                  testID={"git-file-" + group().section + "-" + f().path}
                >
                  <View class="w-4 shrink-0 items-center">
                    <UiText mono size="sm" weight="semibold" color={letterColor(f().letter, f().letter === "?" || f().statusLabel === "Untracked")} accessibilityLabel={f().statusLabel}>
                      {f().letter === "?" ? "U" : f().letter}
                    </UiText>
                  </View>
                  <View class="min-w-0 flex-1">
                    <UiText size="sm" color={selected() ? "foreground" : "foreground-secondary"} numberOfLines={1} ellipsizeMode="head">
                      {fileName()}
                    </UiText>
                  </View>
                  <View class="shrink-0 flex-row items-center gap-1.5">
                    <If when={!f().binary} else={<UiText mono size="xs" color="foreground-muted">Binary</UiText>}>
                      <UiText mono size="xs" color="diff-addition">{`+${f().additions}`}</UiText>
                      <UiText mono size="xs" color="diff-deletion">{`−${f().deletions}`}</UiText>
                    </If>
                  </View>
                </Pressable>
              )}
            </If>
          }
        >
          <DirRow
            name={dirName()}
            depth={dirDepth()}
            expanded={props.expanded().has(current().key)}
            onPress={() => props.onToggleDir(current().key)}
            testID={"git-dir-" + group().section + "-" + dirPath()}
          />
        </If>
      }
    >
      <SectionHeader
        section={group().section}
        title={group().title}
        count={group().files.length}
        busy={props.busy()}
        conflictsOnly={group().files.every((file) => file.letter === "U")}
        onStageAll={() => props.onStageAll(group().section)}
        onUnstageAll={() => props.onUnstageAll(group().section)}
      />
    </If>
  );
}

export function FileList(props: FileListProps) {
  const expanded = signal<ReadonlySet<string>>(new Set());
  const flat = computed(() => flatFileRows(props.groups));
  const tree = computed(() => treeFileRows(props.groups, expanded()));
  const rows = computed<Row[]>(() => (props.tree() ? tree() : flat()));
  const keyOf = (row: Row) => row.key;
  const toggleDir = (key: string) => {
    const next = new Set(expanded());
    if (next.has(key)) next.delete(key);
    else next.add(key);
    expanded.set(next);
  };
  return (
    <View class="min-h-0 flex-1" testID={props.testID ?? "git-file-list"}>
      <List each={rows()} keyExtractor={keyOf} estimatedItemSize={32} class="min-h-0 flex-1" testID="git-file-list-scroll">
        {(row) => (
          <FileListRow
            row={row}
            tree={props.tree}
            selectedKey={props.selectedKey}
            busy={props.busy}
            expanded={expanded}
            onSelect={props.onSelect}
            onToggleDir={toggleDir}
            onStageAll={props.onStageAll}
            onUnstageAll={props.onUnstageAll}
          />
        )}
      </List>
    </View>
  );
}
