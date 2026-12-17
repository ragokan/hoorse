// Background work for the composer.
import { readyFixtureCore, until as waitForCondition } from "../fixtures/test-helpers";
import { describe, expect, test } from "nsh/test";
import { Storage } from "nsh";
import { fixtureIds, fixtureLink, fixtureTransport } from "../fixtures";
import { LIVE_SHELL_OUTPUT_WINDOW, applyJobUpdate, type JobInfo } from "./background-jobs";
import { backgroundCommandWait, blockingCommand } from "../model/background-command";
import { TODO_SCANS_KEY, todoScanWrites } from "./session-todos";
import type { AssistantMessage, MessageInfo } from "../types";

const until = (condition: () => boolean, what: string, timeout = 5000) => waitForCondition(condition, what, timeout);

async function ready() {
  const { core, host } = await readyFixtureCore({ offlineHost: false }, "the fixture host", 5000);
  const fake = fixtureTransport(core);
  return { core, host, fake };
}

let seq = 0;
function assistant(content: AssistantMessage["content"], completed = true, created = 1_000 + seq): AssistantMessage {
  seq++;
  return {
    id: `msg_bw_${String(seq).padStart(5, "0")}`,
    type: "assistant",
    agent: "build",
    model: { providerID: "anthropic", id: "claude" },
    content,
    time: { created, ...(completed ? { completed: created + 1 } : {}) },
  } as AssistantMessage;
}
const todo = (todos: unknown[], status: "completed" | "running" = "completed") =>
  ({
    type: "tool",
    id: `prt_${++seq}`,
    name: "todowrite",
    state: status === "completed" ? { status, input: { todos }, content: [] } : { status, input: { todos }, metadata: {} },
    time: { created: 1 },
  }) as AssistantMessage["content"][number];

describe("background jobs", () => {
  test("a session's jobs: list, live updates, cancel, launched subagents", async () => {
    const { core, host, fake } = await ready();
    const id = fixtureIds.idle;
    const now = Date.now();
    fake.addJob({ id: "job_b", kind: "subagent", status: "running", sessionID: id, childSessionID: "ses_child", agent: "general", description: "Look", time: { started: now } });
    fake.addJob({ id: "job_a", kind: "image", status: "running", sessionID: id, path: "/tmp/a.png", model: "img", time: { started: now - 10 } });
    fake.addJob({ id: "job_other", kind: "codemode", status: "running", sessionID: fixtureIds.done, time: { started: now } });
    const jobs = host.backgroundJobs(id);
    expect(jobs.state().phase).toBe("disconnected");
    const release = jobs.retain();
    await until(() => jobs.state().phase === "ready", "the job list");
    expect(jobs.data()!.map((job) => job.id)).toEqual(["job_a", "job_b"]);
    expect([...host.launchedSubagents(id)]).toEqual(["ses_child"]);
    // The session's list read (the store also reads every running job on each job change).
    const listCalls = () => fake.calls.filter((call) => call.path === "/api/experimental/job" && call.query?.sessionID === id);
    expect(listCalls().at(-1)!.query).toMatchObject({ sessionID: id, descendants: "false", status: "running" });

    // A shell starts: the event adds it without reading the session's list again.
    const listReads = () => listCalls().length;
    const reads = listReads();
    fake.addJob({ id: "job_c", kind: "shell", status: "running", sessionID: id, shellID: "shl_1", command: "bun test", time: { started: now + 5 } });
    await until(() => jobs.data()!.length === 3, "the started shell");
    // Cancel: the job finishes, stays listed as cancelled, and the subagent no longer counts.
    await host.cancelJob("job_b");
    expect(fake.cancelledJobs).toEqual(["job_b"]);
    await until(() => jobs.data()!.find((job) => job.id === "job_b")?.status === "cancelled", "the cancelled job");
    expect(host.launchedSubagents(id).size).toBe(0);
    expect(listReads()).toBe(reads);
    // Another session's job never shows.
    expect(jobs.data()!.some((job) => job.sessionID !== id)).toBe(false);
    // A reset reads again; Retry reads again.
    fake.frame({ type: "reset", reason: "restart" });
    await until(() => listReads() > reads, "the re-read");
    await until(() => jobs.state().phase === "ready", "the re-read list");
    await host.refreshBackgroundJobs(id);
    release();
    core.dispose();
  });

  test("a deleted session leaves no jobs, todos or created-session entries behind", async () => {
    const { core, host, fake } = await ready();
    const id = fixtureIds.idle;
    const jobs = host.backgroundJobs(id);
    const releaseJobs = jobs.retain();
    await until(() => jobs.state().phase === "ready", "the job list");
    releaseJobs();
    const todos = host.sessionTodos(id);
    const releaseTodos = todos.retain();
    await until(() => todos.state().phase === "ready" || todos.state().phase === "error", "the todo scan");
    releaseTodos();
    host.rememberCreated(host.session(id)!);
    expect(host.createdSession(id)).toBe(true);
    expect(host.backgroundJobs(id)).toBe(jobs);
    expect(host.sessionTodos(id)).toBe(todos);

    fake.emit("session.deleted", { sessionID: id });
    expect(host.createdSession(id)).toBe(false);
    expect(host.backgroundJobs(id)).not.toBe(jobs);
    expect(host.sessionTodos(id)).not.toBe(todos);
    core.dispose();
  });

  test("a reconnect waits for the stream: a resume keeps the jobs without a read, a reset reads them", async () => {
    // A source waiting on the stream answers after reconnect.
    const { core, host, fake } = await ready();
    const id = fixtureIds.idle;
    fake.addJob({ id: "job_r", kind: "shell", status: "running", sessionID: id, shellID: "shl_r", command: "sleep 10", time: { started: Date.now() } });
    const jobs = host.backgroundJobs(id);
    const release = jobs.retain();
    await until(() => jobs.state().phase === "ready", "the job list");
    const listReads = () => fake.calls.filter((call) => call.path === "/api/experimental/job" && call.query?.sessionID === id).length;
    const reads = listReads();
    const kept = jobs.data();
    const link = fixtureLink(core);
    const drop = () => {
      fake.frame({ type: "disconnected" });
      link.setStatus("offline");
    };

    drop();
    link.setStatus("online");
    await new Promise((resolve) => setTimeout(resolve, 50));
    // Until the stream answers, the rows stay without a read.
    expect(jobs.state().phase).toBe("disconnected");
    expect(jobs.data()).toBe(kept);
    expect(listReads()).toBe(reads);
    fake.frame({ type: "resumed" });
    expect(jobs.state()).toMatchObject({ phase: "ready" });
    expect(jobs.data()).toBe(kept);
    expect(listReads()).toBe(reads);

    drop();
    link.setStatus("online");
    fake.frame({ type: "reset", reason: "reconnect" });
    await until(() => listReads() === reads + 1 && jobs.state().phase === "ready", "the reset's read");

    // A reset that comes before the host reads online reads once it does.
    drop();
    fake.frame({ type: "reset", reason: "reconnect" });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(listReads()).toBe(reads + 1);
    link.setStatus("online");
    await until(() => listReads() === reads + 2 && jobs.state().phase === "ready", "the read once online");
    release();
    core.dispose();
  });

  test("applyJobUpdate ignores stale starts and keeps the newest ten finished", () => {
    const job = (id: string, status: JobInfo["status"], started: number): JobInfo => ({
      id,
      kind: "codemode",
      sessionID: "s",
      status,
      time: { started },
    });
    expect(applyJobUpdate([], job("a", "completed", 1))).toEqual([]);
    const running = [job("a", "running", 5)];
    expect(applyJobUpdate(running, job("a", "completed", 4))).toBe(running);
    const done = applyJobUpdate(running, job("a", "completed", 5));
    expect(done[0]!.status).toBe("completed");
    expect(applyJobUpdate(done, job("a", "running", 5))).toBe(done);
    let list: readonly JobInfo[] = [];
    for (let i = 0; i < 12; i++) list = applyJobUpdate(list, job(`j${i}`, "running", i));
    for (let i = 0; i < 12; i++) list = applyJobUpdate(list, job(`j${i}`, "completed", i));
    expect(list.map((entry) => entry.id)).toEqual(["j2", "j3", "j4", "j5", "j6", "j7", "j8", "j9", "j10", "j11"]);
  });

  test("applyJobUpdate: the same job with its keys in another order is no update (fast-deep-equal)", () => {
    const running: readonly JobInfo[] = [{ id: "a", kind: "codemode", sessionID: "s", status: "running", time: { started: 5 } }];
    const reordered = { time: { started: 5 }, status: "running", sessionID: "s", kind: "codemode", id: "a" } as JobInfo;
    expect(applyJobUpdate(running, reordered)).toBe(running);
    expect(applyJobUpdate(running, { ...reordered, title: "t" })).not.toBe(running);
  });

  test("applyJobUpdate: a running job's new progress is an update, the same progress is none", () => {
    const video = (progress: number): JobInfo => ({ id: "v", kind: "video", sessionID: "s", path: "/o.mp4", status: "running", time: { started: 5 }, progress: { progress } });
    const running: readonly JobInfo[] = [video(0.2)];
    expect(applyJobUpdate(running, video(0.2))).toBe(running);
    expect(applyJobUpdate(running, video(0.6))).toEqual([video(0.6)]);
  });

  test("shell details, read at the session's folder", async () => {
    const { core, host, fake } = await ready();
    const id = fixtureIds.idle;
    const directory = host.session(id)!.location.directory;
    fake.shells.set("shl_x", { status: "exited", command: "make", time: { started: 1, completed: 2 }, exit: 0, file: "/tmp/shl_x.log", output: "a".repeat(70_000) + "END" });
    const details = await host.readShell(id, "shl_x");
    expect(details).toMatchObject({ status: "exited", exit: 0, file: "/tmp/shl_x.log", time: { started: 1, completed: 2 } });
    expect(fake.shellReads.map((read) => [read.directory, read.cursor])).toEqual([[directory, undefined]]);
    await expect(host.readShell(id, "shl_missing")).rejects.toThrow();
    await host.moveToBackground(id);
    expect(fake.backgrounded).toEqual([id]);
    core.dispose();
  });

  test("a running command's output reads only what it printed since the last read", async () => {
    const { core, host, fake } = await ready();
    const id = fixtureIds.idle;
    const shell = { status: "running" as const, command: "bun test", time: { started: 1 }, file: "/tmp/shl_live.log", output: "one\n" };
    fake.shells.set("shl_live", shell);
    let live = await host.readLiveShellOutput(id, "shl_live");
    expect(live).toEqual({ output: "one\n", cursor: 4 });
    shell.output += "two\n";
    fake.shellReads.length = 0;
    live = await host.readLiveShellOutput(id, "shl_live", live);
    expect(live).toEqual({ output: "one\ntwo\n", cursor: 8 });
    // One read from the last cursor: no size probe, no 64 KiB re-read.
    expect(fake.shellReads.map((read) => read.cursor)).toEqual([4]);

    // Over a window still unread after a page: only the newest window, without the kept text.
    shell.output += "x".repeat(2 * LIVE_SHELL_OUTPUT_WINDOW + 10) + "END";
    live = await host.readLiveShellOutput(id, "shl_live", live);
    expect(live.output.length).toBe(LIVE_SHELL_OUTPUT_WINDOW);
    expect(live.output.endsWith("END")).toBe(true);
    expect(live.output.startsWith("one")).toBe(false);
    expect(live.cursor).toBe(shell.output.length);
    expect(await host.readShellOutputPage(id, "shl_live", 4)).toMatchObject({ output: shell.output.slice(4, 4 + LIVE_SHELL_OUTPUT_WINDOW), size: shell.output.length });
    core.dispose();
  });

  test("the move-to-background offer waits until the blocking shell has run 3 seconds", async () => {
    const { core, host, fake } = await ready();
    const id = fixtureIds.idle;
    const shell = (ran: number, shellID?: string) =>
      ({
        type: "tool",
        id: `prt_${++seq}`,
        name: "shell",
        state: { status: "running", input: { command: "sleep 9" }, metadata: shellID ? { shellID } : {} },
        time: { created: ran - 10, ran },
      }) as AssistantMessage["content"][number];
    const messages = fake.timelines.get(id)!.messages as MessageInfo[];
    const running = assistant([shell(Date.now() - 2_900, "shl_1"), shell(Date.now(), "shl_2"), shell(Date.now())], false);
    messages.push(running);
    const timeline = host.openSession(id);
    await until(() => timeline.state() === "ready", "the timeline");
    expect(timeline.backgroundCommand()).toBeNull();
    await until(() => timeline.backgroundCommand() !== null, "the offer", 2_000);
    const offer = timeline.backgroundCommand()!;
    expect(offer).toMatchObject({ itemId: `${running.id}:tool:${(running.content[0] as { id: string }).id}`, count: 2 });
    expect(timeline.backgroundCommand()).toBe(offer);
    timeline.release();
    core.dispose();
  });

  test("the background offer's wait is the 3000 ms left since the shell ran, using OpenCode's clock", () => {
    const command = { itemId: "msg:tool:prt", started: 10_000, count: 1 };
    expect(backgroundCommandWait(command, 9_000)).toBe(3_000);
    expect(backgroundCommandWait(command, 12_999)).toBe(1);
    expect(backgroundCommandWait(command, 13_000)).toBe(0);
    expect(backgroundCommandWait(command, 20_000)).toBe(0);
  });

  test("blockingCommand only accepts a running shell with its shell ID in the latest incomplete assistant message", () => {
    const shell = (name: string, shellID: string | undefined, status: "running" | "completed" = "running") =>
      ({
        type: "tool", id: `prt_${name}_${shellID ?? "none"}`, name,
        state: { status, input: {}, metadata: shellID ? { shellID } : {} },
        time: { created: 100, ran: 200, ...(status === "completed" ? { completed: 300 } : {}) },
      }) as AssistantMessage["content"][number];
    const message = (content: AssistantMessage["content"]) => assistant(content, false);
    expect(blockingCommand([])).toBeNull();
    expect(blockingCommand([message([{ ...shell("shell", "shl_1"), name: "edit" } as AssistantMessage["content"][number]])])).toBeNull();
    expect(blockingCommand([message([shell("shell", undefined)])])).toBeNull();
    expect(blockingCommand([message([shell("shell", "shl_1", "completed")])])).toBeNull();
    const running = message([shell("edit", "shl_edit"), shell("shell", "shl_1"), shell("shell", "shl_2")]);
    expect(blockingCommand([running])).toMatchObject({ itemId: `${running.id}:tool:prt_shell_shl_1`, started: 200, count: 2 });
  });

  // With `full_codemode` the model has no `shell` tool: every command runs inside an `execute` script. OpenCode 2.5.1 and
  // 2.6.0 move a script that runs as a job (the one whose running call carries `metadata.background`) with the same
  // `session.background` that moves a shell, and a script with no such job (no `full_codemode`) cannot be moved.
  const scriptPart = (id: string, metadata: Record<string, unknown>, status: "running" | "completed" = "running", ran = 200) =>
    ({
      type: "tool", id: `prt_${id}`, name: "execute",
      state: { status, input: { code: "await tools.shell({ command: 'sleep 9' })" }, metadata },
      time: { created: 100, ran, ...(status === "completed" ? { completed: 300 } : {}) },
    }) as AssistantMessage["content"][number];
  const shellPart = (shellID: string) =>
    ({
      type: "tool", id: `prt_shell_${shellID}`, name: "shell",
      state: { status: "running", input: {}, metadata: { shellID } },
      time: { created: 100, ran: 150 },
    }) as AssistantMessage["content"][number];
  // The running call as OpenCode 2.5.1 reports it (the server e2e `background-offer.e2e.test.ts` captures this shape).
  const jobScript = { toolCalls: [{ tool: "shell", status: "running", input: { command: "sleep 9" } }], background: true };

  test("blockingCommand offers a running Code Mode script that runs as a job, and no other execute call", () => {
    const message = (content: AssistantMessage["content"]) => assistant(content, false);
    expect(blockingCommand([message([scriptPart("plain", { toolCalls: [] })])])).toBeNull();
    expect(blockingCommand([message([scriptPart("flagless", { toolCalls: [], background: false })])])).toBeNull();
    expect(blockingCommand([message([scriptPart("moved", { jobID: "cm_1" }, "completed")])])).toBeNull();
    const one = message([scriptPart("one", jobScript)]);
    expect(blockingCommand([one])).toMatchObject({ itemId: `${one.id}:tool:prt_one`, started: 200, count: 1 });
    // Shells and scripts block together, so the label says "all".
    const both = message([shellPart("shl_1"), scriptPart("two", jobScript)]);
    expect(blockingCommand([both])).toMatchObject({ itemId: `${both.id}:tool:prt_shell_shl_1`, count: 2 });
    expect(blockingCommand([message([scriptPart("a", jobScript), scriptPart("b", jobScript)])])).toMatchObject({ count: 2 });
  });

  test("blockingCommand holds a script back while a permission is pending, and keeps a started shell", () => {
    const script = assistant([scriptPart("one", jobScript)], false);
    // The script's own commands ask for permission through the session, which its running call does not show.
    expect(blockingCommand([script], { permissionPending: false })).toMatchObject({ count: 1 });
    expect(blockingCommand([script], { permissionPending: true })).toBeNull();
    const both = assistant([shellPart("shl_1"), scriptPart("two", jobScript)], false);
    expect(blockingCommand([both], { permissionPending: true })).toMatchObject({ itemId: `${both.id}:tool:prt_shell_shl_1`, count: 1 });
  });

  test("the move-to-background offer covers a running script after 3 seconds and waits out a permission", async () => {
    const { core, host, fake } = await ready();
    const id = fixtureIds.idle;
    const messages = fake.timelines.get(id)!.messages as MessageInfo[];
    const running = assistant([scriptPart("timeline", jobScript, "running", Date.now() - 2_900)], false);
    messages.push(running);
    const timeline = host.openSession(id);
    await until(() => timeline.state() === "ready", "the timeline");
    expect(timeline.backgroundCommand()).toBeNull();
    await until(() => timeline.backgroundCommand() !== null, "the offer", 2_000);
    expect(timeline.backgroundCommand()).toMatchObject({ itemId: `${running.id}:tool:prt_timeline`, count: 1 });
    host.handleEvent({ type: "permission.asked", data: { id: "per_script", sessionID: id, action: "shell", resources: ["sleep 9"], metadata: {}, message: "Run sleep 9?" } } as never);
    expect(timeline.backgroundCommand()).toBeNull();
    host.handleEvent({ type: "permission.replied", data: { sessionID: id, requestID: "per_script", reply: "once" } } as never);
    expect(timeline.backgroundCommand()).toMatchObject({ count: 1 });
    timeline.release();
    core.dispose();
  });
});

describe("session todos", () => {
  test("scans back through every assistant page and keeps the finished scan", async () => {
    await Storage.removeItem(TODO_SCANS_KEY);
    const { core, host, fake } = await ready();
    const id = fixtureIds.idle;
    const messages = fake.timelines.get(id)!.messages as MessageInfo[];
    messages.splice(0, messages.length);
    messages.push(assistant([todo([{ content: "Write the port", status: "in_progress" }, { content: "Test it", status: "completed" }, { content: "" }])]));
    for (let i = 0; i < 60; i++) messages.push(assistant([{ type: "text", text: `step ${i}` }]));
    const todos = host.sessionTodos(id);
    const release = todos.retain();
    await until(() => todos.state().phase === "ready", "the scan");
    expect(todos.state().data).toEqual([
      { text: "Write the port", completed: false, status: "in_progress" },
      { text: "Test it", completed: true, status: "completed" },
    ]);
    const pages = () => fake.calls.filter((call) => call.path === `/api/session/${id}/message`);
    expect(pages().map((call) => call.query?.type)).toEqual(["assistant", "assistant"]);
    await todoScanWrites();
    const stored = JSON.parse((await Storage.getItem(TODO_SCANS_KEY))!);
    expect(stored[`local:${id}`].todos.length).toBe(2);

    // Retry: the head is unchanged, so one probe of the newest assistant message answers.
    const before = pages().length;
    await todos.refresh();
    expect(pages().length - before).toBe(1);
    expect(pages().at(-1)!.query).toMatchObject({ limit: "1", type: "assistant", order: "desc" });

    // A todo write puts its own list (`metadata.todos`) in place: no read.
    const reads = () => fake.calls.filter((call) => call.path === `/api/session/${id}/message` || call.path === `/api/session/${id}`).length;
    const quiet = reads();
    messages.push(assistant([todo([{ content: "Ship", status: "pending" }])]));
    fake.emit("session.tool.success", { sessionID: id, metadata: { todos: [{ content: "Ship", status: "pending" }] } });
    await until(() => todos.state().data?.[0]?.text === "Ship", "the written list");
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(todos.state()).toMatchObject({ phase: "ready", data: [{ text: "Ship", completed: false, status: "pending" }] });
    expect(reads()).toBe(quiet);
    // One whose list doesn't parse scans again.
    messages.push(assistant([todo([{ content: "Deploy", status: "pending" }])]));
    fake.emit("session.tool.success", { sessionID: id, metadata: { todos: [{ status: "pending" }] } });
    await until(() => todos.state().data?.[0]?.text === "Deploy", "the rescan");
    expect(reads()).toBeGreaterThan(quiet);
    // Another session's write is ignored.
    const settled = pages().length;
    fake.emit("session.tool.success", { sessionID: fixtureIds.done, metadata: { todos: [] } });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(pages().length).toBe(settled);
    release();
    core.dispose();
    await Storage.removeItem(TODO_SCANS_KEY);
  });

  test("a chat kept open keeps its task list across screens, a todo write's own list included, until a reset or its timeline goes", async () => {
    const { core, host, fake } = await ready();
    const id = fixtureIds.idle;
    const messages = fake.timelines.get(id)!.messages as MessageInfo[];
    messages.splice(0, messages.length);
    messages.push(assistant([todo([{ content: "Write the port", status: "in_progress" }])]));
    const reads = () => fake.calls.filter((call) => call.path === `/api/session/${id}/message` || call.path === `/api/session/${id}`).length;
    const settle = () => new Promise((resolve) => setTimeout(resolve, 50));
    const timeline = host.openSession(id);
    await until(() => timeline.state() === "ready", "the chat");
    const todos = host.sessionTodos(id);
    let release = todos.retain();
    await until(() => todos.state().phase === "ready", "the scan");
    release();

    // Shown again while its timeline is open: the kept list, no read.
    let before = reads();
    release = todos.retain();
    await settle();
    expect(todos.state()).toMatchObject({ phase: "ready", data: [{ text: "Write the port" }] });
    expect(reads()).toBe(before);
    release();

    // A todo write while away puts its own list in place: shown on the way back without a read.
    messages.push(assistant([todo([{ content: "Ship", status: "pending" }])]));
    fake.emit("session.tool.success", { sessionID: id, metadata: { todos: [{ content: "Ship", status: "pending" }] } });
    before = reads();
    release = todos.retain();
    await settle();
    expect(todos.state()).toMatchObject({ phase: "ready", data: [{ text: "Ship" }] });
    expect(reads()).toBe(before);
    release();

    // One without a list it can use reads again on the way back.
    messages.push(assistant([todo([{ content: "Deploy", status: "pending" }])]));
    fake.emit("session.tool.success", { sessionID: id, metadata: { todos: null } });
    release = todos.retain();
    await until(() => todos.state().data?.[0]?.text === "Deploy", "the rescan");
    release();

    // So does a stream reset.
    before = reads();
    fake.frame({ type: "reset", reason: "restart" });
    release = todos.retain();
    await until(() => reads() > before && todos.state().phase === "ready", "the read after a reset");
    release();

    timeline.release();

    // A chat without an open timeline reads on every retain, as before.
    const other = fixtureIds.done;
    expect(host.timeline(other)).toBeUndefined();
    const otherReads = () => fake.calls.filter((call) => call.path === `/api/session/${other}`).length;
    const otherTodos = host.sessionTodos(other);
    release = otherTodos.retain();
    await until(() => otherTodos.state().phase === "ready", "the other scan");
    release();
    before = otherReads();
    release = otherTodos.retain();
    await until(() => otherReads() > before, "the read without a timeline");
    release();
    core.dispose();
    await Storage.removeItem(TODO_SCANS_KEY);
  });

  test("the todo-scan record is parsed once into a module cache across opens and writes", async () => {
    const { core, host, fake } = await ready();
    const id = fixtureIds.idle;
    const messages = fake.timelines.get(id)!.messages as MessageInfo[];
    messages.splice(0, messages.length);
    messages.push(assistant([todo([{ content: "Cache the scans", status: "pending" }])]));
    const getItem = Storage.getItem;
    let recordReads = 0;
    Storage.getItem = async (key, ...rest) => {
      if (key === TODO_SCANS_KEY) recordReads += 1;
      return getItem(key, ...rest);
    };
    try {
      const todos = host.sessionTodos(id);
      let release = todos.retain();
      await until(() => todos.state().phase === "ready", "the first scan");
      release();
      await todoScanWrites();
      for (let index = 0; index < 3; index++) {
        release = todos.retain();
        await until(() => todos.state().phase === "ready", "the retained list");
        release();
        await todos.refresh();
      }
      await todoScanWrites();
    } finally {
      Storage.getItem = getItem;
    }
    // Cold, the record loads once; every later open and write reads the cache instead of the storage.
    expect(recordReads).toBeLessThanOrEqual(1);
    expect(JSON.parse((await Storage.getItem(TODO_SCANS_KEY))!)[`local:${id}`].todos[0].text).toBe("Cache the scans");
    core.dispose();
    await Storage.removeItem(TODO_SCANS_KEY);
  });
});