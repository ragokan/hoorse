// The Work model over the fixture host: record, needs, links, work.state polling only while
// shown (once on first show), keeping the last answer on failure, refetch after a link change,
// optimistic needs.resolve with restore and toast on failure, and the call seam the rest of the
// Work card relies on (work.state, annotations.apply needs.resolve).
// A model is shared per host and session while the component that first asks for it comes and goes:
// the owner tests below mount and unmount around it as the session screen does.
//   nsh test src/features/work/store.test.ts
import { test } from "nsh/test";
import { expect } from "nsh/test";
import { effect, mount, signal } from "nsh";
import { buildFixture, createFixtureCore, FakeLink, FakeTransport, fixtureIds, fixtureTransport, seedWorkFixture, WORK_IDS, workAutomations } from "../../core/fixtures";
import { createKeptStore } from "../../core/cache/kept-store";
import { memoryTailStorage } from "../../core/cache/tail-storage";
import type { HostEntry } from "../../core/hosts/registry";
import { HostStore } from "../../core/stores/host-store";
import { until } from "../../core/ext/test-support";
import { hostAutomations } from "../../core/ext";
import { extFixture, withExtFixtures } from "../../core/ext/fixtures";
import { toast } from "../../ui";
import { workModel } from "./store";

async function ready(options: Parameters<typeof seedWorkFixture>[2] = {}) {
  const core = createFixtureCore({ offlineHost: false });
  const host = core.host("local")!;
  await until(() => host.phase() === "ready", "the fixture host");
  const fake = fixtureTransport(core);
  seedWorkFixture(fake, Date.now(), options);
  // Let the host's sync pick the seeded sessions up.
  await host.sync();
  await until(() => host.session(WORK_IDS.card) !== undefined, "the seeded card session");
  return { core, host, fake };
}

const stateCalls = (fake: ReturnType<typeof fixtureTransport>, sessionID: string) =>
  fake.calls.filter((call) => call.path.endsWith("/work.state") && (call.body as { input?: { sessionID?: string } })?.input?.sessionID === sessionID).length;

test("record, links, needs, count and hasContent come from session metadata; links nest under their parent", async () => {
  const { core, host, fake } = await ready();
  const model = workModel(host, WORK_IDS.card);
  expect(model.record()?.rev).toBe(3);
  expect(model.links().map((link) => link.ref)).toEqual([
    "rendair/rendair#675",
    "rendair/rendair#677",
    "rendair/rendair#679",
    "rendair/rendair#680",
  ]);
  expect(model.links()[1]!.parent).toBe("rendair/rendair#675");
  // Own needs_user (two), own permission: the subagent's stored needs_user item is not listed.
  await until(() => model.needs().length >= 3, "the needs");
  // Oldest first: the pending permission anchors on the session's busy time (older than both needs).
  expect(model.needs().map((need) => [need.kind, need.title])).toEqual([
    ["permission", "bun run test:e2e"],
    ["needs_user", "Pick the admin route slug"],
    ["needs_user", "Run gh pr review 679"],
  ]);
  // Only the pending permission counts: a needs_user item is read in Attention, with no badge.
  expect(model.count()).toBe(1);
  // hasContent is true from the links before any state answer.
  expect(model.hasContent()).toBe(true);
  expect(stateCalls(fake, WORK_IDS.card)).toBe(0);
  core.dispose();
});

test("a needs_user item adds no count and still shows; a pending question or permission adds one each", async () => {
  const { core, host, fake } = await ready({ permission: false });
  const model = workModel(host, WORK_IDS.card);
  await until(() => model.needs().length === 2, "the two needs_user items");
  expect(model.needs().every((need) => need.kind === "needs_user")).toBe(true);
  expect(model.count()).toBe(0);
  expect(model.hasContent()).toBe(true);
  fake.askQuestion(WORK_IDS.card);
  await until(() => model.needs().some((need) => need.kind === "question"), "the question");
  expect(model.count()).toBe(1);
  fake.emit("permission.asked", { id: "per_count", sessionID: WORK_IDS.card, action: "shell", resources: ["bun run test"] });
  await until(() => model.needs().some((need) => need.kind === "permission"), "the permission");
  expect(model.needs()).toHaveLength(4);
  expect(model.count()).toBe(2);
  // Dismissing a needs_user item changes no count either.
  await model.resolve(model.needs().find((need) => need.kind === "needs_user")!);
  expect(model.count()).toBe(2);
  core.dispose();
});

test("a subagent has no Work model: no record, links, needs or content, and no work.state read", async () => {
  const { core, host, fake } = await ready();
  await until(() => host.session(WORK_IDS.child) !== undefined, "the seeded subagent");
  expect(host.session(WORK_IDS.child)?.parentID).toBe(WORK_IDS.card);
  // Its stored needs_user item is still in its record (the model leaves it alone).
  expect(((host.session(WORK_IDS.child)?.metadata?.["opencode-improved.work"]) as { needs?: unknown[] } | undefined)?.needs?.length).toBe(1);
  const model = workModel(host, WORK_IDS.child, { pollMs: 20 });
  expect(model.record()).toBeNull();
  expect(model.links()).toEqual([]);
  expect(model.needs()).toEqual([]);
  expect(model.count()).toBe(0);
  expect(model.hasContent()).toBe(false);
  // Observing and showing it read nothing from the host.
  const observed = mount(() => {
    effect(() => model.observe());
    return null;
  });
  const release = model.show();
  await new Promise((resolve) => setTimeout(resolve, 80));
  expect(stateCalls(fake, WORK_IDS.child)).toBe(0);
  expect(model.hasContent()).toBe(false);
  release();
  observed();
  // Its parent's card does not list the item either, and a failing run of the subagent is no need of the parent.
  const parent = workModel(host, WORK_IDS.card);
  await until(() => parent.needs().length >= 1, "the parent's needs");
  expect(parent.needs().some((need) => need.sessionID === WORK_IDS.child)).toBe(false);
  expect(parent.needs().some((need) => need.title === "Approve the staging deploy")).toBe(false);
  core.dispose();
});

test("a root's needs add its subagents' pending permissions and human questions, under the subagent's title", async () => {
  const { core, host, fake } = await ready({ subagent: true });
  const model = workModel(host, WORK_IDS.card);
  await until(() => model.needs().some((need) => need.sessionID === WORK_IDS.child), "the subagent's needs");
  const listed = model.needs().filter((need) => need.sessionID === WORK_IDS.child);
  expect(listed.map((need) => [need.kind, need.title, need.source]).toSorted()).toEqual([
    ["permission", "src/auth/session.ts", "Review PR 2 of 3"],
    ["question", "Deploy to staging or production?", "Review PR 2 of 3"],
  ]);
  expect(listed.every((need) => need.jump.kind === "session")).toBe(true);
  // The count and the content follow; the question routed to the parent agent and the stored needs_user item stay out.
  // The card's own needs_user items do not count: its permission and the subagent's two inputs do.
  expect(model.count()).toBe(3);
  expect(model.needs().some((need) => need.title.includes("Which cache") || need.title === "Approve the staging deploy")).toBe(false);
  // The subagent's own model stays empty whatever is pending in it.
  const child = workModel(host, WORK_IDS.child);
  expect(child.needs()).toEqual([]);
  expect(child.hasContent()).toBe(false);
  expect(stateCalls(fake, WORK_IDS.child)).toBe(0);
  // Answering it in the subagent takes the row away.
  fake.emit("permission.replied", { sessionID: WORK_IDS.child, requestID: "per_fx_work_child", reply: "once" });
  await until(() => !model.needs().some((need) => need.kind === "permission" && need.sessionID === WORK_IDS.child), "the answered permission to leave the card");
  core.dispose();
});

test("work.state polls only while a placement shows the card: once on first show, then every 30 s", async () => {
  const { core, host, fake } = await ready();
  const model = workModel(host, WORK_IDS.card, { pollMs: 20 });
  // Not shown: no poll. Observing reads once (so a repository-only session learns it has content).
  const observed = mount(() => {
    effect(() => model.observe());
    return null;
  });
  await until(() => stateCalls(fake, WORK_IDS.card) >= 1, "the first state read");
  await new Promise((resolve) => setTimeout(resolve, 80));
  // No placement shows it: the observed model does not poll past its single read.
  expect(stateCalls(fake, WORK_IDS.card)).toBe(1);
  expect(model.state()?.repo?.kind).toBe("checkouts");
  expect(model.ghNote()).toBe("gh isn't signed in on this host");
  // First show reads at once and starts polling.
  const release = model.show();
  await until(() => stateCalls(fake, WORK_IDS.card) >= 2, "the show read");
  await until(() => stateCalls(fake, WORK_IDS.card) >= 4, "the 20 ms polls");
  expect(model.visible()).toBe(true);
  // Second placement showing does not cause a second poll loop; releasing both stops polling.
  const release2 = model.show();
  release();
  await new Promise((resolve) => setTimeout(resolve, 55));
  expect(model.visible()).toBe(true);
  release2();
  expect(model.visible()).toBe(false);
  const after = stateCalls(fake, WORK_IDS.card);
  await new Promise((resolve) => setTimeout(resolve, 80));
  expect(stateCalls(fake, WORK_IDS.card)).toBe(after);
  observed();
  core.dispose();
});

test("a failed work.state read keeps the last answer; a record link change refetches", async () => {
  const { core, host, fake } = await ready();
  const model = workModel(host, WORK_IDS.card, { pollMs: 100_000 });
  const observed = mount(() => {
    effect(() => model.observe());
    return null;
  });
  await until(() => model.state() !== null, "the state answer");
  const before = stateCalls(fake, WORK_IDS.card);
  // Next read fails: the last answer stays.
  fake.failures.set("POST /api/rpc/opencode-improved/work.state", new Error("offline"));
  await model.refresh();
  expect(model.state()?.repo?.kind).toBe("checkouts");
  fake.failures.delete("POST /api/rpc/opencode-improved/work.state");
  // A link added to the record (metadata updated): observe refetches work.state.
  const session = host.session(WORK_IDS.card)!;
  const work = session.metadata!["opencode-improved.work"] as { links: unknown[]; rev: number };
  const next = { ...work, rev: work.rev + 1, links: [...work.links, { ref: "rendair/rendair#700", kind: "pr", parent: "rendair/rendair#675", title: "Better Auth reads: cleanup", added: Date.now() }] };
  fake.emit("session.metadata.updated", { sessionID: WORK_IDS.card, metadata: { ...session.metadata, "opencode-improved.work": next } });
  await until(() => stateCalls(fake, WORK_IDS.card) > before, "the refetch on a link change");
  expect(model.links().some((link) => link.ref === "rendair/rendair#700")).toBe(true);
  observed();
  core.dispose();
});

test("resolve removes a need at once, sends needs.resolve, and restores it with a toast on failure", async () => {
  const { core, host, fake } = await ready();
  const model = workModel(host, WORK_IDS.card);
  await until(() => model.needs().length === 3, "the needs");
  const slug = model.needs().find((need) => need.needID === "need_fx_slug")!;
  const resolving = model.resolve(slug);
  // Optimistic: the row is gone before the call settles.
  expect(model.needs().some((need) => need.needID === "need_fx_slug")).toBe(false);
  await resolving;
  // The call went to annotations.apply as needs.resolve on the need's own session.
  expect(fake.annotationCalls.at(-1)).toEqual({ sessionID: WORK_IDS.card, ops: [{ op: "needs.resolve", id: "need_fx_slug" }] });
  // The metadata event/read confirms it: it stays gone after the optimistic set clears.
  await until(() => (host.session(WORK_IDS.card)?.metadata?.["opencode-improved.work"] as { needs?: unknown[] } | undefined)?.needs?.length === 1, "the resolved record");
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(model.needs().some((need) => need.needID === "need_fx_slug")).toBe(false);
  // The card's other need resolves through the card's session the same way.
  const second = model.needs().find((need) => need.needID === "need_fx_review")!;
  await model.resolve(second);
  expect(fake.annotationCalls.at(-1)).toEqual({ sessionID: WORK_IDS.card, ops: [{ op: "needs.resolve", id: "need_fx_review" }] });
  // A failing resolve restores the row and shows a toast.
  const restored = await ready();
  const failedModel = workModel(restored.host, WORK_IDS.card);
  await until(() => failedModel.needs().length === 3, "the needs again");
  restored.fake.addRpcHandler((method) => {
    if (method === "annotations.apply") throw new Error("Session changed");
    return undefined;
  });
  const need = failedModel.needs().find((candidate) => candidate.needID === "need_fx_slug")!;
  await failedModel.resolve(need);
  expect(failedModel.needs().some((candidate) => candidate.needID === "need_fx_slug")).toBe(true);
  expect(toast.current()?.message).toBe("Session changed");
  toast.dismiss();
  restored.core.dispose();
  core.dispose();
});

const promptsTo = (fake: ReturnType<typeof fixtureTransport>, sessionID: string) =>
  fake.calls.flatMap((call, index) =>
    call.path === `/api/session/${sessionID}/prompt` ? [{ index, text: (call.body as { text?: string } | undefined)?.text }] : [],
  );

test("answer sends the user's prompt with the item's reference, then resolves the item as an answer", async () => {
  const { core, host, fake } = await ready();
  const model = workModel(host, WORK_IDS.card);
  await until(() => model.needs().length === 3, "the needs");
  const slug = model.needs().find((need) => need.needID === "need_fx_slug")!;
  expect(model.status("need_fx_slug")).toEqual({ kind: "open", respond: true });
  const before = fake.calls.length;
  await model.answer(slug, "  Done ");
  // One prompt, a real user message of the card's session that names the item and carries the answer.
  expect(promptsTo(fake, WORK_IDS.card).map((prompt) => prompt.text)).toEqual(['Re: "Pick the admin route slug" — Done']);
  // The prompt went first; then the item resolved, marked as answered so the agent is not also sent a resolved note.
  const sent = promptsTo(fake, WORK_IDS.card)[0]!.index;
  const resolveAt = fake.calls.findIndex((call, index) => index > sent && call.path.endsWith("/annotations.apply"));
  expect(sent).toBeGreaterThanOrEqual(before);
  expect(resolveAt).toBeGreaterThan(sent);
  expect(fake.annotationCalls.at(-1)).toEqual({ sessionID: WORK_IDS.card, ops: [{ op: "needs.resolve", id: "need_fx_slug", answered: true }] });
  expect(model.needs().some((need) => need.needID === "need_fx_slug")).toBe(false);
  await until(() => model.status("need_fx_slug")?.kind === "resolved", "the resolved record");
  expect(model.status("need_fx_slug")).toEqual({ kind: "resolved", outcome: { kind: "answered", text: "Done" } });
  core.dispose();
});

test("a failed prompt leaves the item open and throws for the form to show; nothing is resolved", async () => {
  const { core, host, fake } = await ready();
  const model = workModel(host, WORK_IDS.card);
  await until(() => model.needs().length === 3, "the needs");
  const slug = model.needs().find((need) => need.needID === "need_fx_slug")!;
  const calls = fake.annotationCalls.length;
  const original = host.api.prompt;
  host.api.prompt = async () => {
    throw new Error("The session is busy");
  };
  await expect(model.answer(slug, "Done")).rejects.toThrow("The session is busy");
  host.api.prompt = original;
  expect(fake.annotationCalls).toHaveLength(calls);
  expect(model.needs().some((need) => need.needID === "need_fx_slug")).toBe(true);
  expect(model.status("need_fx_slug")).toEqual({ kind: "open", respond: true });
  core.dispose();
});

/** Two devices of one user on one host: each has its own storage, so what one remembers the other doesn't. */
function twoDevices() {
  const fake = new FakeTransport(buildFixture(Date.now()), { streamDelayMs: 1 });
  seedWorkFixture(fake);
  const entry: HostEntry = { id: "local", kind: "local", label: "studio", url: "ws://127.0.0.1:3737/ws" };
  const device = () => new HostStore("local", () => entry, new FakeLink(fake, { status: "online", localServerId: fake.serverId }), { kept: createKeptStore(memoryTailStorage(), "local") });
  return { fake, phone: device(), mac: device() };
}

test("a resolve by the user reads \"resolved by you\" on every device, from the record; the answer's text stays on the device that sent it", async () => {
  const { fake, phone, mac } = twoDevices();
  try {
    await until(() => phone.session(WORK_IDS.card) !== undefined && mac.session(WORK_IDS.card) !== undefined, "the seeded card session on both devices");
    const onPhone = workModel(phone, WORK_IDS.card);
    const onMac = workModel(mac, WORK_IDS.card);
    await until(() => onPhone.needs().length === 3 && onMac.needs().length === 3, "the needs on both devices");
    expect(onMac.status("need_fx_review")).toEqual({ kind: "open", respond: true });
    await onPhone.resolve(onPhone.needs().find((need) => need.needID === "need_fx_review")!);
    await onPhone.answer(onPhone.needs().find((need) => need.needID === "need_fx_slug")!, "Done");
    await until(() => onMac.status("need_fx_review")?.kind === "resolved" && onMac.status("need_fx_slug")?.kind === "resolved", "the record on the Mac");
    // The Mac pressed nothing: the record says the user resolved both. The answer's words were kept on the phone only.
    expect(onMac.status("need_fx_review")).toEqual({ kind: "resolved", outcome: { kind: "resolved" } });
    expect(onMac.status("need_fx_slug")).toEqual({ kind: "resolved", outcome: { kind: "resolved" } });
    expect(onPhone.status("need_fx_review")).toEqual({ kind: "resolved", outcome: { kind: "resolved" } });
    expect(onPhone.status("need_fx_slug")).toEqual({ kind: "resolved", outcome: { kind: "answered", text: "Done" } });
    // A device that opens later reads the same from the session's record, with nothing kept.
    const later = workModel(new HostStore("local", () => ({ id: "local", kind: "local", label: "studio", url: "ws://127.0.0.1:3737/ws" }), new FakeLink(fake, { status: "online", localServerId: fake.serverId }), { kept: createKeptStore(memoryTailStorage(), "local") }), WORK_IDS.card);
    await until(() => later.record() !== null, "the record on a new device");
    expect(later.status("need_fx_review")).toEqual({ kind: "resolved", outcome: { kind: "resolved" } });
  } finally {
    phone.dispose();
    mac.dispose();
  }
});

test("an item the agent resolved, one an older plugin resolved and one nobody did read just \"resolved\"", async () => {
  const { fake, phone, mac } = twoDevices();
  try {
    await until(() => mac.session(WORK_IDS.card) !== undefined, "the seeded card session");
    const onMac = workModel(mac, WORK_IDS.card);
    await until(() => onMac.needs().length === 3, "the needs");
    const session = mac.session(WORK_IDS.card)!;
    const work = session.metadata!["opencode-improved.work"] as { needs: { id: string }[]; rev: number };
    // needs_user_done resolved one (by: agent); an older plugin resolved the other and wrote no list at all.
    const next = { ...work, rev: work.rev + 1, needs: [], resolved: [{ id: "need_fx_slug", by: "agent" }] };
    fake.emit("session.metadata.updated", { sessionID: WORK_IDS.card, metadata: { ...session.metadata, "opencode-improved.work": next } });
    await until(() => onMac.status("need_fx_slug")?.kind === "resolved", "the record");
    expect(onMac.status("need_fx_slug")).toEqual({ kind: "resolved" });
    expect(onMac.status("need_fx_review")).toEqual({ kind: "resolved" });
    expect(onMac.status("need_unknown")).toEqual({ kind: "resolved" });
  } finally {
    phone.dispose();
    mac.dispose();
  }
});

test("a viewer can neither resolve nor answer: no buttons, and nothing is sent", async () => {
  const core = createFixtureCore({ offlineHost: false });
  const daemon = withExtFixtures(core).get("local")!.daemon;
  const host = core.host("local")!;
  await until(() => host.phase() === "ready", "the fixture host");
  const fake = fixtureTransport(core);
  seedWorkFixture(fake, Date.now());
  await host.sync();
  await until(() => host.session(WORK_IDS.card) !== undefined, "the seeded card session");
  const model = workModel(host, WORK_IDS.card);
  await until(() => model.needs().length === 3, "the needs");
  expect(model.canRespond()).toBe(true);
  daemon.grants.set(["session.read"]);
  expect(model.canRespond()).toBe(false);
  expect(model.status("need_fx_slug")).toEqual({ kind: "open", respond: false });
  const slug = model.needs().find((need) => need.needID === "need_fx_slug")!;
  await model.resolve(slug);
  await model.answer(slug, "Done");
  expect(fake.annotationCalls).toHaveLength(0);
  expect(promptsTo(fake, WORK_IDS.card)).toEqual([]);
  expect(model.needs().some((need) => need.needID === "need_fx_slug")).toBe(true);
  core.dispose();
});

test("a failed run of the session shows an error need (one line) until the next prompt starts", async () => {
  const { core, host, fake } = await ready();
  const model = workModel(host, fixtureIds.failed);
  const observed = mount(() => {
    effect(() => model.observe());
    return null;
  });
  await until(() => model.needs().some((need) => need.kind === "error"), "the error need");
  const error = model.needs().find((need) => need.kind === "error")!;
  expect(error.title).toBe("The model stopped unexpectedly.");
  expect(error.sessionID).toBe(fixtureIds.failed);
  // The next run starts: the error row goes.
  fake.emit("session.execution.started", { sessionID: fixtureIds.failed });
  await until(() => !model.needs().some((need) => need.kind === "error"), "the error to clear on a new run");
  observed();
  core.dispose();
});

test("a loaded chat's streamed text does not derive the needs again; its failed end does", async () => {
  const { core, host, fake } = await ready();
  const id = fixtureIds.idle;
  const opened = host.openSession(id);
  await until(() => opened.state() === "ready", "the chat");
  const model = workModel(host, id);
  let runs = 0;
  const observed = mount(() => {
    effect(() => {
      model.needs();
      runs += 1;
    });
    return null;
  });
  const at = { sessionID: id, assistantMessageID: "msg_needs_cost" };
  fake.emit("session.execution.started", { sessionID: id });
  fake.emit("session.step.started", { ...at, agent: "build", model: { providerID: "claude-agent", id: "claude-opus-5-5" }, started: Date.now() });
  fake.emit("session.text.started", at);
  fake.emit("session.text.delta", { ...at, delta: "First" });
  await until(() => JSON.stringify(opened.messages().at(-1)).includes("First"), "the first words");
  expect(opened.lastEnd()).toBe(null);
  const before = runs;
  for (let i = 0; i < 20; i++) fake.emit("session.text.delta", { ...at, delta: ` word${i}` });
  await until(() => JSON.stringify(opened.messages().at(-1)).includes("word19"), "the last words");
  expect(runs).toBe(before);
  fake.emit("session.execution.failed", { sessionID: id, error: { type: "provider.unknown", message: "The model stopped." } });
  await until(() => model.needs().some((need) => need.kind === "error" && need.title === "The model stopped."), "the error need");
  expect(opened.lastEnd()?.outcome).toBe("failed");
  observed();
  opened.release();
  core.dispose();
});

test("a missing host has no content; work.state unknown session answers not found", async () => {
  const { core, host, fake } = await ready();
  const fakeModel = workModel(host, "ses_does_not_exist");
  expect(fakeModel.hasContent()).toBe(false);
  expect(fakeModel.count()).toBe(0);
  await expect((host.api as { workState: (id: string) => Promise<unknown> }).workState("ses_does_not_exist")).rejects.toMatchObject({ status: 404 });
  core.dispose();
});

const WORK_STATE_ROUTE = "POST /api/rpc/opencode-improved/work.state";

/** The idle fixture session answers a work tree on `work.state` (a repository and nothing else to show). */
function repositoryOnly(fake: ReturnType<typeof fixtureTransport>) {
  fake.workStates.set(fixtureIds.idle, fake.workStates.get(WORK_IDS.tree)!);
  return fixtureIds.idle;
}

test("a model first made inside the effect that observes it keeps answering after that effect runs again", async () => {
  const { core, host, fake } = await ready();
  const id = fixtureIds.idle;
  const again = signal(0);
  let model: ReturnType<typeof workModel> | undefined;
  const stop = mount(() => {
    // useWorkSummary's shape: the model is first asked for inside the observing effect.
    effect(() => {
      again();
      model = workModel(host, id);
      model.observe();
    });
    return null;
  });
  await until(() => model !== undefined, "the model");
  expect(model!.hasContent()).toBe(false);
  again.set(1); // the effect runs again: a link, the connection or a run changed
  await new Promise((resolve) => setTimeout(resolve, 20));
  repositoryOnly(fake);
  await model!.refresh();
  expect(model!.state()?.repo?.kind).toBe("tree");
  expect(model!.hasContent()).toBe(true);
  stop();
  core.dispose();
});

test("a model made under a view that is gone answers the next view of the same session (a chat left and opened again)", async () => {
  const { core, host, fake } = await ready();
  const id = fixtureIds.idle;
  const first = mount(() => {
    effect(() => workModel(host, id, { pollMs: 5, retryMs: 5 }).observe());
    return null;
  });
  await until(() => stateCalls(fake, id) >= 1, "the first read");
  first(); // the chat is left: its view is disposed with what it made
  await new Promise((resolve) => setTimeout(resolve, 20));
  repositoryOnly(fake); // while away, the session gained a repository
  let seen: boolean | undefined;
  const second = mount(() => {
    const model = workModel(host, id);
    effect(() => model.observe());
    effect(() => {
      seen = model.hasContent();
    });
    return null;
  });
  await until(() => seen === true, "the card content in the reopened chat");
  expect(workModel(host, id).stale()).toBe(false);
  second();
  core.dispose();
});

test("a first read that fails is read again on its own until it lands, and the card never needs a remount", async () => {
  const { core, host, fake } = await ready();
  const id = repositoryOnly(fake);
  // The plugin answers rpc.unavailable while OpenCode restarts.
  fake.failures.set(WORK_STATE_ROUTE, new Error("rpc.unavailable"));
  const model = workModel(host, id, { pollMs: 1_000, retryMs: 10 });
  const stop = mount(() => {
    effect(() => model.observe());
    return null;
  });
  await until(() => stateCalls(fake, id) >= 2, "a second try after the failure");
  expect(model.hasContent()).toBe(false);
  expect(model.stale()).toBe(false); // nothing older to call out of date
  fake.failures.delete(WORK_STATE_ROUTE);
  await until(() => model.hasContent(), "the repository once the plugin is back");
  expect(model.state()?.repo?.kind).toBe("tree");
  expect(model.stale()).toBe(false);
  stop();
  core.dispose();
});

test("a failed read keeps the last good answer, marks it stale and clears the mark on the next answer", async () => {
  const { core, host, fake } = await ready();
  const model = workModel(host, WORK_IDS.card, { pollMs: 100_000, retryMs: 100_000 });
  await model.refresh();
  expect(model.state()?.repo?.kind).toBe("checkouts");
  expect(model.stale()).toBe(false);
  fake.failures.set(WORK_STATE_ROUTE, new Error("rpc.unavailable"));
  await model.refresh();
  expect(model.state()?.repo?.kind).toBe("checkouts");
  expect(model.hasContent()).toBe(true);
  expect(model.stale()).toBe(true);
  fake.failures.delete(WORK_STATE_ROUTE);
  await model.refresh();
  expect(model.stale()).toBe(false);
  core.dispose();
});

test("observing again reads when the last answer is older than a poll interval, not before", async () => {
  const { core, host, fake } = await ready();
  const id = repositoryOnly(fake);
  const model = workModel(host, id, { pollMs: 150, retryMs: 100_000 });
  const again = signal(0);
  const stop = mount(() => {
    effect(() => {
      again();
      model.observe();
    });
    return null;
  });
  await until(() => model.state() !== null, "the first answer");
  expect(stateCalls(fake, id)).toBe(1);
  again.set(1); // the effect runs again at once: the answer is fresh
  await new Promise((resolve) => setTimeout(resolve, 30));
  expect(stateCalls(fake, id)).toBe(1);
  await new Promise((resolve) => setTimeout(resolve, 160));
  again.set(2); // a chat opened again later reads once more
  await until(() => stateCalls(fake, id) === 2, "the read of the answer that went old");
  stop();
  core.dispose();
});

test("a reply that lands after the chat changed belongs to its own session only", async () => {
  const { core, host, fake } = await ready();
  const other = repositoryOnly(fake);
  fake.latencyMs = 40;
  const a = workModel(host, WORK_IDS.card, { pollMs: 100_000 });
  const b = workModel(host, other, { pollMs: 100_000 });
  const slow = a.refresh(); // chat A's read is on its way
  await new Promise((resolve) => setTimeout(resolve, 5));
  const quick = b.refresh(); // the user is in chat B now
  await Promise.all([slow, quick]);
  expect(a.state()?.repo?.kind).toBe("checkouts");
  expect(b.state()?.repo?.kind).toBe("tree");
  core.dispose();
});

test("the last work.state is kept on the device: a cold, offline host shows it with its links dimmed as old", async () => {
  const storage = memoryTailStorage();
  const fake = new FakeTransport(buildFixture(Date.now()), { streamDelayMs: 1 });
  seedWorkFixture(fake);
  const entry: HostEntry = { id: "local", kind: "local", label: "studio", url: "ws://127.0.0.1:3737/ws" };
  const host = (status: "online" | "offline") =>
    new HostStore("local", () => entry, new FakeLink(fake, { status, localServerId: fake.serverId }), { kept: createKeptStore(storage, "local") });
  const online = host("online");
  await until(() => online.session(WORK_IDS.card) !== undefined, "the seeded card session");
  const live = workModel(online, WORK_IDS.card);
  await live.refresh();
  expect(Object.values(live.state()!.links).every((link) => link.stale === false)).toBe(true);
  await until(() => storage.values.has(`opencode-kept:local:work:${WORK_IDS.card}`), "the kept answer");
  // A session whose answer has nothing in it keeps nothing.
  const plain = workModel(online, fixtureIds.idle);
  await plain.refresh();
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(storage.values.has(`opencode-kept:local:work:${fixtureIds.idle}`)).toBe(false);
  online.dispose();

  const cold = host("offline");
  try {
    const model = workModel(cold, WORK_IDS.card);
    await until(() => model.state() !== null, "the kept answer on a cold host");
    const links = Object.values(model.state()!.links);
    expect(links.length).toBeGreaterThan(0);
    expect(links.every((link) => link.stale === true)).toBe(true);
    expect(model.state()!.repo).toEqual(live.state()!.repo);
    expect(model.hasContent()).toBe(true);
  } finally {
    cold.dispose();
  }
});

// What is scheduled for a session (the Automations section): OpenCode's one host-wide list, filtered by the model.
const autoCalls = (fake: ReturnType<typeof fixtureTransport>) =>
  fake.calls.filter((call) => call.method === "GET" && call.path === "/api/experimental/automation").length;

async function readyScheduled(set: "all" | "timer", options: Parameters<typeof seedWorkFixture>[2] = {}) {
  const base = await ready(options);
  withExtFixtures(base.core);
  extFixture(base.core).automations = workAutomations(Date.now(), set);
  return base;
}

test("the model lists what is scheduled for the session: its own, what prompts it and its subagents', soonest first", async () => {
  const { core, host, fake } = await readyScheduled("all");
  const model = workModel(host, WORK_IDS.card);
  // Nothing is read until something holds the host's list (the session screen's Work summary does).
  expect(model.automations()).toEqual([]);
  expect(autoCalls(fake)).toBe(0);
  const release = hostAutomations(host).list().retain();
  await until(() => model.automations().length > 0, "the scheduled things");
  expect(model.automations().map((item) => [item.automation.id, item.origin, item.wakes])).toEqual([
    ["aut_fx_work_ci", "own", true],
    ["aut_fx_work_child", "subagent", false],
    ["aut_fx_work_deploy", "own", true],
    ["aut_fx_work_other", "elsewhere", true],
    ["aut_fx_work_deps", "own", false],
    ["aut_fx_work_expired", "own", true],
  ]);
  // A finished one-off timer, another session's and an unowned automation are not listed, and a subagent has no list at all.
  const listed = model.automations().map((item) => item.automation.id);
  expect(listed).not.toContain("aut_fx_work_fired");
  expect(listed).not.toContain("aut_fx_work_licenses");
  expect(listed).not.toContain("aut_fx_work_unowned");
  expect(workModel(host, WORK_IDS.child).automations()).toEqual([]);
  expect(autoCalls(fake)).toBe(1);
  release();
  core.dispose();
});

test("something scheduled is content on its own, and the list is read again when the session's run ends", async () => {
  const { core, host, fake } = await readyScheduled("timer", { timer: true });
  const model = workModel(host, WORK_IDS.timer);
  expect(model.hasContent()).toBe(false);
  const observed = mount(() => {
    effect(() => model.observe());
    return null;
  });
  const release = hostAutomations(host).list().retain();
  await until(() => model.hasContent(), "the wake-up to count as content");
  expect(model.automations().map((item) => item.automation.id)).toEqual(["aut_fx_work_timer"]);
  expect(model.count()).toBe(0);
  expect(autoCalls(fake)).toBe(1);
  // Nothing polls: the list stays as it was read.
  await new Promise((resolve) => setTimeout(resolve, 80));
  expect(autoCalls(fake)).toBe(1);
  // The agent schedules another during a run: it shows once the run ends, not before.
  const ext = extFixture(core);
  ext.automations = [...ext.automations, { ...ext.automations[0]!, id: "aut_fx_work_timer_2", name: "Wake in an hour", nextDueAt: Date.now() + 3_600_000 }];
  fake.emit("session.execution.started", { sessionID: WORK_IDS.timer });
  await new Promise((resolve) => setTimeout(resolve, 40));
  expect(model.automations()).toHaveLength(1);
  fake.emit("session.execution.succeeded", { sessionID: WORK_IDS.timer });
  await until(() => model.automations().length === 2, "the new wake-up after the run");
  expect(autoCalls(fake)).toBe(2);
  release();
  observed();
  core.dispose();
});
