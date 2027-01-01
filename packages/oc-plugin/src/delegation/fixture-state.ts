import { OpenCode, type JobInfo, type SessionInboxInfo, type SessionInfo } from "@opencode/client";
import type { ActiveWork } from "./active-work.js";
import type { Edge } from "./state.js";
import type { Context } from "@opencode/plugin/promise/plugin";

export { memoryStorage } from "../runtime/fixtures/storage.js";

/** Native activity with no job list read. */
export function withoutJobs(active: ActiveWork["active"]): ActiveWork {
  return { active, jobs: new Set(), unreadable: false };
}

/** A complete stored edge; a test overrides the fields it exercises. */
export function testEdge(overrides: Partial<Edge> = {}): Edge {
  return {
    version: 1,
    parentSessionID: "parent",
    messageID: "message",
    callID: "call",
    sessionID: "child",
    operationID: "operation",
    inputDigest: "digest",
    inputID: "input",
    logicalDepth: 1,
    group: null,
    kind: "native",
    createdAt: 1,
    ...overrides,
  };
}

/** A user's input waiting in a session's queue. */
export function queuedInput(sessionID: string): SessionInboxInfo {
  return {
    id: "input",
    sessionID,
    time: { created: 1 },
    type: "user",
    delivery: "queue",
    payload: { text: "queued" },
  };
}

/** A session as native reports it, with the fields the type requires filled in. */
export function testSession(
  fields: Pick<SessionInfo, "id"> &
    Omit<Partial<SessionInfo>, "time"> & { time?: Partial<SessionInfo["time"]> },
): SessionInfo {
  return {
    projectID: "project",
    cost: 0,
    tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
    location: { directory: `/work/${fields.id}` },
    ...fields,
    time: { created: 1, updated: 1, ...fields.time },
  };
}

/** The `ctx.session` of a plugin that may only read sessions, by default any one it is asked for. */
export function readOnlySessions(
  get: Context["session"]["get"] = async ({ sessionID }) => testSession({ id: sessionID }),
): Context["session"] {
  const sdk = OpenCode.make({ baseUrl: "http://sessions.invalid" });
  return {
    ...sdk.session,
    wait: sdk.experimental.session.wait,
    instructions: sdk.experimental.session.instructions,
    hook: async () => {
      throw new Error("Unexpected session hook");
    },
    get,
  };
}

/** A shell job one session is running. */
export function runningJob(sessionID: string): JobInfo {
  return {
    kind: "shell",
    id: `job-${sessionID}`,
    sessionID,
    status: "running",
    time: { started: 1 },
    shellID: `shell-${sessionID}`,
    command: "sleep 1",
  };
}
