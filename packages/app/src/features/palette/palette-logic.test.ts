// The Command Center's folder activity over a fixture host: settled
// through the Core's rule (`HostStore.settledActivities`), so a session that owns a running job of any kind,
// not only a background shell, still works and holds its folder's attention as running. And the palette
// context's focused tab.
//   nsh test src/features/palette/palette-logic.test.ts
import { expect, test } from "nsh/test";
import { computed, effect, mount, signal } from "nsh";
import { openInSidePanel, registerSidePanelScopeResolver, setSidePanelFocus, type SidePanelScope } from "../../app";
import { resetNavigation } from "../../app";
import { createFixtureCore, FOLDERS, fixtureTransport } from "../../core/fixtures";
import { folderActivity } from "./built-in";
import { commandContext } from "./context";

const AURORA = "/Users/demo/code/aurora";

async function until(condition: () => boolean, what: string, timeout = 3000) {
  const start = Date.now();
  while (!condition()) {
    if (Date.now() - start > timeout) throw new Error(`timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

test("a folder's attention waits as running while a session there owns a running job of any kind", async () => {
  const core = createFixtureCore({ now: Date.now(), streamDelayMs: 1 });
  const host = core.host("local")!;
  await until(() => host.phase() === "ready", "the fixture host to sync");
  const fake = fixtureTransport(core);
  expect(folderActivity(host, AURORA)).toBe("running");
  // Aurora's two working sessions finish: what is left there wants the user (Ready to review).
  for (const sessionID of ["ses_fx_working", "ses_fx_retry"]) fake.emit("session.execution.succeeded", { sessionID });
  await until(() => folderActivity(host, AURORA) === "attention", "Aurora to settle at attention");
  // A Code Mode job, not a background shell: the session still works.
  fake.addJob({ id: "job_fx_code", kind: "code", status: "running", sessionID: "ses_fx_review", title: "Code Mode" });
  await until(() => folderActivity(host, AURORA) === "running", "the code job to hold Aurora as running");
  fake.updateJob("job_fx_code", { status: "completed", time: { started: Date.now(), completed: Date.now() } });
  await until(() => folderActivity(host, AURORA) === "attention", "Aurora back at attention");
});

// A folder's activity is read by whichever palette row draws it, and rows come and go: what it reads must not
// belong to the first row that asked (a computed is disposed with its owner and then answers its last value forever).
async function settledAurora() {
  const core = createFixtureCore({ now: Date.now(), streamDelayMs: 1 });
  const host = core.host("local")!;
  await until(() => host.phase() === "ready", "the fixture host to sync");
  return { core, host, fake: fixtureTransport(core) };
}
const finishAurora = (fake: ReturnType<typeof fixtureTransport>) => {
  for (const sessionID of ["ses_fx_working", "ses_fx_retry"]) fake.emit("session.execution.succeeded", { sessionID });
};

test("a folder's activity keeps following the host after the effect that first read it runs again", async () => {
  const { core, host, fake } = await settledAurora();
  const again = signal(0);
  const stop = mount(() => {
    effect(() => {
      again();
      folderActivity(host, AURORA);
    });
    return null;
  });
  expect(folderActivity(host, AURORA)).toBe("running");
  again.set(1); // the row's binding runs again (the query or the sort changed)
  await new Promise((resolve) => setTimeout(resolve, 20));
  finishAurora(fake);
  await until(() => folderActivity(host, AURORA) === "attention", "Aurora to settle at attention");
  stop();
  core.dispose();
});

test("a folder's activity keeps following the host after the row that first read it is gone", async () => {
  const { core, host, fake } = await settledAurora();
  const row = mount(() => {
    effect(() => void folderActivity(host, AURORA));
    return null;
  });
  expect(folderActivity(host, AURORA)).toBe("running");
  row(); // the palette closed: its rows are disposed
  await new Promise((resolve) => setTimeout(resolve, 20));
  finishAurora(fake);
  let seen: string | null | undefined;
  const reopened = mount(() => {
    const bucket = computed(() => folderActivity(host, AURORA));
    effect(() => {
      seen = bucket();
    });
    return null;
  });
  await until(() => seen === "attention", "the reopened palette to show Aurora at attention");
  reopened();
  core.dispose();
});

test("a row's own computed settles once per change, however often the row reads it", async () => {
  const { core, host } = await settledAurora();
  const original = host.settledActivities;
  let settledCalls = 0;
  host.settledActivities = (...args) => {
    settledCalls += 1;
    return original.apply(host, args);
  };
  let aurora: string | null | undefined;
  let harbor: string | null | undefined;
  const stop = mount(() => {
    const auroraBucket = computed(() => folderActivity(host, AURORA));
    const harborBucket = computed(() => folderActivity(host, FOLDERS.harbor));
    effect(() => {
      aurora = auroraBucket();
      for (let index = 0; index < 20; index++) expect(auroraBucket()).toBe(aurora);
    });
    effect(() => {
      harbor = harborBucket();
      for (let index = 0; index < 20; index++) expect(harborBucket()).toBe(harbor);
    });
    return null;
  });
  await until(() => aurora !== undefined && harbor !== undefined, "both rows to read");
  expect(settledCalls).toBe(2);
  stop();
  core.dispose();
});

const core = createFixtureCore();
const off = registerSidePanelScopeResolver((r) =>
  r.kind === "session" ? { hostId: r.hostId, folder: FOLDERS.aurora, sessionId: r.sessionId } : null,
);
const SCOPE: SidePanelScope = { hostId: "local", folder: FOLDERS.aurora, sessionId: "ses_fx_idle" };

test("the palette context follows the focused panel tab, else the route session", () => {
  resetNavigation({ kind: "session", hostId: "local", sessionId: "ses_fx_idle" });
  // Chat focused: the route session stands in as the session tab.
  let ctx = commandContext(core);
  expect(ctx.focusedTabKind).toBe("session");
  expect(ctx.focusedTabSessionID).toBeNull();
  expect(ctx.focusedSessionID).toBe("ses_fx_idle");

  // A file tab focused in the panel: Copy file path reads its path; the session stays the route's.
  openInSidePanel({ scope: SCOPE, target: { kind: "file", path: "src/a.ts" } });
  setSidePanelFocus(SCOPE, "panel");
  ctx = commandContext(core);
  expect(ctx.focusedTabKind).toBe("file");
  expect(ctx.focusedTabFilePath).toBe("src/a.ts");
  expect(ctx.focusedTabSessionID).toBeNull();
  expect(ctx.focusedSessionID).toBe("ses_fx_idle");

  // A session tab focused: Copy ID / Reload / Side chat act on that session.
  openInSidePanel({ scope: SCOPE, target: { kind: "session", hostId: "local", sessionID: "ses_child" } });
  ctx = commandContext(core);
  expect(ctx.focusedTabKind).toBe("session");
  expect(ctx.focusedTabSessionID).toBe("ses_child");
  expect(ctx.focusedSessionID).toBe("ses_child");

  // A side-chat tab focused: same, with the fork's id.
  openInSidePanel({ scope: SCOPE, target: { kind: "side-chat", hostId: "local", sessionID: "ses_fork", ownerSessionID: "ses_fx_idle" } });
  ctx = commandContext(core);
  expect(ctx.focusedTabKind).toBe("side-chat");
  expect(ctx.focusedSessionID).toBe("ses_fork");

  // Back to the chat: the route session again.
  setSidePanelFocus(SCOPE, "chat");
  ctx = commandContext(core);
  expect(ctx.focusedTabKind).toBe("session");
  expect(ctx.focusedSessionID).toBe("ses_fx_idle");
  off();
});
