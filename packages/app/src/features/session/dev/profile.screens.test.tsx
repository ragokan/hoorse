// Profiling harness (never part of the headless sweep: *.screens.test.*). Prints PROFILE lines; asserts nothing.
// See ~/.local/state/hoorse/instant/PROFILE.md for how to run it (headless counters, native `scripts/native-profile.sh`, Android through scripts/device-test.sh).
// Profiling scenarios (measurement only; never committed). Deterministic work counts per scenario.
import { open, test, type App } from "nsh/test";
import { fixtureIds } from "../../../core/fixtures";

const ROUTE_KEY = "@hoorse:dev/session-route";
const FIXTURE_KEY = "@hoorse:dev/session-fixture";
const SIDEBAR_KEY = "@hoorse:dev/session-sidebar";
const BIG_KEY = "@hoorse:dev/session-big";

// workCounts() runs headless only: a native run (--target macos) reads zeros and measures through the performance monitor.
const NO_COUNTS = { ops: 0, commits: 0, mountItems: 0, layouts: 0, textMeasures: 0 } as ReturnType<App["workCounts"]>;
function counts(app: App) {
  try {
    return app.workCounts();
  } catch {
    return NO_COUNTS;
  }
}
function diff(a: ReturnType<typeof counts>, b: ReturnType<typeof counts>) {
  return { ops: b.ops - a.ops, commits: b.commits - a.commits, mountItems: b.mountItems - a.mountItems, layouts: b.layouts - a.layouts, textMeasures: b.textMeasures - a.textMeasures };
}
function emit(label: string, data: unknown) {
  console.log("PROFILE " + JSON.stringify({ label, ...(data as object) }));
}

async function openSession(big: number | null, extra: Record<string, string> = {}) {
  const storage: Record<string, string> = { [ROUTE_KEY]: fixtureIds.longTimeline, [FIXTURE_KEY]: "{}", ...extra };
  if (big) storage[BIG_KEY] = String(big);
  const app = await open("./Entry.tsx", { platform: "macos", width: 1280, height: 900, storage });
  await app.waitFor("id:session-composer", { timeout: 20_000 });
  await app.wait(1500);
  return app;
}

const REPLY = Array.from({ length: 40 }, (_, i) => "Paragraph " + (i + 1) + ": the dispatcher now applies full jitter to each retry, so deliveries that failed together no longer wake at the same instant. `backoff(attempt)` returns a random delay up to the cap.\n\n").join("") +
  "```ts\nexport function backoff(attempt: number): number {\n  const base = Math.min(30_000, 2 ** attempt * 100);\n  return Math.round(Math.random() * base);\n}\n```\n";

const HISTORIES = [0, 200, 2000];

for (const history of HISTORIES) {
  test("stream a long reply, history " + history, async () => {
    const app = await openSession(history || null);
    const chunks = Math.ceil(REPLY.length / 12);
    const start = counts(app);
    const t0 = Date.now();
    console.log("PROFILE-STREAM-START history=" + history);
    await app.host.send("dev.session-stream", { sessionID: fixtureIds.longTimeline, turns: 1, reply: REPLY });
    await app.waitUntil(() => app.storage()["@hoorse:dev/session-streamed"] !== undefined, { timeout: 90_000 });
    await app.wait(300);
    console.log("PROFILE-STREAM-END");
    const d = diff(start, counts(app));
    emit("stream", { history, replyChars: REPLY.length, chunks, wallMs: Date.now() - t0, ...d, perChunk: { commits: +(d.commits / chunks).toFixed(2), mountItems: +(d.mountItems / chunks).toFixed(2), layouts: +(d.layouts / chunks).toFixed(2), textMeasures: +(d.textMeasures / chunks).toFixed(2), ops: +(d.ops / chunks).toFixed(2) } });
    app.dispose();
  }, 180_000);
}

test("switch between a 2000-message chat and a short one, 10 switches", async () => {
  const app = await openSession(2000, { [SIDEBAR_KEY]: "1" });
  const heavy = "id:sidebar-session-row-" + fixtureIds.longTimeline;
  const light = "id:sidebar-session-row-" + fixtureIds.idle;
  await app.waitFor(light, { timeout: 20_000 });
  await app.waitFor(heavy, { timeout: 20_000 });
  const perSwitch: Record<string, number>[] = [];
  for (let i = 0; i < 10; i++) {
    for (const [name, row, marker] of [["to-light", light, "id:session-composer"], ["to-heavy", heavy, "id:session-composer"]] as const) {
      const before = counts(app);
      console.log("PROFILE-SWITCH " + name);
      await app.press(row);
      await app.waitFor(marker, { timeout: 10_000 });
      await app.wait(400);
      perSwitch.push({ i, to: name === "to-light" ? 0 : 1, ...diff(before, counts(app)) });
    }
  }
  const mean = (to: number, key: string) => Math.round(perSwitch.filter((s) => s.to === to).reduce((sum, s) => sum + s[key]!, 0) / 10);
  emit("switch", {
    toHeavy: { commits: mean(1, "commits"), mountItems: mean(1, "mountItems"), layouts: mean(1, "layouts"), textMeasures: mean(1, "textMeasures"), ops: mean(1, "ops") },
    toLight: { commits: mean(0, "commits"), mountItems: mean(0, "mountItems"), layouts: mean(0, "layouts"), textMeasures: mean(0, "textMeasures"), ops: mean(0, "ops") },
  });
  app.dispose();
}, 180_000);


for (const history of [200, 2000]) {
  test("scroll probe, history " + history, async () => {
    const app = await openSession(history);
    const sel = "id:agent-stream-list";
    const trail: unknown[] = [];
    let prev = counts(app);
    const log = (kind: string) => {
      const now = counts(app);
      trail.push({ kind, texts: app.texts().length, ...diff(prev, now) });
      prev = now;
    };
    log("open");
    for (let i = 0; i < 25; i++) {
      try { await app.scroll(sel, -700); log("up"); } catch { await app.wait(400); log("wait"); }
    }
    emit("scroll-probe", { history, trail });
    app.dispose();
  }, 180_000);
}
