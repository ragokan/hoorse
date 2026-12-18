// The phone's pipeline (PLAN-v2 §1.13): stage chips "Draft 2 · Failing 1 · Review 10 · Changes 1 · Approved 3" over one
// virtualized list, grouped by repository header rows; the mini-cards fill the width.
import { List, signal, View, type JSX } from "nsh";
import type { PullStage } from "@hoorse/protocol/board";
import { UiText } from "../../../ui";
import { BoardChips } from "../chips";
import { TABULAR } from "../project/tab";
import { PullCard } from "./card";
import { RepoMark } from "./grid";
import { firstStage, STAGE_COLUMNS, stageList, type PipelineRow, type StageListEntry } from "./model";

const repoEntry = (entry: StageListEntry) => (entry.kind === "repo" ? entry : undefined);
const pullEntry = (entry: StageListEntry) => (entry.kind === "pull" ? entry : undefined);

function entryKey(entry: StageListEntry): string {
  return entry.kind === "repo" ? `repo:${entry.row.repo.repo}` : `pull:${entry.pull.item.ref}`;
}

export function PullsPhone(props: {
  rows: PipelineRow[];
  counts: Record<PullStage, number>;
  login: string | null;
  onOpen: (ref: string) => void;
}): JSX.Element {
  const chosen = signal<PullStage | null>(null);
  const stage = (): PullStage => chosen() ?? firstStage(props.counts);
  const column = () => STAGE_COLUMNS.find((entry) => entry.stage === stage())!;
  const chips = () =>
    STAGE_COLUMNS.map((entry) => ({
      id: entry.stage,
      name: entry.short,
      count: props.counts[entry.stage],
      ...(entry.tone ? { tone: entry.tone } : {}),
      testID: `pulls-chip-${entry.stage}`,
    }));
  const entries = () => stageList(props.rows, stage());
  return (
    <View class="min-h-0 flex-1 flex-col" testID="pulls-phone">
      <BoardChips chips={chips()} selected={stage()} onSelect={(id) => chosen.set(id as PullStage)} testID="pulls-chips" />
      <If
        when={entries().length > 0}
        else={
          <View class="items-center px-4 py-8" testID="pulls-phone-empty">
            <UiText size="sm" color="foreground-muted">
              {`Nothing in ${column().name}`}
            </UiText>
          </View>
        }
      >
        <List
          each={entries()}
          keyExtractor={entryKey}
          estimatedItemSize={96}
          class="min-h-0 flex-1"
          contentClass="gap-2 px-3 pt-[2px] pb-4"
          testID={`pulls-list-${stage()}`}
        >
          {(entry) => (
            <If
              when={repoEntry(entry())}
              else={<If when={pullEntry(entry())}>{(value) => <PullCard pull={value().pull} login={props.login} compact onOpen={props.onOpen} />}</If>}
            >
              {(value) => (
                <View class="min-h-[44px] flex-row items-center gap-2 pt-2" testID={`pulls-phone-repo-${value().row.repo.repo}`}>
                  <RepoMark initial={value().row.initial} size={20} />
                  <UiText size="sm" weight="medium" color="foreground" numberOfLines={1} class="min-w-0 shrink">
                    {value().row.name}
                  </UiText>
                  <UiText size="xs" color="foreground-muted" numberOfLines={1} class="min-w-0 shrink">
                    {value().row.meta}
                  </UiText>
                  <View class="min-w-0 flex-1" />
                  <UiText size="xs" color="foreground-muted" style={TABULAR}>
                    {value().count}
                  </UiText>
                </View>
              )}
            </If>
          )}
        </List>
      </If>
    </View>
  );
}