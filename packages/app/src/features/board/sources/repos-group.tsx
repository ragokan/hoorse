// The Sources sheet's Repositories group (PLAN-v2 §1.6): the pull request pipeline's repositories, shown only for a
// host whose `board.sources.get` answered `repos`. One row per repository with its last read (or its error), a scope
// picker and a switch (off removes it on Save); derived ones are marked Suggested until one is touched. "Add a
// repository…" takes owner/name or a GitHub URL, which the next read checks (§1.16 #12).
import { cleanup, effect, signal, untracked, View, type JSX } from "nsh";
import type { BoardPullsResponse } from "@hoorse/protocol/board";
import { isCompact } from "../../../app/platform/form-factor";
import { useCore } from "../../../core";
import { Button, FormField, SectionHeader, Select, SettingsCard, SettingsRow, Switch, TextField, UiText } from "../../../ui";
import { boardApi } from "../api";
import { repoHint, type RepoRow, type SourcesModel } from "./model";

const SCOPES = [
  { value: "all", label: "All" },
  { value: "mine", label: "Mine" },
];

function Row(props: { model: SourcesModel; row: RepoRow; pulls: BoardPullsResponse | null; size: "sm" | "md" }): JSX.Element {
  const label = () => props.row.repo;
  return (
    <SettingsRow label={label()} hint={repoHint(props.row, props.pulls)} testID={`sources-repo-${props.row.repo}`}>
      <View class="flex-row flex-wrap items-center justify-end gap-2">
        <If when={props.row.suggested}>
          <View class="rounded-(--radius-control) bg-surface2 px-2 py-1" testID={`sources-repo-suggested-${props.row.repo}`}>
            <UiText size="xs" color="foreground-muted">
              Suggested
            </UiText>
          </View>
        </If>
        <Select
          size={props.size}
          options={SCOPES}
          value={props.row.prs}
          onChange={(value) => props.model.setRepoScope(props.row.repo, value === "mine" ? "mine" : "all")}
          accessibilityLabel={`Which pull requests of ${label()}`}
          disabled={props.model.saving()}
          testID={`sources-repo-scope-${props.row.repo}`}
          optionTestID={(value) => `sources-repo-scope-${props.row.repo}-${value}`}
        />
        <Switch
          checked={props.row.on}
          onChange={(value) => props.model.setRepoOn(props.row.repo, value)}
          disabled={props.model.saving()}
          accessibilityLabel={label()}
          testID={`sources-repo-on-${props.row.repo}`}
        />
      </View>
    </SettingsRow>
  );
}

export function RepositoriesGroup(props: { model: SourcesModel; hostId: string | null }): JSX.Element | null {
  const core = useCore();
  const read = signal<{ hostId: string; answer: BoardPullsResponse } | null>(null);
  const pulls = () => {
    const current = read();
    return current && current.hostId === props.hostId ? current.answer : null;
  };
  const size = (): "sm" | "md" => (isCompact() ? "md" : "sm");

  // One read of the pipeline per host for the rows' counts and the suggested repositories; a failure leaves the hints plain.
  effect(() => {
    const id = props.hostId;
    const known = props.model.reposKnown();
    const host = id ? core.host(id) : undefined;
    if (!id || !host || !known) return;
    const controller = new AbortController();
    cleanup(() => controller.abort());
    boardApi(host)
      .pulls(controller.signal)
      .then((answer) => {
        if (controller.signal.aborted) return;
        untracked(() => {
          read.set({ hostId: id, answer });
          props.model.seedDerived(answer);
        });
      })
      .catch(() => {});
  });

  return (
    <If when={props.model.reposKnown()}>
      <View class="gap-2" testID="sources-repos-group">
        <SectionHeader
          title="Repositories"
          trailing={
            <UiText size="sm" color="foreground-muted">
              for the Pull requests view
            </UiText>
          }
        />
        <SettingsCard>
          <Each of={props.model.repoRows()} key={(row) => row.repo}>
            {(row) => <Row model={props.model} row={row()} pulls={pulls()} size={size()} />}
          </Each>
          <If
            when={props.model.addingRepo()}
            else={
              <View class="flex-row border-t border-border p-4 first:border-t-0">
                <Button
                  variant="outline"
                  size={size()}
                  disabled={props.model.saving()}
                  onPress={() => props.model.beginRepo()}
                  testID="sources-repo-add"
                >
                  Add a repository…
                </Button>
              </View>
            }
          >
            <View class="gap-3 border-t border-border p-4 first:border-t-0" testID="sources-repo-editor">
              <FormField label="Repository" hint="owner/name or a GitHub repository URL" error={props.model.repoError()} testID="sources-repo-field">
                <TextField
                  size={size()}
                  value={props.model.repoInput()}
                  onChange={(value) => props.model.setRepoInput(value)}
                  placeholder="owner/name"
                  accessibilityLabel="Repository"
                  autoFocus
                  disabled={props.model.saving()}
                  onSubmit={() => void props.model.addRepo()}
                  returnKeyType="done"
                  testID="sources-repo-input"
                />
              </FormField>
              <View class="flex-row justify-end gap-2">
                <Button variant="secondary" size={size()} onPress={() => props.model.cancelRepo()} testID="sources-repo-cancel">
                  Cancel
                </Button>
                <Button variant="default" size={size()} disabled={props.model.saving()} onPress={() => void props.model.addRepo()} testID="sources-repo-confirm">
                  Add
                </Button>
              </View>
            </View>
          </If>
        </SettingsCard>
      </View>
    </If>
  );
}