// The apps list (desktop sizes): "Apps · N" (`base` medium
// muted) with the Memory / CPU sort (SegmentedControl sm); a `surface1` card (radius 12, 1 px `border`) of
// rows (min height 52, padding 4×12, gap 12, `interaction-highlight` pressed, a bottom `border`): a 13 pt
// disclosure, the 24 pt icon, name (`base`) and process count (`sm` muted), CPU (64 wide, `sm` muted,
// tabular) and memory (144 wide: `sm` medium tabular over a 4 pt `surface2` bar filled `surface4`). The top
// 15 show; "Show N more" / "Show fewer" (ghost sm) reveals the rest and Other. A row opens its processes
// (`surface0`, padding 8, 24 left, gap 4). The note (`sm` muted, 4 above) closes the list; it says "resident size" instead of
// "footprint" when the snapshot carries `residentMemory` (a Mac too busy to report footprints).
import { computed, Image, type JSX, List, signal, View } from "nsh";
import { Progress } from "nsh/base";
import type { MachineGroup, MachineSnapshot, MachineSort } from "@hoorse/protocol/machine";
import { machineBytes, machineCpu } from "../../core/ext";
import { Button, FileIcon, Icon, Pressable, SegmentedControl, UiText } from "../../ui";

const SORTS = [
  { value: "memory" as const, label: "Memory", testID: "machine-sort-memory" },
  { value: "cpu" as const, label: "CPU", testID: "machine-sort-cpu" },
];
/** Rows shown before "Show more". */
export const VISIBLE_GROUPS = 15;

const RUNTIME_ICONS = new Map([
  ["bun", "runtime.bun"],
  ["node", "runtime.node"],
  ["deno", "runtime.deno"],
  ["python", "runtime.py"],
  ["python3", "runtime.py"],
  ["ruby", "runtime.rb"],
  ["go", "runtime.go"],
  ["java", "runtime.java"],
  ["docker", "runtime.dockerfile"],
  ["rustc", "runtime.rs"],
  ["php", "runtime.php"],
  ["swift", "runtime.swift"],
]);

const TABULAR = { fontVariant: ["tabular-nums" as const] };

// Whether a poll's app is the one already shown: the same figures.
const sameApp = (a: MachineGroup, b: MachineGroup) => JSON.stringify(a) === JSON.stringify(b);

// Show more's top side stops at the 1 pt gap under the host card above (the card keeps its frame): 39 on touch.
export const SHOW_MORE_HIT_SLOP = { top: 1, bottom: 6 } as const;

export function MachineApps(props: {
  snapshot: MachineSnapshot;
  sort: MachineSort;
  onSort: (sort: MachineSort) => void;
  icons: ReadonlyMap<string, string>;
}) {
  const showAll = signal(false);
  const expanded = signal<ReadonlySet<string>>(new Set());
  // A poll brings new objects for the same apps. An app whose figures did not change keeps its last object, so its row
  // is not updated: only the rows of the apps that changed are (their rows are keyed by MachineGroup.id, below).
  const groups = computed<readonly MachineGroup[]>((previous: readonly MachineGroup[] | undefined) => {
    const last = new Map((previous ?? []).map((group) => [group.id, group] as const));
    const next = props.snapshot.groups.map((group) => {
      const kept = last.get(group.id);
      return kept && sameApp(kept, group) ? kept : group;
    });
    // The same apps again: the same array, so what reads the list (its title, its footer) does not change either.
    return previous && next.length === previous.length && next.every((group, index) => group === previous[index]) ? previous : next;
  });
  const other = () => props.snapshot.other;
  const shown = () => (showAll() ? groups() : groups().slice(0, VISIBLE_GROUPS));
  const maxMemory = () => groups().reduce((max, group) => Math.max(max, group.memory), 1);
  const toggle = (id: string) => {
    const next = new Set(expanded());
    if (next.has(id)) next.delete(id);
    else next.add(id);
    expanded.set(next);
  };
  const more = () => Math.max(0, groups().length - VISIBLE_GROUPS);
  const moreLabel = () => (more() ? `Show ${more()} more` : "Show more");
  const hasMore = () => more() > 0 || other() !== null;
  const groupCount = () => groups().length + (other()?.groupCount ?? 0);
  return (
    <View class="gap-2">
      <View class="flex-row items-center justify-between">
        <UiText size="base" weight="medium" color="foreground-muted" testID="machine-apps-title">
          {`Apps · ${groupCount()}`}
        </UiText>
        <SegmentedControl testID="machine-sort" size="sm" options={SORTS} value={props.sort} onChange={props.onSort} />
      </View>
      <List
        viewport="parent"
        each={shown() as MachineGroup[]}
        keyExtractor={(group: MachineGroup) => group.id}
        estimatedItemSize={53}
        class="overflow-hidden rounded-(--radius-container) border border-border-over-page bg-surface1"
        testID="machine-apps"
        footer={
          <View>
            <If when={showAll() ? other() : null}>
              {(rest) => (
                <View class="border-b border-border" testID="machine-other">
                  <View class="min-h-[52px] flex-row items-center gap-2 px-2 py-1 md:gap-3 md:px-3">
                    <View class="w-[13px]" />
                    <Avatar>·</Avatar>
                    <View class="min-w-0 flex-1 gap-0.5">
                      <UiText size="base">Other</UiText>
                      <UiText size="sm" color="foreground-muted">
                        {`${rest().groupCount} apps · ${rest().processCount} processes`}
                      </UiText>
                    </View>
                    <Stats cpu={rest().cpu} memory={rest().memory} maxMemory={maxMemory()} />
                  </View>
                </View>
              )}
            </If>
            <If when={hasMore()}>
              <View class="border-b border-border">
                <Button variant="ghost" size="sm" testID="machine-show-more" hitSlop={SHOW_MORE_HIT_SLOP} onPress={() => showAll.set(!showAll())}>
                  {showAll() ? "Show fewer" : moreLabel()}
                </Button>
              </View>
            </If>
            <If when={!groupCount()}>
              <UiText size="base" color="foreground-muted" class="p-4">
                No processes reported
              </UiText>
            </If>
          </View>
        }
      >
        {(group) => (
          <Group
            entry={group()}
            open={expanded().has(group().id)}
            onToggle={toggle}
            maxMemory={maxMemory()}
            png={group().iconKey ? props.icons.get(group().iconKey!) : undefined}
          />
        )}
      </List>
      <UiText size="sm" color="foreground-muted" class="mt-1">
        {props.snapshot.residentMemory
          ? "App CPU is measured per core. App memory adds the resident size of each process (this Mac was too busy to report footprints), so it does not add up to the Memory ring."
          : "App CPU is measured per core. App memory adds the footprint of each process, so it does not add up to the Memory ring."}
      </UiText>
    </View>
  );
}

function Group(props: {
  entry: MachineGroup;
  open: boolean;
  onToggle: (id: string) => void;
  maxMemory: number;
  png: string | undefined;
}) {
  const entry = () => props.entry;
  return (
    <View class="border-b border-border" testID="machine-app-group">
      <Pressable
        role="button"
        expanded={props.open}
        accessibilityLabel={entry().name}
        highlight="interaction"
        focusRing="inside"
        testID={`machine-app-${entry().id}`}
        class="min-h-[52px] flex-row items-center gap-2 px-2 py-1 md:gap-3 md:px-3"
        onPress={() => props.onToggle(entry().id)}
      >
        <View class="w-[13px]">
          <Icon name={props.open ? "chevron-down" : "chevron-right"} size={13} color="foreground-muted" />
        </View>
        <GroupIcon id={entry().id} name={entry().name} png={props.png} />
        <View class="min-w-0 flex-1 gap-0.5">
          <UiText size="base" numberOfLines={1}>
            {entry().name}
          </UiText>
          <UiText size="sm" color="foreground-muted">
            {`${entry().processCount} ${entry().processCount === 1 ? "process" : "processes"}`}
          </UiText>
        </View>
        <Stats cpu={entry().cpu} memory={entry().memory} maxMemory={props.maxMemory} />
      </Pressable>
      <If when={props.open}>
        <View class="gap-1 bg-surface0 p-2 pl-6" testID="machine-processes">
          <Each of={entry().processes} key={(process) => process.pid}>
            {(process) => (
              <View class="flex-row items-center gap-2 py-1 md:gap-3">
                <UiText size="sm" color="foreground-muted" numberOfLines={1} class="flex-1">
                  {process().name}
                </UiText>
                <UiText size="sm" color="foreground-muted">{`PID ${process().pid}`}</UiText>
                <UiText size="sm" color="foreground-muted" numberOfLines={1} class="w-16" style={{ ...TABULAR, textAlign: "right" }}>
                  {machineCpu(process().cpu, 1)}
                </UiText>
                <UiText size="sm" color="foreground-muted" class="w-20 md:w-36" style={{ textAlign: "right" }}>
                  {machineBytes(process().memory)}
                </UiText>
              </View>
            )}
          </Each>
          <If when={entry().processCount > entry().processes.length}>
            <UiText size="sm" color="foreground-muted">
              {`And ${entry().processCount - entry().processes.length} more processes`}
            </UiText>
          </If>
        </View>
      </If>
    </View>
  );
}

function Stats(props: { cpu: number | null; memory: number; maxMemory: number }) {
  return (
    <>
      <UiText size="sm" color="foreground-muted" numberOfLines={1} class="w-16" style={{ ...TABULAR, textAlign: "right" }}>
        {machineCpu(props.cpu, 1)}
      </UiText>
      <View class="w-20 gap-1 md:w-36">
        <UiText size="sm" weight="medium" style={{ ...TABULAR, textAlign: "right" }}>
          {machineBytes(props.memory)}
        </UiText>
        <Progress
          value={(props.memory / props.maxMemory) * 100}
          accessibilityLabel="Memory"
          trackClass="h-1 w-full rounded-(--radius-round) bg-surface2"
          indicatorClass="h-full rounded-(--radius-round) bg-surface4"
        />
      </View>
    </>
  );
}

function GroupIcon(props: { id: string; name: string; png: string | undefined }) {
  const content = (): JSX.Element => {
    const id = props.id;
    if (id === "hoorse")
      return (
        <Avatar>
          <Icon name="hoorse-logo" size={20} />
        </Avatar>
      );
    if (id === "system")
      return (
        <Avatar>
          <Icon name="apple" size={15} />
        </Avatar>
      );
    if (id === "claude code" || id === "opencode")
      return (
        <Avatar>
          <Icon name={id === "claude code" ? "claude" : "opencode"} size={16} />
        </Avatar>
      );
    if (props.png) return <Image src={`data:image/png;base64,${props.png}`} class="size-6" testID={`machine-icon-${id}`} />;
    const runtime = RUNTIME_ICONS.get(id);
    if (runtime) return <FileIcon size={24} fileName={runtime} />;
    return <Avatar>{props.name.slice(0, 1).toUpperCase()}</Avatar>;
  };
  return <>{content()}</>;
}

function Avatar(props: { children?: JSX.Element | string }) {
  return (
    <View class="size-6 items-center justify-center rounded-(--radius-small) bg-surface4">
      <If when={typeof props.children === "string"} else={props.children as JSX.Element}>
        <UiText size="sm" weight="bold">
          {props.children as string}
        </UiText>
      </If>
    </View>
  );
}