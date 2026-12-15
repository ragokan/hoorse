// A session's background jobs (shells, subagents, images, videos, scripts) and their details.
// The routes are protocol/src/opencode-routes.ts's `experimental.job.list`/`experimental.job.cancel`/
// `shell.get`/`shell.output`.
import type { JobInfo, ShellGetOutput, ShellOutputOutput } from "@opencode/client";
import { JobInfo as JobInfoSchema, JobUpdatePayload } from "@hoorse/protocol/app-validation";
import { ArkErrors } from "arktype/runtime";
import type { Accessor } from "nsh";
import { sameJSON, type OpenCodeApi } from "../api";
import { compareText } from "../collate";
import { ExtResource, bindToHost, type ReadState, type Retainable } from "../ext/resource";
import type { EventFrame } from "../transport";
import type { HostStore } from "./host-store";

export type { JobInfo } from "@opencode/client";
export type JobState = ReadState<readonly JobInfo[]>;

/**
 * An update applied to a session's job list (jobs.ts `applyJobUpdate`): a new running job joins;
 * an older or already-finished start is ignored; finished jobs past the newest 10 drop out.
 */
export function applyJobUpdate(jobs: readonly JobInfo[], update: JobInfo): readonly JobInfo[] {
  const index = jobs.findIndex((job) => job.id === update.id);
  if (index === -1) return update.status === "running" ? [...jobs, update] : jobs;
  const previous = jobs[index]!;
  if (previous.time.started > update.time.started) return jobs;
  if (previous.time.started === update.time.started && previous.status !== "running") return jobs;
  // Compares structurally, so the same job with its keys in another order is no update.
  const normalized = JobInfoSchema(previous);
  if (!(normalized instanceof ArkErrors) && sameJSON(normalized, update)) return jobs;
  const next = [...jobs];
  next[index] = update;
  const finished = next.filter((job) => job.status !== "running");
  if (finished.length <= 10) return next;
  const evict = new Set(finished.slice(0, -10).map((job) => job.id));
  return next.filter((job) => !evict.has(job.id));
}

/** The job an `experimental.job.updated` event carries, if valid. */
export function jobUpdate(event: { type: string; data: unknown }): JobInfo | undefined {
  if (event.type !== "experimental.job.updated") return;
  const data = JobUpdatePayload(event.data);
  if (!(data instanceof ArkErrors)) return data.info;
}

/**
 * One session's running jobs and their later updates (jobs.ts `createSessionJobRead`): the list
 * (`experimental.job.list` with `descendants: false, status: "running"`, oldest first) with
 * `experimental.job.updated` applied, including updates that arrived while the list was read.
 * `state()` (tracked) is the app's `ReadState`: disconnected until retained on a connected host;
 * after a drop it waits for the stream: `reset` reads again, `resumed` keeps the list. Retain it while it shows
 * (`retainWhileMounted(host.backgroundJobs(id))`); the session's event tier is leased meanwhile.
 */
export class SessionBackgroundJobs implements Retainable {
  private updates: Map<string, JobInfo> | undefined;
  private readonly resource: ExtResource<readonly JobInfo[]>;
  private consumers = 0;
  private stops: (() => void)[] = [];
  private releases: (() => void)[] = [];

  constructor(
    private readonly host: HostStore,
    readonly sessionID: string,
  ) {
    this.resource = new ExtResource("background jobs", async (signal) => {
      const received = new Map<string, JobInfo>();
      this.updates = received;
      try {
        const { data: jobs } = await host.api.native<{ data: JobInfo[] }>("GET", "/api/experimental/job", {
          query: { sessionID, descendants: "false", status: "running" },
          signal,
        });
        // The stream is already subscribed. Apply transitions received while the list was in flight
        // to that snapshot; a terminal update can remove a job returned by an older list.
        return [...received.values()].reduce<readonly JobInfo[]>(
          applyJobUpdate,
          [...jobs].sort((a, b) => a.time.started - b.time.started || compareText(a.id, b.id)),
        );
      } finally {
        if (this.updates === received) this.updates = undefined;
      }
    });
  }

  readonly state: Accessor<JobState> = () => this.resource.state();
  /** The jobs last read, kept while loading again, offline or after a failure (tracked). */
  readonly data: Accessor<readonly JobInfo[] | undefined> = () => this.resource.data();

  retain(): () => void {
    if (++this.consumers === 1) {
      this.stops.push(this.host.events.leaseSession(this.sessionID));
      // A reconnect waits for the stream: a resume keeps the jobs and a reset reads them; reading on
      // the host coming online would only repeat that read.
      const binding = bindToHost(this.host, [this.resource], { followStream: true });
      this.stops.push(() => binding.release());
      this.stops.push(this.host.events.subscribe((frame) => this.onFrame(frame)));
      this.releases.push(this.resource.retain());
    }
    let released = false;
    return () => {
      if (released) return;
      released = true;
      if (--this.consumers > 0) return;
      for (const release of this.releases.splice(0)) release();
      for (const stop of this.stops.splice(0)) stop();
    };
  }

  /** Reads the list again (Retry); resolves when that read settles. */
  refresh(): Promise<void> {
    return this.resource.refresh();
  }

  private onFrame(frame: EventFrame) {
    if (frame.type !== "event") return;
    const job = jobUpdate(frame.event);
    if (job?.sessionID !== this.sessionID) return;
    if (this.updates) this.updates.set(job.id, job);
    else this.resource.patch((current) => applyJobUpdate(current, job));
  }

  dispose() {
    for (const release of this.releases.splice(0)) release();
    for (const stop of this.stops.splice(0)) stop();
    this.consumers = 0;
    this.resource.dispose();
  }
}

/** A shell's details (`shell.get`). */
type NativeShell = ShellGetOutput["data"];
export type ShellDetails = Pick<NativeShell, "status" | "time" | "exit"> & Partial<Pick<NativeShell, "id" | "command" | "file">>;

/** `shell.get` (`GET /api/shell/{id}` at `directory`). */
export async function readShellDetails(api: OpenCodeApi, directory: string, id: string, signal?: AbortSignal): Promise<ShellDetails> {
  const { data } = await api.native<ShellGetOutput>("GET", `/api/shell/${encodeURIComponent(id)}`, { dir: directory, signal });
  return data;
}

/** At most this much of a running command's output shows, its newest end (tool-calls/live-shell-output.ts). */
export const LIVE_SHELL_OUTPUT_WINDOW = 65_536;
/** How often a running command's open details and the Background work panel read new output. */
export const LIVE_SHELL_OUTPUT_POLL_MS = 1_000;

/** One `shell.output` page: `output` from `cursor`, the file's `size`, and where the next read starts. */
export type ShellOutputPage = Omit<ShellOutputOutput["data"], "truncated">;

/** A running command's newest output window, and the byte offset its next read starts at. */
export interface LiveShellOutput {
  output: string;
  cursor: number;
}

/** `shell.output` at `directory` (`GET /api/shell/{id}/output`) from byte `cursor`, at most a window. */
export async function readShellOutputPage(
  api: OpenCodeApi,
  directory: string,
  id: string,
  cursor: number,
  signal?: AbortSignal,
): Promise<ShellOutputPage> {
  const { data } = await api.native<ShellOutputOutput>("GET", `/api/shell/${encodeURIComponent(id)}/output`, {
    dir: directory,
    signal,
    query: { cursor: String(cursor), limit: String(LIVE_SHELL_OUTPUT_WINDOW) },
  });
  return data;
}

/**
 * Reads what a running command printed after `previous`. OpenCode's `cursor` is a byte offset and
 * each read returns the next one, so a read carries only new output. The first read, and one that
 * finds more than a window unread, takes only the last window. Pass the previous result back on the
 * next poll.
 */
export async function readLiveShellOutput(
  read: (cursor: number) => Promise<ShellOutputPage>,
  previous: LiveShellOutput | undefined,
): Promise<LiveShellOutput> {
  let kept = previous?.output ?? "";
  let cursor = previous?.cursor;
  if (cursor === undefined) {
    const { size } = await read(Number.MAX_SAFE_INTEGER);
    cursor = Math.max(0, size - LIVE_SHELL_OUTPUT_WINDOW);
  }
  let page = await read(cursor);
  if (page.size - page.cursor > LIVE_SHELL_OUTPUT_WINDOW) {
    page = await read(page.size - LIVE_SHELL_OUTPUT_WINDOW);
    kept = "";
  }
  return { output: (kept + page.output).slice(-LIVE_SHELL_OUTPUT_WINDOW), cursor: page.cursor };
}
