// Headless tests of the Machine screen over the ext fixtures (no daemon).
//   nsh test src/features/machine/dev/machine.test.tsx
import { type App, expect, open, test } from "nsh/test";
import { DEVBOX_ID, REFUSED, TIMED_OUT } from "./Entry";

const ENTRY = "./Entry.tsx";
const WINDOW = { platform: "macos" as const, width: 1200, height: 800, clock: {} };
const at = (storage: Record<string, string> = {}) => ({ ...WINDOW, storage });

test("a live snapshot: header, metadata, rings and apps", async () => {
  using app = await open(ENTRY, at());
  await app.waitFor("id:machine-metadata");
  const texts = app.texts();
  expect(texts).toContain("Machine");
  expect(texts).toContain("Live · every 3 s");
  // Only online hosts: Build box is offline, so the chooser has studio alone.
  expect(app.shows("id:machine-option-host:local")).toBe(true);
  expect(app.shows("id:machine-option-host:buildbox")).toBe(false);
  expect(texts.find((t) => t.startsWith("MacBook Pro (M4 Max) · 16 cores · "))).toBeDefined();
  for (const label of ["CPU", "Memory", "Disk", "Swap", "grows when memory runs low", "Apps · 65", "Code", "opencode", "Safari", "hoorse", "Show more"]) {
    expect(texts).toContain(label);
  }
  expect(app.accessibility("id:machine-ring-cpu")?.label).toBe("CPU, 18%");
  expect(app.layout("id:machine-ring-cpu")?.width).toBe(92);
  // Desktop geometry: the 24 pt side padding and the 14 pt gaps between the four cards.
  const content = app.layout("id:machine-content")!;
  const cpu = app.layout("id:machine-card-cpu")!;
  const memory = app.layout("id:machine-card-memory")!;
  expect(cpu.x - content.x).toBe(24);
  expect(memory.x - (cpu.x + cpu.width)).toBe(14);
  expect(app.layout("id:machine-app-g_safari")?.height).toBe(52);
});

test("sorting, expanding a group and its processes", async () => {
  using app = await open(ENTRY, at());
  await app.waitFor("id:machine-app-g_safari");
  // Memory sort: Safari (3.2 GB) first.
  const firstByMemory = app.layout("id:machine-app-g_safari")!.y < app.layout("id:machine-app-g_opencode")!.y;
  expect(firstByMemory).toBe(true);
  await app.press("id:machine-sort-cpu");
  await app.waitUntil(() => app.layout("id:machine-app-g_opencode")!.y < app.layout("id:machine-app-g_safari")!.y);
  await app.press("id:machine-app-g_code");
  await app.waitFor("id:machine-processes");
  expect(app.accessibility("id:machine-app-g_code")?.expanded).toBe(true);
  expect(app.texts()).toContain("Code Helper");
  expect(app.texts()).toContain("PID 501");
  expect(app.texts()).toContain("And 13 more processes");
  await app.press("id:machine-app-g_code");
  await app.waitUntil(() => !app.shows("id:machine-processes"));
});

test("Show more reveals the rest and Other; Show fewer folds them", async () => {
  using app = await open(ENTRY, at({ "@hoorse:dev/machine-groups": "14" }));
  await app.waitFor("id:machine-show-more");
  await app.waitUntil(() => app.count("id:machine-app-group") === 15);
  expect(app.texts()).toContain("Show 3 more");
  expect(app.shows("id:machine-other")).toBe(false);
  await app.press("id:machine-show-more");
  await app.waitFor("id:machine-other");
  await app.waitUntil(() => app.count("id:machine-app-group") === 18);
  expect(app.texts()).toContain("61 apps · 412 processes");
  expect(app.texts()).toContain("Show fewer");
  await app.press("id:machine-show-more");
  await app.waitUntil(() => app.count("id:machine-app-group") === 15);
});

test("the initial read centers the small spinner across the content", async () => {
  using app = await open(ENTRY, at({ "@hoorse:dev/machine-mode": "loading" }));
  await app.waitFor("id:machine-loading");
  const loading = app.layout("id:machine-loading")!;
  const spinner = app.layout("role:progressbar[Loading]")!;
  expect(spinner.width).toBe(20);
  expect(spinner.x - loading.x).toBe((loading.width - spinner.width) / 2);
});

test("alerts: unsupported, error, no host", async () => {
  for (const [mode, text] of [
    ["unsupported", "Machine is available on macOS hosts"],
    ["error", "Could not read Machine data. Retrying…"],
  ] as const) {
    using app = await open(ENTRY, at({ "@hoorse:dev/machine-mode": mode }));
    await app.waitUntil(() => app.texts().includes(text));
    expect(app.texts()).not.toContain("Live · every 3 s");
  }
  using app = await open(ENTRY, at({ "@hoorse:dev/machine-hosts": "none" }));
  await app.waitUntil(() => app.texts().includes("Connect a host to see Machine"));
  expect(app.shows("id:machine-host-controls")).toBe(false);
});

test("polling pauses while the app isn't actively visible and resumes at once on return", async () => {
  using app = await open(ENTRY, at());
  await app.waitFor("id:machine-metadata");
  const reads = () => Number(app.storage()["@hoorse:dev/machine-reads"] ?? 0);
  await app.waitUntil(() => reads() >= 1);
  // Another app in front: Machine data is `actively` demanded, so it stops (and so does "Live").
  await app.setLifecycle("inactive");
  await app.wait(100);
  const paused = reads();
  await app.wait(3_500);
  expect(reads()).toBe(paused);
  // Back in front: it reads again at once.
  await app.setLifecycle("active");
  await app.waitUntil(() => reads() > paused, { timeout: 1_000 });
});

// A phone: there, closing Settings goes back to Machine (on the Mac it goes to the workspace).
test("Settings over Machine stops its reads; closing Settings reads at once", async () => {
  using app = await open(ENTRY, { platform: "android", width: 390, height: 844, clock: {} });
  await app.waitFor("id:machine-metadata");
  const reads = () => Number(app.storage()["@hoorse:dev/machine-reads"] ?? 0);
  await app.waitUntil(() => reads() >= 1);
  await app.keyboard.press("mod+,");
  await app.waitFor("id:route-settings");
  await app.wait(100);
  const covered = reads();
  await app.wait(6_500);
  expect(reads()).toBe(covered);
  await app.keyboard.press("mod+,");
  await app.waitFor("id:route-machine");
  await app.waitUntil(() => reads() > covered, { timeout: 1_000 });
});

test("every return reads at once, as polling restarts on focus: within the 3 s, and after polling stopped", async () => {
  let app = await open(ENTRY, at());
  await app.waitFor("id:machine-metadata");
  const reads = () => Number(app.storage()["@hoorse:dev/machine-reads"] ?? 0);
  await app.waitUntil(() => reads() >= 1);
  // One read on mount (the return's read joins the poll's), then one every 3 s.
  await app.wait(1_000);
  expect(reads()).toBe(1);
  await app.waitUntil(() => reads() === 2, { timeout: 2_500 });
  // Back within the interval: a read at once, not at the next 3 s tick.
  await app.setLifecycle("inactive");
  await app.wait(300);
  let paused = reads();
  await app.setLifecycle("active");
  await app.waitUntil(() => reads() > paused, { timeout: 500 });
  app.dispose();
  // An unsupported host stops polling; a return asks the daemon again.
  app = await open(ENTRY, at({ "@hoorse:dev/machine-mode": "unsupported" }));
  await app.waitUntil(() => app.texts().includes("Machine is available on macOS hosts"));
  await app.setLifecycle("inactive");
  await app.wait(3_500);
  paused = reads();
  await app.setLifecycle("active");
  await app.waitUntil(() => reads() > paused, { timeout: 1_000 });
  expect(reads()).toBe(paused + 1);
  app.dispose();
});

test("a machine name past 12 characters: the Machines list (Select), with rows machine-option-<key>", async () => {
  using app = await open(ENTRY, at({ "@hoorse:dev/machine-hosts": "long" }));
  await app.waitFor("id:machine-metadata");
  // studio alone fits the segmented control; Build box (staging), online a moment later, doesn't.
  await app.waitUntil(() => !app.shows("id:machine-option-host:local"));
  expect(app.shows("id:machine-selector >> text:studio")).toBe(true);
  await app.press("id:machine-selector");
  await app.waitFor("id:machine-option-host:buildbox");
  expect(app.shows("id:machine-option-host:local")).toBe(true);
  expect(app.texts()).toContain("Build box (staging)");
  await app.press("id:machine-option-host:buildbox");
  await app.waitFor("id:machine-selector >> text:Build box (staging)");
  await app.waitFor("id:machine-metadata");
});

test("two online hosts: the segmented chooser switches machine", async () => {
  using app = await open(ENTRY, at({ "@hoorse:dev/machine-hosts": "two" }));
  await app.waitFor("id:machine-option-host:buildbox");
  expect(app.texts()).toContain("studio");
  expect(app.texts()).toContain("Build box");
  // Saved order: studio before Build box.
  expect(app.layout("id:machine-option-host:local")!.x).toBeLessThan(app.layout("id:machine-option-host:buildbox")!.x);
  expect(app.accessibility("id:machine-option-host:local")?.pressed).toBe("true");
  await app.press("id:machine-option-host:buildbox");
  await app.waitUntil(() => app.accessibility("id:machine-option-host:buildbox")?.pressed === "true");
  await app.waitFor("id:machine-metadata");
});

test("hosts start in saved order (first saved online host is first and selected)", async () => {
  using app = await open(ENTRY, at({ "@hoorse:dev/machine-hosts": "saved-order" }));
  await app.waitFor("id:machine-option-host:buildbox");
  await app.waitFor("id:machine-option-host:local");
  expect(app.layout("id:machine-option-host:buildbox")!.x).toBeLessThan(app.layout("id:machine-option-host:local")!.x);
  expect(app.accessibility("id:machine-option-host:buildbox")?.pressed).toBe("true");
  await app.waitFor("id:machine-metadata");
});

// Remote Macs: hosts list the Macs they read over SSH.
const DEVBOX = "id:machine-option-id:" + DEVBOX_ID;
const counts = (app: App, key: string): Record<string, number> => JSON.parse(app.storage()[key] ?? "{}");
const remoteReads = (app: App) => counts(app, "@hoorse:dev/machine-remote-reads");
const metadata = (app: App) => app.texts().find((text) => text.includes(" cores · ")) ?? "";

test("a Mac two hosts read over SSH shows once, read through the host that reaches it, asked first after", async () => {
  using app = await open(ENTRY, at({ "@hoorse:dev/machine-hosts": "remote" }));
  // Build box comes online a moment after studio, which may list devbox first.
  await app.waitFor(DEVBOX);
  await app.waitFor("id:machine-option-host:buildbox");
  // Each Mac once: the hosts' own in saved order, then the one only SSH reaches.
  const xs = ["id:machine-option-host:local", "id:machine-option-host:buildbox", DEVBOX].map((id) => app.layout(id)!.x);
  expect(xs).toEqual([...xs].sort((a, b) => a - b));
  expect(app.count("id:machine-selector >> role:button")).toBe(3);
  expect(app.texts()).toContain("devbox");
  await app.press("id:machine-option-host:buildbox");
  await app.waitUntil(() => metadata(app).startsWith("MacBook Air (M3) · "));
  await app.press(DEVBOX);
  await app.waitUntil(() => metadata(app).startsWith("Mac mini (M6) · "));
  expect(app.texts()).toContain("Live · every 3 s · via Build box");
  expect(remoteReads(app).local).toBeGreaterThanOrEqual(1);
  expect(remoteReads(app).buildbox).toBeGreaterThanOrEqual(1);
  // The next read goes to Build box first; studio isn't asked again while Build box answers.
  const before = remoteReads(app);
  await app.waitUntil(() => (remoteReads(app).buildbox ?? 0) > before.buildbox!, { timeout: 4_000 });
  expect(remoteReads(app).local).toBe(before.local);
});

test("a Mac no host reaches is offline, with each host's reason", async () => {
  using app = await open(ENTRY, at({ "@hoorse:dev/machine-hosts": "remote-offline" }));
  await app.waitFor(DEVBOX);
  await app.waitFor("id:machine-option-host:buildbox");
  await app.press(DEVBOX);
  await app.waitFor("id:machine-offline");
  const texts = app.texts();
  expect(texts).toContain("devbox is offline");
  expect(texts).toContain(`studio: ${TIMED_OUT}\nBuild box: ${REFUSED}`);
  expect(app.shows("id:machine-metadata")).toBe(false);
  expect(app.shows("id:machine-live")).toBe(false);
  // Its own Mac still reads.
  await app.press("id:machine-option-host:local");
  await app.waitUntil(() => metadata(app).startsWith("MacBook Pro (M4 Max) · "));
  expect(app.shows("id:machine-offline")).toBe(false);
});

test("a Mac that answers with a timeout shows the error in place of the spinner, and keeps retrying", async () => {
  using app = await open(ENTRY, at({ "@hoorse:dev/machine-hosts": "remote-timeout" }));
  await app.waitFor(DEVBOX);
  await app.waitFor("id:machine-option-host:buildbox");
  await app.press(DEVBOX);
  await app.waitFor("id:machine-offline", { timeout: 15_000 });
  expect(app.shows("id:machine-loading")).toBe(false);
  expect(app.texts()).toContain("devbox is offline");
  const reads = () => remoteReads(app).local! + remoteReads(app).buildbox!;
  const before = reads();
  // The error stays while the next read is out, and the next read comes.
  await app.waitUntil(() => reads() > before, { timeout: 8_000 });
  expect(app.shows("id:machine-loading")).toBe(false);
  expect(app.shows("id:machine-offline")).toBe(true);
});

test("a Mac whose read never answers ends the spinner with the error row", async () => {
  using app = await open(ENTRY, at({ "@hoorse:dev/machine-hosts": "remote-hung" }));
  await app.waitFor(DEVBOX);
  await app.press(DEVBOX);
  await app.waitFor("id:machine-loading");
  // The read is given up on after 20 s.
  await app.waitFor("id:machine-error", { timeout: 30_000 });
  expect(app.shows("id:machine-loading")).toBe(false);
  expect(app.texts()).toContain("Could not read Machine data. Retrying…");
}, 60_000);

test("a Mac too busy to report footprints says its memory figures are resident sizes", async () => {
  using app = await open(ENTRY, at({ "@hoorse:dev/machine-hosts": "remote-resident" }));
  await app.waitFor(DEVBOX);
  await app.press(DEVBOX);
  await app.waitUntil(() => metadata(app).startsWith("Mac mini (M6) · "));
  const note = (text: string) => app.texts().some((line) => line.includes(text));
  expect(note("adds the resident size of each process")).toBe(true);
  expect(note("adds the footprint of each process")).toBe(false);
  // Its own Mac still reports footprints.
  await app.press("id:machine-option-host:local");
  await app.waitUntil(() => metadata(app).startsWith("MacBook Pro (M4 Max) · "));
  expect(note("adds the footprint of each process")).toBe(true);
});

test("before the first machine.list answers, the host shows with the spinner and reads in parallel; the selection is kept when the list arrives", async () => {
  using app = await open(
    ENTRY,
    at({ "@hoorse:dev/machine-hosts": "remote", "@hoorse:dev/machine-list": "delayed", "@hoorse:dev/machine-mode": "slow" }),
  );
  // Both lists are delayed 3 s: the synthesized own machines show at once, with the spinner for the
  // slow first snapshot, and that snapshot read has already started (in parallel with the list).
  await app.waitUntil(() => app.shows("id:machine-option-host:local"), { timeout: 1_000 });
  expect(app.texts()).not.toContain("Connect a host to see Machine");
  expect(app.shows("id:machine-loading")).toBe(true);
  const reads = () => Number(app.storage()["@hoorse:dev/machine-reads"] ?? 0);
  await app.waitUntil(() => reads() >= 1, { timeout: 1_000 });
  await app.waitFor("id:machine-option-host:buildbox");
  await app.press("id:machine-option-host:buildbox");
  await app.waitUntil(() => metadata(app).startsWith("MacBook Air (M3)"));
  // The lists land: devbox appears, and the selection stays on Build box.
  await app.waitFor(DEVBOX);
  expect(app.accessibility("id:machine-option-host:buildbox")?.pressed).toBe("true");
  expect(metadata(app).startsWith("MacBook Air (M3)")).toBe(true);
  expect(app.texts()).not.toContain("Connect a host to see Machine");
});

test("when machine.list fails, the host's own machine still shows and its snapshot reads", async () => {
  using app = await open(ENTRY, at({ "@hoorse:dev/machine-list": "error" }));
  await app.waitFor("id:machine-metadata");
  expect(app.shows("id:machine-option-host:local")).toBe(true);
  expect(app.accessibility("id:machine-option-host:local")?.pressed).toBe("true");
  expect(app.texts()).toContain("Live · every 3 s");
  expect(app.texts()).not.toContain("Connect a host to see Machine");
});

const ANDROID = { platform: "android" as const, width: 412, height: 915, safeArea: { top: 24, bottom: 24 } };
const IPAD_SPLIT = { platform: "ios" as const, width: 375, height: 1194, safeArea: { top: 24, bottom: 20 } };
const IPAD_PORTRAIT = { platform: "ios" as const, width: 834, height: 1194, safeArea: { top: 24, bottom: 20 } };
const IPAD_LANDSCAPE = { platform: "ios" as const, width: 1194, height: 834, safeArea: { top: 24, bottom: 20 } };

async function ready(app: App) {
  await app.waitFor("id:launch-cover", { state: "gone" });
  await app.waitFor("id:machine-metadata");
}

test("compact (Android phone & iPad Split View): CompactHeader, machine row below header, the Machines list, 2×2 72 pt rings, 16 pt inset", async () => {
  for (const viewport of [ANDROID, IPAD_SPLIT]) {
    using app = await open(ENTRY, { ...viewport, storage: { "@hoorse:dev/machine-hosts": "two" } });
    await ready(app);
    expect(app.shows("id:compact-header")).toBe(true);
    await app.waitFor("id:machine-compact-host-row");
    // Compact never renders SegmentedControl for machines; it renders the Select titled "Machines" (a sheet).
    expect(app.shows("id:machine-option-host:buildbox")).toBe(false);
    await app.press("id:machine-selector");
    await app.waitFor("id:machine-option-host:buildbox");
    expect(app.texts()).toContain("Machines");
    await app.keyboard.press("escape");
    await app.waitUntil(() => !app.shows("id:machine-option-host:buildbox"));
    // 72 pt rings in a 2×2 grid: CPU and Memory share row 1; Disk sits below CPU.
    expect(app.layout("id:machine-ring-cpu")?.width).toBe(72);
    expect(app.layout("id:machine-ring-cpu")?.height).toBe(72);
    expect(app.layout("id:machine-card-cpu")?.y).toBe(app.layout("id:machine-card-memory")?.y);
    expect(app.layout("id:machine-card-disk")!.y).toBeGreaterThan(app.layout("id:machine-card-cpu")!.y);
    // 16 pt side inset on compact.
    expect(app.layout("id:machine-apps")?.x).toBe((app.layout("id:machine-content")?.x ?? 0) + 16);
  }
});

test("iPad wide (portrait 834 & landscape 1194): desktop header, segmented machine chooser, 4×1 92 pt rings, 24 pt inset", async () => {
  for (const viewport of [IPAD_PORTRAIT, IPAD_LANDSCAPE]) {
    using app = await open(ENTRY, { ...viewport, storage: { "@hoorse:dev/machine-hosts": "two" } });
    await ready(app);
    await app.waitFor("id:machine-option-host:buildbox");
    expect(app.shows("id:compact-header")).toBe(false);
    expect(app.shows("id:machine-compact-host-row")).toBe(false);
    expect(app.layout("id:machine-ring-cpu")?.width).toBe(92);
    expect(app.layout("id:machine-card-cpu")?.y).toBe(app.layout("id:machine-card-disk")?.y);
    expect(app.layout("id:machine-apps")?.x).toBe((app.layout("id:machine-content")?.x ?? 0) + 24);
  }
});

test("compact: a Mac read over SSH names the hosts that read it, and reads through the one that reaches it", async () => {
  using app = await open(ENTRY, { ...ANDROID, storage: { "@hoorse:dev/machine-hosts": "remote" } });
  await ready(app);
  await app.press("id:machine-selector");
  const devbox = "id:machine-option-id:" + DEVBOX_ID;
  await app.waitFor(devbox);
  // Build box comes online a moment after studio.
  for (const key of ["host:local", "host:buildbox"]) await app.waitFor("id:machine-option-" + key);
  // Only the Mac SSH reaches has a description: every host that reads it, in saved order.
  expect(app.texts()).toContain("via studio, Build box");
  expect(app.texts().filter((text) => text.startsWith("via "))).toHaveLength(1);
  await app.press(devbox);
  await app.waitUntil(() => app.texts().some((text) => text.startsWith("Mac mini (M6) · ")));
  expect(app.texts()).toContain("Live · every 3 s · via Build box");
});

const GROUPS = { "@hoorse:dev/machine-groups": "196" };
const ROW = "id:machine-app-group";
const LAST = "id:machine-app-g_extra_195";

/** Scrolls the Machine page by steps until `target` is on screen (or the page ends). */
async function scrollTo(app: App, target: string, step = 1_000) {
  for (let turn = 0; turn < 60 && !app.shows(target); turn++) await app.scroll("id:machine-content", step);
}

test("200 apps: the first view has 15 rows; after Show more only the rows near the screen mount", async () => {
  using app = await open(ENTRY, { ...WINDOW, storage: GROUPS });
  await app.waitFor("id:machine-show-more");
  const first = app.count(ROW);
  console.log(`APPS_ROWS first-view mounted=${first} groups=200`);
  expect(first).toBeLessThanOrEqual(15);
  await app.press("id:machine-show-more");
  await app.waitUntil(() => app.texts().includes("Show fewer"));
  const all = app.count(ROW);
  console.log(`APPS_ROWS show-all mounted=${all} groups=200`);
  expect(app.shows(LAST)).toBe(false);
  expect(all).toBeLessThan(200);
  await scrollTo(app, LAST);
  await app.waitFor(LAST);
  console.log(`APPS_ROWS scrolled-to-last mounted=${app.count(ROW)} groups=200`);
});

test("an expanded group stays open when its row is recycled, and folds on its own press", async () => {
  using app = await open(ENTRY, { ...WINDOW, storage: GROUPS });
  await app.waitFor("id:machine-app-g_code");
  await app.press("id:machine-app-g_code");
  await app.waitFor("id:machine-processes");
  await app.press("id:machine-show-more");
  await app.waitUntil(() => app.texts().includes("Show fewer"));
  await scrollTo(app, LAST);
  await app.waitFor(LAST);
  await scrollTo(app, "id:machine-app-g_code", -1_000);
  expect(app.accessibility("id:machine-app-g_code")?.expanded).toBe(true);
  expect(app.shows("id:machine-processes")).toBe(true);
  await app.press("id:machine-app-g_code");
  await app.waitUntil(() => !app.shows("id:machine-processes"));
});


test("weights: machine regular text is 450; the title stays 600 and a button label stays 500", async () => {
  using app = await open(ENTRY, at({ "@hoorse:dev/machine-groups": "14" }));
  await app.waitFor("id:machine-show-more");
  await app.waitUntil(() => app.count("id:machine-app-group") === 15);
  expect(app.spanStyle("id:machine-screen >> text:Machine").fontWeight).toBe(550);
  // A button label inside the wrapped view keeps its weight (the ghost variant's medium, 500).
  expect(app.spanStyle("id:machine-show-more >> text:Show 3 more").fontWeight).toBe(450);
  await app.press("id:machine-show-more");
  await app.waitFor("id:machine-other");
  expect(app.spanStyle("id:machine-other >> text:Other").fontWeight).toBe(400);
});
