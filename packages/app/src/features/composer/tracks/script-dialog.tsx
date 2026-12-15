// Open on a Code Mode script's row in the background work panel: the script and what it returned and logged, in the
// app's dialog (a bottom sheet below 600 pt), drawn by the timeline's own script view. OpenCode's job record holds
// neither, so both come from the session's messages (core/model/script-job.ts); a script older than the loaded
// messages is found by paging back (core/stores/script-job.ts). A running script has no output to show: OpenCode
// reports it when the script ends.
import { cleanup, computed, effect, signal, untracked, View } from "nsh";
import type { ToolCallDetail } from "../../../core";
import { scriptJob, type ScriptJob } from "../../../core/model/script-job";
import { readScriptJob } from "../../../core/stores/script-job";
import { Dialog, UiText } from "../../../ui";
import { ToolCallDetailsContent } from "../../timeline";
import type { BackgroundWork, BackgroundWorkItem } from "./background";

const END_LABELS = { completed: "Completed", error: "Failed", cancelled: "Canceled" } as const;

/** The dialog for the script `work.script()` names. It closes through `work`, which clears the script once the dialog has gone. */
export function ScriptJobDialog(props: { work: BackgroundWork }) {
  return (
    <If when={props.work.script()}>
      {(shown) => <ScriptJobView work={props.work} item={untracked(shown).item} open={() => shown().open} />}
    </If>
  );
}

function ScriptJobView(props: { work: BackgroundWork; item: BackgroundWorkItem; open: () => boolean }) {
  const job = createScriptJob(props.work, props.item.id);
  // The row as the job list has it now: a snapshot would say a finished script still runs.
  const item = () => props.work.rows().find((entry) => entry.id === props.item.id) ?? props.item;
  const running = () => job.end() === undefined && props.work.live(item());
  const status = () => {
    const ended = job.end();
    if (ended) return END_LABELS[ended];
    if (running()) return "Running";
    return item().status === "error" ? "Failed" : item().status === "cancelled" ? "Canceled" : "Finished";
  };
  const notice = (): string | undefined => {
    if (job.readError()) return `Could not read the script: ${job.readError()}`;
    if (job.code() === undefined) return job.reading() ? "Reading the session's messages…" : "This script is not in the session's last 1000 messages.";
    if (running()) return "The output appears here when the script finishes; OpenCode reports it only then.";
    if (job.end() === undefined) return "The script's output was not found in the session's messages.";
    return job.output() ? undefined : "The script finished without output.";
  };
  const detail = (): ToolCallDetail => ({
    type: "unknown",
    input: null,
    output: null,
    script: { code: job.code() ?? "", ...(job.output() ? { output: job.output() } : {}) },
  });
  return (
    <Dialog
      open={props.open()}
      title="Code Mode script"
      subtitle={status()}
      maxWidth={880}
      height={680}
      scroll={false}
      flush
      testID="script-job-dialog"
      onClose={props.work.closeScript}
      onDismiss={props.work.clearScript}
    >
      <View class="min-h-0 flex-1" testID="script-job-content">
        <If when={notice()}>
          {(text) => (
            <UiText size="sm" color="foreground-muted" class="px-4 py-3" testID="script-job-notice">
              {text()}
            </UiText>
          )}
        </If>
        <If when={job.code() !== undefined}>
          <ToolCallDetailsContent toolName="execute" detail={detail()} fillAvailableHeight />
        </If>
      </View>
    </Dialog>
  );
}

/** The job's code and result: from the loaded messages, else one read of the history that stops at its `execute` call. */
function createScriptJob(work: BackgroundWork, jobID: string) {
  const timeline = computed(() => work.host()?.timeline(work.sessionId));
  // The loaded messages are the newest; the call that started a long run may be older than them.
  const loaded = computed(() => scriptJob(timeline()?.messages() ?? [], jobID));
  const loadedCode = computed(() => loaded().code);
  const older = signal<ScriptJob | undefined>(undefined);
  const reading = signal(false);
  const readError = signal<string | undefined>(undefined);
  effect(() => {
    const host = work.host();
    if (!host?.connected() || loadedCode() !== undefined) return;
    const controller = new AbortController();
    cleanup(() => controller.abort());
    untracked(() => {
      reading.set(true);
      readError.set(undefined);
      readScriptJob(host, work.sessionId, jobID, controller.signal)
        .then((read) => older.set(read))
        .catch((error: unknown) => {
          if (!controller.signal.aborted) readError.set(error instanceof Error ? error.message : String(error));
        })
        .finally(() => {
          if (!controller.signal.aborted) reading.set(false);
        });
    });
  });
  return {
    code: computed(() => loadedCode() ?? older()?.code),
    // The notice arrives after the call, so a result in the loaded messages is the newer.
    output: computed(() => loaded().result?.output ?? older()?.result?.output),
    end: computed(() => loaded().result?.end ?? older()?.result?.end),
    reading,
    readError,
  };
}
