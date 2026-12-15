import type { ActiveWork } from "./active-work.js";
import type { Edge } from "./state.js";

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
    permanent: true,
    group: null,
    kind: "native",
    createdAt: 1,
    ...overrides,
  };
}
