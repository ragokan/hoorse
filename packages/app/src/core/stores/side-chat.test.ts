// Side chat: open forks, names and lists the fork on the
// scope session; a retry resumes the acknowledged fork; close archives and unlists it.
import { readyFixtureCore, until as waitForCondition } from "../fixtures/test-helpers";
import { describe, expect, test } from "nsh/test";
import { fixtureIds, fixtureTransport } from "../fixtures";
import { readSideChats } from "../model/side-chat";
import type { SessionInfo } from "../types";
import { ANNOTATION_HOLD_MS } from "./host-store";

const until = (condition: () => boolean, what: string, timeout = 5000) => waitForCondition(condition, what, timeout);

async function ready() {
  const { core, host } = await readyFixtureCore({ offlineHost: false }, "the fixture host", 5000);
  const fake = fixtureTransport(core);
  return { core, host, fake };
}

type Fake = ReturnType<typeof fixtureTransport>;

/**
 * Holds the Side chat's write (`annotations.apply`) before it is sent, and every read `match` picks from then on after it
 * is answered (the host's state when it was asked): `reads[n]()` lets the n-th such read land. A read asked before the
 * write is acknowledged can then land after one asked once it is, in the order a test chooses.
 */
function interleave(fake: Fake, match: (input: Parameters<Fake["call"]>[0]) => boolean) {
  const call = fake.call.bind(fake);
  const reads: (() => void)[] = [];
  const state = { writeWaiting: false };
  let releaseWrite = () => {};
  const writeGate = new Promise<void>((resolve) => (releaseWrite = resolve));
  fake.call = async (input) => {
    if (input.path.endsWith("/annotations.apply")) {
      state.writeWaiting = true;
      await writeGate;
    }
    const result = await call(input);
    if (state.writeWaiting && match(input)) await new Promise<void>((resolve) => reads.push(resolve));
    return result;
  };
  return { state, reads, releaseWrite: () => releaseWrite() };
}

/** The host losing the opencode-improved key on a session (the record as the host would now send it). */
function dropKey(fake: Fake, sessionID: string): SessionInfo {
  const record = fake.sessions.get(sessionID)!;
  const bare = { ...record, metadata: {} };
  fake.sessions.set(sessionID, bare);
  return bare;
}

describe("side chat", () => {
  test("open forks the session, names it and lists it on the scope session", async () => {
    const { core, host, fake } = await ready();
    const scope = fixtureIds.idle;
    expect(host.sideChats(scope)).toEqual({ phase: "ready", data: { rev: 0, sessionIDs: [] } });
    const id = await host.openSideChat({ sessionID: scope });
    expect(fake.forks.at(-1)).toMatchObject({ sessionID: scope, forkID: id });
    expect(host.session(id)?.title).toBe("Side chat");
    expect(fake.annotationCalls.at(-1)).toEqual({ sessionID: scope, ops: [{ op: "side-chat.open", sessionID: id }] });
    await until(() => !!host.sideChats(scope).data?.sessionIDs.includes(id), "the refreshed annotation");
    expect(host.sideChats(scope).data?.rev).toBe(1);
    // The fork carries the parent's history; its stream shows only what it says itself.
    expect(host.sideChatCreatedAt(id)).toBe(host.session(id)!.time.created);
    expect(host.sideChatCreatedAt(scope)).toBeUndefined();
    const timeline = host.openSession(id);
    await until(() => timeline.state() === "ready", "the side chat timeline");
    expect(timeline.messages().length).toBeGreaterThan(0);
    expect([...timeline.stream().items, ...timeline.stream().head].filter((item) => item.kind === "user_message")).toEqual([]);
    timeline.release();

    // Close: archive, then unlist.
    let asked = 0;
    expect(
      await host.closeSideChat(scope, id, () => {
        asked++;
        return true;
      }),
    ).toBe(true);
    expect(asked).toBe(1);
    expect(fake.annotationCalls.at(-1)).toEqual({ sessionID: scope, ops: [{ op: "side-chat.close", sessionID: id }] });
    await until(() => !host.sideChats(scope).data?.sessionIDs.length, "the closed side chat");
    await expect(host.closeSideChat(scope, scope, () => true)).rejects.toThrow("The parent session is not a Side chat");
    core.dispose();
  });

  test("on a slow host the owner's list has the Side chat when the open resolves, and an older record does not unlist it", async () => {
    const { core, host, fake } = await ready();
    const scope = fixtureIds.idle;
    // The owner's record as read before the edit: no annotation.
    const before = host.session(scope)!;
    expect(before.metadata?.["opencode-improved"]).toBeUndefined();
    fake.latencyMs = 120;
    const id = await host.openSideChat({ sessionID: scope });
    // The queued re-read (30 ms timer, then a 120 ms round trip) has not landed: the reply's annotation is what lists it.
    expect(host.sideChats(scope)).toEqual({ phase: "ready", data: { rev: 1, sessionIDs: [id] } });
    // A record read before the edit lands now (an event's copy, or a read in flight): the Side chat stays listed.
    host.upsertSession(before);
    expect(host.sideChats(scope)).toEqual({ phase: "ready", data: { rev: 1, sessionIDs: [id] } });
    // The host's own record, read again, agrees.
    const held = host.session(scope);
    await until(() => host.session(scope) !== held, "the owner's re-read");
    expect(host.sideChats(scope)).toEqual({ phase: "ready", data: { rev: 1, sessionIDs: [id] } });
    core.dispose();
  });

  test("a reply without the annotation lists the Side chat from the known edit, and the re-read confirms it", async () => {
    const { core, host, fake } = await ready();
    const scope = fixtureIds.idle;
    const call = fake.call.bind(fake);
    fake.call = async (input) => {
      const result = await call(input);
      return input.path.endsWith("/annotations.apply") ? { ...result, body: { encoding: "json", data: { output: {} } } } : result;
    };
    fake.latencyMs = 120;
    const id = await host.openSideChat({ sessionID: scope });
    // The plugin writes the next revision (its `rev++`): the entry the app adds carries it.
    expect(host.sideChats(scope)).toEqual({ phase: "ready", data: { rev: 1, sessionIDs: [id] } });
    const held = host.session(scope);
    await until(() => host.session(scope) !== held, "the owner's re-read");
    expect(host.sideChats(scope)).toEqual({ phase: "ready", data: { rev: 1, sessionIDs: [id] } });
    core.dispose();
  });

  test("an older read of the owner landing after the queued re-read cannot unlist the Side chat while it is held", async () => {
    const { core, host, fake } = await ready();
    const scope = fixtureIds.idle;
    const gate = interleave(fake, (input) => input.method === "GET" && input.path === `/api/session/${scope}`);
    const opening = host.openSideChat({ sessionID: scope });
    await until(() => gate.state.writeWaiting, "the edit's write");
    // A read of the owner goes out before the write: it answers without an annotation, and is held in flight.
    host.queueRefresh(scope);
    await until(() => gate.reads.length === 1, "the old read in flight");
    gate.releaseWrite();
    const id = await opening;
    const listed = { phase: "ready", data: { rev: 1, sessionIDs: [id] } };
    // The queued re-read goes out after the acknowledgement.
    await until(() => gate.reads.length === 2, "the re-read in flight");
    const adopted = host.session(scope);
    expect(host.sideChats(scope)).toEqual(listed);
    // The re-read lands first, with the host's own record.
    gate.reads[1]!();
    await until(() => host.session(scope) !== adopted, "the re-read");
    expect(host.sideChats(scope)).toEqual(listed);
    // The old read lands after it, with the record from before the edit: the Side chat stays listed.
    const confirmed = host.session(scope);
    gate.reads[0]!();
    await until(() => host.session(scope) !== confirmed, "the old read");
    expect(host.sideChats(scope)).toEqual(listed);
    core.dispose();
  });

  test("a catalog read begun before the edit landing after the owner's re-read cannot unlist the Side chat while it is held", async () => {
    const { core, host, fake } = await ready();
    const scope = fixtureIds.idle;
    const gate = interleave(
      fake,
      (input) => input.method === "GET" && (input.path === "/api/session" || input.path === `/api/session/${scope}`) && input.query?.archived !== "true",
    );
    const opening = host.openSideChat({ sessionID: scope });
    await until(() => gate.state.writeWaiting, "the edit's write");
    void host.sync();
    await until(() => gate.reads.length === 1, "the catalog read in flight");
    gate.releaseWrite();
    const id = await opening;
    const listed = { phase: "ready", data: { rev: 1, sessionIDs: [id] } };
    await until(() => gate.reads.length === 2, "the owner's re-read in flight");
    const adopted = host.session(scope);
    // The owner's re-read lands first; then the catalog, read before the edit, with no annotation on the owner.
    gate.reads[1]!();
    await until(() => host.session(scope) !== adopted, "the owner's re-read");
    expect(host.sideChats(scope)).toEqual(listed);
    const confirmed = host.session(scope);
    gate.reads[0]!();
    await until(() => host.session(scope) !== confirmed, "the catalog to land");
    expect(host.sideChats(scope)).toEqual(listed);
    for (const release of gate.reads) release();
    core.dispose();
  });

  test("a session.metadata.updated event with the record from before the edit cannot unlist the Side chat while it is held", async () => {
    const { core, host } = await ready();
    const scope = fixtureIds.idle;
    const id = await host.openSideChat({ sessionID: scope });
    const listed = { phase: "ready", data: { rev: 1, sessionIDs: [id] } };
    expect(host.sideChats(scope)).toEqual(listed);
    // The event's copy has no annotation (the record as it was before the edit).
    host.handleEvent({ type: "session.metadata.updated", data: { sessionID: scope, metadata: {} } } as never);
    expect(host.sideChats(scope)).toEqual(listed);
    core.dispose();
  });

  test("another client's close, a higher revision, is accepted while the Side chat is held, and an older record cannot bring it back", async () => {
    const { core, host } = await ready();
    const scope = fixtureIds.idle;
    const id = await host.openSideChat({ sessionID: scope });
    const adopted = host.session(scope)!;
    expect(host.sideChats(scope).data?.sessionIDs).toEqual([id]);
    host.handleEvent({
      type: "session.metadata.updated",
      data: { sessionID: scope, metadata: { "opencode-improved": { v: 1, sessionID: scope, rev: 2 } } },
    } as never);
    expect(host.sideChats(scope)).toEqual({ phase: "ready", data: { rev: 2, sessionIDs: [] } });
    // The adopted record, read late, is older than what the cache holds now.
    host.upsertSession(adopted);
    expect(host.sideChats(scope)).toEqual({ phase: "ready", data: { rev: 2, sessionIDs: [] } });
    core.dispose();
  });

  test("a second Side chat's edit holds the owner's record for another full period", async () => {
    const { core, host, fake } = await ready();
    const scope = fixtureIds.idle;
    const before = host.session(scope)!;
    // The owner's re-reads fail: nothing else changes the cache.
    const call = fake.call.bind(fake);
    fake.call = async (input) => {
      if (input.method === "GET" && input.path === `/api/session/${scope}`) throw new Error("Owner read failed");
      return call(input);
    };
    const now = Date.now;
    let skew = 0;
    Date.now = () => now() + skew;
    try {
      const first = await host.openSideChat({ sessionID: scope });
      skew = ANNOTATION_HOLD_MS - 10_000;
      const second = await host.openSideChat({ sessionID: scope });
      expect(host.sideChats(scope).data?.sessionIDs).toEqual([first, second]);
      // Past the first edit's period, within the second's: the record from before the edits is held off.
      skew = ANNOTATION_HOLD_MS + 10_000;
      host.upsertSession(before);
      expect(host.sideChats(scope)).toEqual({ phase: "ready", data: { rev: 2, sessionIDs: [first, second] } });
      // Past the second's too: it replaces the cache.
      skew = 2 * ANNOTATION_HOLD_MS;
      host.upsertSession(before);
      expect(host.sideChats(scope)).toEqual({ phase: "ready", data: { rev: 0, sessionIDs: [] } });
    } finally {
      Date.now = now;
    }
    core.dispose();
  });

  test("once the hold has run out a record without the key is adopted, and the next Side chat stays listed", async () => {
    const { core, host, fake } = await ready();
    const scope = fixtureIds.idle;
    // The owner's re-reads fail, so only the clock ends the hold.
    const call = fake.call.bind(fake);
    let failing = true;
    fake.call = async (input) => {
      if (failing && input.method === "GET" && input.path === `/api/session/${scope}`) throw new Error("Owner read failed");
      return call(input);
    };
    const first = await host.openSideChat({ sessionID: scope });
    expect(host.sideChats(scope).data?.sessionIDs).toEqual([first]);
    // The host loses the key (the plugin starts again from revision 0); its record reaches the app past the hold.
    const bare = dropKey(fake, scope);
    const now = Date.now;
    Date.now = () => now() + ANNOTATION_HOLD_MS + 1000;
    try {
      host.upsertSession(bare);
    } finally {
      Date.now = now;
    }
    expect(host.sideChats(scope)).toEqual({ phase: "ready", data: { rev: 0, sessionIDs: [] } });
    // The next edit answers revision 1, below what the cache held before: it is adopted, and the re-read agrees.
    failing = false;
    const id = await host.openSideChat({ sessionID: scope });
    const listed = { phase: "ready", data: { rev: 1, sessionIDs: [id] } };
    expect(host.sideChats(scope)).toEqual(listed);
    const adopted = host.session(scope);
    await until(() => host.session(scope) !== adopted, "the owner's re-read");
    expect(host.sideChats(scope)).toEqual(listed);
    core.dispose();
  });

  test("an older plugin's reply lists the Side chat at the revision the plugin writes, so a record from before the edit cannot unlist it", async () => {
    const { core, host, fake } = await ready();
    const scope = fixtureIds.idle;
    // The owner holds revision 3 with another Side chat listed.
    const record = fake.sessions.get(scope)!;
    const withAnnotation = { ...record, metadata: { "opencode-improved": { v: 1, sessionID: scope, rev: 3, sideChats: ["ses_other"] } } };
    fake.sessions.set(scope, withAnnotation);
    host.upsertSession(withAnnotation);
    const call = fake.call.bind(fake);
    fake.call = async (input) => {
      const result = await call(input);
      return input.path.endsWith("/annotations.apply") ? { ...result, body: { encoding: "json", data: { output: {} } } } : result;
    };
    const id = await host.openSideChat({ sessionID: scope });
    const listed = { phase: "ready", data: { rev: 4, sessionIDs: ["ses_other", id] } };
    expect(host.sideChats(scope)).toEqual(listed);
    // The record from before the edit, at revision 3, is older than the entry the app wrote: it cannot unlist it.
    host.upsertSession(withAnnotation);
    expect(host.sideChats(scope)).toEqual(listed);
    // The host's own record, read again, is at revision 4 and agrees.
    const held = host.session(scope);
    await until(() => host.session(scope) !== held, "the owner's re-read");
    expect(host.sideChats(scope)).toEqual(listed);
    core.dispose();
  });

  test("a retry after a failed step resumes the same fork and keeps another client's title", async () => {
    const { core, host, fake } = await ready();
    const scope = fixtureIds.idle;
    // The rename fails once: the fork is acknowledged, its title isn't.
    let renames = 0;
    const call = fake.call.bind(fake);
    fake.call = async (input) => {
      if (input.method === "PATCH" && input.path.startsWith("/api/session/") && renames++ === 0) throw new Error("Rename failed");
      return call(input);
    };
    await expect(host.openSideChat({ sessionID: scope })).rejects.toThrow("Rename failed");
    const forks = fake.forks.length;
    const id = await host.openSideChat({ sessionID: scope });
    expect(fake.forks.length).toBe(forks);
    expect(renames).toBe(2);
    expect(host.session(id)?.title).toBe("Side chat");

    // The annotation edit fails once; a retry reads the fork again and keeps a rename made meanwhile.
    let annotated = 0;
    fake.addRpcHandler((method) => {
      if (method === "annotations.apply" && annotated++ === 0) throw new Error("Annotation failed");
      return undefined;
    });
    await expect(host.openSideChat({ sessionID: scope, key: "panel-b" })).rejects.toThrow("Annotation failed");
    const second = fake.forks.at(-1)!.forkID;
    await host.rename(second, "Mine");
    const before = renames;
    expect(await host.openSideChat({ sessionID: scope, key: "panel-b" })).toBe(second);
    expect(renames).toBe(before);

    // A fork archived meanwhile is forked anew.
    let failing = true;
    fake.addRpcHandler((method) => {
      if (method === "annotations.apply" && failing) {
        failing = false;
        throw new Error("Annotation failed");
      }
      return undefined;
    });
    await expect(host.openSideChat({ sessionID: scope, key: "panel-c" })).rejects.toThrow("Annotation failed");
    const third = fake.forks.at(-1)!.forkID;
    const info = fake.sessions.get(third)!;
    fake.sessions.delete(third);
    fake.archived.set(third, { ...info, time: { ...info.time, archived: Date.now() } });
    const fresh = await host.openSideChat({ sessionID: scope, key: "panel-c" });
    expect(fresh).not.toBe(third);
    core.dispose();
  });

  test("an owned annotation that is invalid reads as an error; a copied one as none", () => {
    const base = { id: "ses_a", time: { created: 1, updated: 1 } } as SessionInfo;
    const invalid = { ...base, metadata: { "opencode-improved": { v: 1, sessionID: "ses_a", rev: -1 } } };
    expect(readSideChats(invalid, "ses_a").phase).toBe("error");
    const copied = { ...base, metadata: { "opencode-improved": { v: 1, sessionID: "ses_b", rev: 2, sideChats: ["ses_c"] } } };
    expect(readSideChats(copied, "ses_a")).toEqual({ phase: "ready", data: { rev: 0, sessionIDs: [] } });
    expect(readSideChats(undefined, "ses_a")).toEqual({ phase: "loading", data: undefined });
    const ready = readSideChats({ ...base, metadata: { "opencode-improved": { v: 1, sessionID: "ses_a", rev: 3, sideChats: ["ses_c"] } } }, "ses_a");
    expect(ready).toEqual({ phase: "ready", data: { rev: 3, sessionIDs: ["ses_c"] } });
    expect(readSideChats({ ...base, metadata: { "opencode-improved": { v: 1, sessionID: "ses_a", rev: 3, sideChats: ["ses_c"] } } }, "ses_a", ready)).toBe(ready);
  });
});