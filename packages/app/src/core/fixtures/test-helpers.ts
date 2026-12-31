// Small builders shared by the core's headless tests.
import { fixtureTokens } from "./builders";
import { createFixtureCore, fixtureIds, fixtureTransport, type FakeTransport, type FixtureCoreOptions } from "./index";
import type { AssistantMessage, MessageInfo, Project, SessionInfo } from "../types";
import type { SessionNode } from "../model/tree";

/** A plain root session (stands in for the app tests' recorded session). */
export function testSession(id: string, changes: Partial<SessionInfo> = {}): SessionInfo {
  return {
    id,
    projectID: "prj_test",
    title: id,
    cost: 0,
    tokens: fixtureTokens(),
    time: { created: 1, updated: 1 },
    location: { directory: "/repo" },
    ...changes,
  };
}

export function testNode(
  id: string,
  children: SessionNode[] = [],
  changes: Partial<SessionInfo> = {},
  serverId = "fixture",
): SessionNode {
  return { serverId, session: testSession(id, changes), children };
}

/** A project row for catalog and colour tests. */
export function testProject(id: string, canonical: string, name: string, updated = 1_000): Project {
  return { id, canonical, vcs: "git", name, time: { created: 1, updated, active: updated }, sandboxes: [] };
}

/** Resolves once `condition` holds (polls every 5 ms), else rejects naming `what`. */
export async function until(condition: () => boolean, what: string, timeout = 3000): Promise<void> {
  const start = Date.now();
  while (!condition()) {
    if (Date.now() - start > timeout) throw new Error(`timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

/** The node for session `id` in a tree, at any depth. */
export function findNode(nodes: readonly SessionNode[], id: string): SessionNode | undefined {
  for (const node of nodes) {
    if (node.session.id === id) return node;
    const found = findNode(node.children, id);
    if (found) return found;
  }
  return undefined;
}

/** Waits `ms` real milliseconds. */
export const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** A promise with its resolve/reject. */
export function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

export async function readyFixtureCore(options: FixtureCoreOptions, what = "the fixture host", timeout = 3000) {
  const core = createFixtureCore(options);
  const host = core.host("local")!;
  await until(() => host.phase() === "ready", what, timeout);
  return { core, host, fake: fixtureTransport(core) };
}

/** The reply the in-flight text tests stream into `fixtureIds.idle`. */
export const STREAMING_REPLY = "msg_zz_streaming";
export const streamingAt = { sessionID: fixtureIds.idle, assistantMessageID: STREAMING_REPLY };
/** Whether a route is a page of a session's messages. */
export const isMessagePage = (path: string) => /\/session\/[^/]+\/message$/.test(path);

export function startStreamingStep(fake: FakeTransport): void {
  fake.emit("session.step.started", { ...streamingAt, agent: "build", model: { providerID: "anthropic", id: "claude" }, started: Date.now() });
}

/**
 * Answers page reads with the streaming reply as `edit` makes it: the daemon's view of the
 * reply, which can be ahead of the stream (or read an open part as ""). Returns the removal.
 */
export function pageShows(fake: FakeTransport, edit: (message: AssistantMessage) => AssistantMessage): () => void {
  return fake.addRoute(async (call, next) => {
    if (call.method !== "GET" || !isMessagePage(call.path)) return undefined;
    const answer = await next();
    const body = answer.body as { encoding: "json"; data: { data: MessageInfo[] } };
    const data = body.data.data.map((item) => (item.id === STREAMING_REPLY ? edit(item as AssistantMessage) : item));
    return { ...answer, body: { ...body, data: { ...body.data, data } } };
  });
}
