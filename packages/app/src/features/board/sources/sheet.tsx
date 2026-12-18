// The Board sources sheet (mockup 08, the short form): the host's one GitHub project and Your items across GitHub, and
// the one host that reads them (`boardReaderHost`, a line, not a choice). Sources live on the host (board.sources.set
// with rev); the sheet reads and saves them on the reader host.
import { cleanup, computed, effect, signal, View, type JSX } from "nsh";
import type { BoardMineResponse } from "@hoorse/protocol/board";
import { useCore, type HostStore } from "../../../core";
import {
  Alert,
  BookTextProvider,
  Button,
  FormDialog,
  FormField,
  SectionHeader,
  SettingsCard,
  SettingsRow,
  Spinner,
  Switch,
  TextField,
  UiText,
} from "../../../ui";
import { isCompact } from "../../../app/platform/form-factor";
import { BOARD_OUTDATED, boardApi, boardFailure } from "../api";
import { OwnersLine } from "../owners-line";
import { localMidnight } from "../mine";
import { boardReaderHost, hostRefreshes } from "../store";
import { DeviceGroup } from "./device-group";
import {
  mineCounts,
  mineHint,
  projectSummary,
  SourcesModel,
  type MineKey,
  type ProjectCheck,
  type ProjectSummary,
} from "./model";

const MINE_ROWS: readonly { key: MineKey; label: string }[] = [
  { key: "assigned", label: "Issues assigned to you" },
  { key: "authored", label: "Your pull requests" },
  { key: "reviews", label: "Review requests" },
];

/** The Sources sheet: a fresh form per opening (docs/forms.md); closed it is not mounted. */
export function SourcesSheet(props: { open: boolean; onClose: () => void }): JSX.Element {
  return (
    <If when={props.open}>
      <SourcesDialog onClose={props.onClose} />
    </If>
  );
}

function SourcesDialog(props: { onClose: () => void }) {
  const core = useCore();
  const model = new SourcesModel();
  const reads = signal<Record<string, BoardMineResponse>>({});
  const owners = signal<readonly string[] | undefined>(undefined);
  const project = signal<ProjectSummary | null>(null);
  const projectError = signal<{ ref: string; message: string } | null>(null);
  const retryTick = signal(0);
  let generation = 0;

  const readerHost = computed(() => boardReaderHost(core));
  /** "Read on <host> · keeps the Board fresh every 5 minutes": the one host that reads, and why it was chosen. */
  const readerLine = () => {
    const host = readerHost();
    if (!host) return null;
    return hostRefreshes(host.id) ? `Read on ${host.name()} · keeps the Board fresh every 5 minutes` : `Read on ${host.name()}`;
  };
  const compact = () => isCompact();
  const buttonSize = (): "md" | "sm" => (compact() ? "md" : "sm");
  const fieldSize = (): "md" | "sm" => (compact() ? "md" : "sm");
  const counts = () => {
    const id = readerHost()?.id;
    return id ? mineCounts(reads()[id]) : null;
  };

  const loadProject = async (host: HostStore, ref: string, gen: number) => {
    try {
      const response = await boardApi(host).project({ project: ref });
      if (gen !== generation) return;
      const summary = projectSummary(ref, response);
      if (summary) {
        project.set(summary);
        projectError.set(null);
      } else {
        project.set(null);
        projectError.set({ ref, message: "Not found or no access" });
      }
    } catch (error) {
      if (gen !== generation) return;
      const failure = boardFailure(error);
      project.set(null);
      projectError.set({ ref, message: failure.kind === "outdated" ? BOARD_OUTDATED : failure.message });
    }
  };

  // Reads the reader host's sources on opening and whenever the reader host changes (or Retry is pressed).
  effect(() => {
    void retryTick();
    const host = readerHost();
    const gen = ++generation;
    cleanup(() => {
      if (generation === gen) generation++;
    });
    reads.set({});
    owners.set(undefined);
    project.set(null);
    projectError.set(null);
    model.beginLoad();
    if (!host) {
      model.failLoad({ kind: "error", message: "No host is connected" });
      return;
    }
    void (async () => {
      try {
        const response = await boardApi(host).sources();
        if (gen !== generation) return;
        model.seed(response);
        owners.set(response.owners);
        const shown = response.project ?? response.suggested;
        if (shown) void loadProject(host, shown, gen);
      } catch (error) {
        if (gen !== generation) return;
        model.failLoad(boardFailure(error));
      }
      const since = localMidnight();
      void boardApi(host).mine({ since }).then(
        (answer) => {
          if (gen !== generation) return;
          reads.set({ [host.id]: answer });
        },
        () => {},
      );
    })();
  });

  const checkProject = async (ref: string): Promise<ProjectCheck> => {
    const host = readerHost();
    if (!host) return { ok: false, message: "No host is connected" };
    try {
      const response = await boardApi(host).project({ project: ref });
      const summary = projectSummary(ref, response);
      if (!summary) return { ok: false, message: "Not found or no access" };
      project.set(summary);
      projectError.set(null);
      return { ok: true };
    } catch (error) {
      const failure = boardFailure(error);
      if (failure.kind === "outdated") return { ok: false, message: BOARD_OUTDATED };
      return { ok: false, message: failure.message };
    }
  };

  const save = async () => {
    const host = readerHost();
    if (!host) return;
    const outcome = await model.submit(
      (input, rev) => boardApi(host).saveSources({ sources: input, rev }),
      () => boardApi(host).sources(),
      boardFailure,
    );
    if (outcome === "saved") props.onClose();
  };

  return (
    <BookTextProvider>
      <FormDialog
        open
        onClose={props.onClose}
        title="Board sources"
        maxWidth={580}
        // The phone opens at 90%: the three groups fit without scrolling.
        snapPoints={["90%"]}
        pending={model.saving()}
        cancel={{ testID: "sources-cancel" }}
        submit={{
          label: "Save",
          pendingLabel: "Saving...",
          onPress: () => void save(),
          disabled: !model.canSave(),
          testID: "sources-save",
        }}
        error={model.saveError()}
        errorTestID="sources-save-error"
        testID="sources-sheet"
      >
        <View class="gap-4" testID="sources-body">
          <If when={model.loading()}>
            <View class="items-center py-6" testID="sources-loading">
              <Spinner size="small" color="foreground-muted" />
            </View>
          </If>
          <If when={!model.loading() && model.outdated()}>
            <UiText size="sm" color="foreground-muted" testID="sources-outdated">
              {BOARD_OUTDATED}
            </UiText>
          </If>
          <If when={model.loadError()}>
            <Alert
              variant="error"
              size="sm"
              title="Couldn't load Board sources"
              description={model.loadError() ?? ""}
              testID="sources-load-error"
            >
              <Button variant="outline" size={buttonSize()} onPress={() => retryTick.set(retryTick() + 1)} testID="sources-retry">
                Retry
              </Button>
            </Alert>
          </If>
          <If when={model.loaded() && !model.outdated()}>
            <>
              <OwnersLine owners={owners()} class="ml-1.5" testID="sources-owners" />
              <View class="gap-2" testID="sources-project-group">
                <SectionHeader
                  title="Project"
                  trailing={
                    <UiText size="sm" color="foreground-muted">
                      columns come from the Status field
                    </UiText>
                  }
                />
                <SettingsCard>
                  <ProjectRow model={model} project={project()} projectError={projectError()} size={buttonSize()} />
                  <If when={model.editing()}>
                    <View class="gap-3 border-t border-border p-4" testID="sources-project-editor">
                      <FormField
                        label="GitHub project"
                        hint="owner/projects/N or a GitHub project URL"
                        error={model.inputError()}
                        testID="sources-project-field"
                      >
                        <TextField
                          size={fieldSize()}
                          value={model.input()}
                          onChange={(value) => model.setInput(value)}
                          placeholder="owner/projects/N"
                          accessibilityLabel="GitHub project"
                          autoFocus
                          disabled={model.validating() || model.saving()}
                          onSubmit={() => void model.addProject(checkProject)}
                          returnKeyType="done"
                          testID="sources-project-input"
                        />
                      </FormField>
                      <View class="flex-row justify-end gap-2">
                        <Button
                          variant="secondary"
                          size={buttonSize()}
                          disabled={model.validating()}
                          onPress={() => model.cancelChange()}
                          testID="sources-project-cancel"
                        >
                          Cancel
                        </Button>
                        <Button
                          variant="default"
                          size={buttonSize()}
                          loading={model.validating()}
                          disabled={model.saving()}
                          onPress={() => void model.addProject(checkProject)}
                          testID="sources-project-confirm"
                        >
                          Use project
                        </Button>
                      </View>
                    </View>
                  </If>
                </SettingsCard>
              </View>
              <View class="gap-2" testID="sources-mine-group">
                <SectionHeader
                  title="Your items"
                  trailing={
                    <UiText size="sm" color="foreground-muted">
                      across GitHub
                    </UiText>
                  }
                />
                <SettingsCard>
                  <Each of={MINE_ROWS as { key: MineKey; label: string }[]} key={(row) => row.key}>
                    {(row) => (
                      <SettingsRow label={row().label} hint={mineHint(row().key, counts())}>
                        <Switch
                          checked={model.mine()[row().key]}
                          onChange={(value) => model.setMine(row().key, value)}
                          disabled={model.saving()}
                          accessibilityLabel={row().label}
                          testID={`sources-mine-${row().key}`}
                        />
                      </SettingsRow>
                    )}
                  </Each>
                </SettingsCard>
              </View>
            </>
          </If>
          <If when={readerLine()}>
            <View class="gap-1" testID="sources-reader">
              <UiText size="sm" color="foreground-muted" class="ml-1.5" testID="sources-reader-line">
                {readerLine()}
              </UiText>
              <UiText size="sm" color="foreground-muted" class="ml-1.5" testID="sources-host-hint">
                Change the account with gh auth switch on {readerHost()?.name()}
              </UiText>
            </View>
          </If>
          <DeviceGroup />
        </View>
      </FormDialog>
    </BookTextProvider>
  );
}

function ProjectRow(props: {
  model: SourcesModel;
  project: ProjectSummary | null;
  projectError: { ref: string; message: string } | null;
  size: "md" | "sm";
}) {
  const shown = () => props.model.effectiveProject();
  const suggested = () => props.model.isSuggested();
  const info = () => {
    const summary = props.project;
    return summary && summary.ref === shown() ? summary : null;
  };
  const error = () => {
    const failure = props.projectError;
    return failure && failure.ref === shown() ? failure : null;
  };
  const title = () => info()?.title ?? shown() ?? "No project";
  const hint = () => {
    const ref = shown();
    if (!ref) return "Add a project to show its columns on the Board.";
    const summary = info();
    if (summary) {
      const items = `${summary.total} ${summary.total === 1 ? "item" : "items"}`;
      const statuses = `${summary.statuses} ${summary.statuses === 1 ? "status" : "statuses"}`;
      return `${ref} · ${items} · ${statuses}`;
    }
    const failure = error();
    return failure ? `${ref} · ${failure.message}` : ref;
  };
  return (
    <SettingsRow label={title()} hint={hint()} testID="sources-project-row">
      <View class="flex-row flex-wrap items-center justify-end gap-2">
        <If when={suggested()}>
          <View class="rounded-(--radius-control) bg-surface2 px-2 py-1" testID="sources-project-suggested">
            <UiText size="xs" color="foreground-muted">
              Suggested
            </UiText>
          </View>
        </If>
        <Button
          variant="outline"
          size={props.size}
          disabled={props.model.saving() || props.model.validating()}
          onPress={() => props.model.beginChange()}
          testID={shown() ? "sources-project-change" : "sources-project-add"}
        >
          {shown() ? "Change" : "Add a project…"}
        </Button>
        <If when={shown()}>
          <Button
            variant="ghost"
            size={props.size}
            disabled={props.model.saving() || props.model.validating()}
            onPress={() => props.model.clearProject()}
            testID="sources-project-clear"
          >
            Clear
          </Button>
        </If>
      </View>
    </SettingsRow>
  );
}