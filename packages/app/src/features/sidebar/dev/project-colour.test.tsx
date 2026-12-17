// Headless tests of project colours: one colour per project name across pinned and grouped rows, hosts and
// directories; the row menu's "Project colour…" picker, applied at once to every row and cleared by Default.
//   nsh test src/features/sidebar/dev/project-colour.test.tsx
import { type App, expect, open, test } from "nsh/test";
import { deriveIdentityColorName, IDENTITY_COLOR_NAMES, IDENTITY_FOREGROUND_DARK, toast } from "../../../ui";

const ENTRY = "./Entry.tsx";
const SCENARIO_KEY = "@hoorse:dev/sidebar-scenario";
const WINDOW = { platform: "macos" as const, width: 1200, height: 800, storage: { [SCENARIO_KEY]: "project-colour" } };

/** Rendair's Default (unpicked) colour: the name alone picks it. */
const RENDAIR_DEFAULT = `${IDENTITY_FOREGROUND_DARK[deriveIdentityColorName(JSON.stringify(["project", "rendair"]))]}ff`;
const VIOLET = `${IDENTITY_FOREGROUND_DARK.violet}ff`;
const ROWS = ["ses_pc_pinned", "ses_pc_done", "ses_pc_copy", "ses_pc_remote"];

const iconBg = (app: { viewStyle(selector: string): { backgroundColor?: string | null } | null | undefined }, id: string) =>
  app.viewStyle(`id:sidebar-row-project-icon-${id} >> id:project-icon-fallback`)?.backgroundColor;

/** Done starts collapsed: open it so the fixture's done row (ses_pc_done) is listed. */
async function openDone(app: App) {
  await app.waitFor("id:sidebar-status-group-done");
  await app.press("id:sidebar-status-group-done");
  await app.waitFor("id:sidebar-session-row-ses_pc_done");
}

/** Every colour row waits for: the open groups' rows, then Done's row. */
async function waitRows(app: App) {
  for (const id of ROWS) if (id !== "ses_pc_done") await app.waitFor(`id:sidebar-session-row-${id}`);
  await openDone(app);
}

/** Every swatch and the Default pill: the size, the row's columns and that the columns fill the row. */
function expectGrid(app: { layout(selector: string): { x: number; y: number; width: number; height: number } | null | undefined }, size: number, columns: number) {
  for (const name of IDENTITY_COLOR_NAMES) {
    expect(app.layout(`id:project-colour-${name}`)?.width).toBe(size);
    expect(app.layout(`id:project-colour-${name}`)?.height).toBe(size);
  }
  const firstRow = IDENTITY_COLOR_NAMES.slice(0, columns);
  const first = app.layout(`id:project-colour-${firstRow[0]}`)!;
  const last = app.layout(`id:project-colour-${firstRow[columns - 1]}`)!;
  for (const name of firstRow) expect(app.layout(`id:project-colour-${name}`)?.y).toBe(first.y);
  expect(app.layout(`id:project-colour-${IDENTITY_COLOR_NAMES[columns]}`)?.y).toBeGreaterThan(first.y);
  // justify-between: the gap grows past the 8 pt minimum to fill the content width.
  expect(last.x - first.x).toBeGreaterThan((columns - 1) * size + (columns - 1) * 8);
  expect(app.layout("id:project-colour-default")?.height).toBe(size);
}

test("touch: 44 pt swatches, 6 a row, filling the phone's 384 pt picker", async () => {
  const app = await open(ENTRY, { ...WINDOW, width: 384, height: 800 });
  try {
    const drawerOpen = () => (app.viewStyle("id:mobile-panel-agent-list")?.effectiveOpacity ?? 0) > 0.5;
    // This start (no saved route, a host, 384 pt wide) always reveals the drawer by itself, a frame after the startup route
    // commits (startShell, app/root.tsx); only when it comes varies. The menu button shows before then, and a press on it
    // would meet the revealed drawer's backdrop, so wait for the drawer instead of pressing.
    await app.waitUntil(drawerOpen, { timeout: 15_000 });
    await openDone(app);
    await app.press("id:sidebar-session-kebab-ses_pc_done");
    await app.waitFor("id:sidebar-workspace-menu-project-colour-ses_pc_done");
    await app.press("id:sidebar-workspace-menu-project-colour-ses_pc_done");
    await app.waitFor("id:project-colour-dialog");
    expectGrid(app, 44, 6);
    // The last swatch ends at the 24 pt content inset (384 - 24).
    expect(app.layout("id:project-colour-pink")!.x + 44).toBe(360);
  } finally {
    app.dispose();
  }
});

test("one project name draws one Default colour across pinned, grouped, two hosts and two directories", async () => {
  const app = await open(ENTRY, WINDOW);
  try {
    await waitRows(app);
    for (const id of ROWS) expect(iconBg(app, id)).toBe(RENDAIR_DEFAULT);
  } finally {
    app.dispose();
  }
});

test("Project colour… picks on every row at once, and Default clears it", async () => {
  const app = await open(ENTRY, WINDOW);
  try {
    await waitRows(app);
    await app.rightClick("id:sidebar-session-row-ses_pc_done");
    await app.waitFor("id:sidebar-workspace-menu-project-colour-ses_pc_done");
    await app.press("id:sidebar-workspace-menu-project-colour-ses_pc_done");
    await app.waitFor("id:project-colour-dialog");
    expect(app.texts()).toContain("Project colour");
    expect(app.texts()).toContain("Default");
    for (const color of IDENTITY_COLOR_NAMES) expect(app.shows(`id:project-colour-${color}`)).toBe(true);
    expect(app.accessibility("id:project-colour-default")?.selected).toBe(true);
    expectGrid(app, 28, 8);

    await app.press("id:project-colour-violet");
    await app.waitUntil(() => !app.shows("id:project-colour-dialog"));
    await app.waitUntil(() => ROWS.every((id) => iconBg(app, id) === VIOLET));

    // Reopening shows violet chosen; Default returns every row to the name-derived colour.
    await app.rightClick("id:sidebar-session-row-ses_pc_remote");
    await app.waitFor("id:sidebar-workspace-menu-project-colour-ses_pc_remote");
    await app.press("id:sidebar-workspace-menu-project-colour-ses_pc_remote");
    await app.waitFor("id:project-colour-dialog");
    expect(app.accessibility("id:project-colour-violet")?.selected).toBe(true);
    await app.press("id:project-colour-default");
    await app.waitUntil(() => !app.shows("id:project-colour-dialog"));
    await app.waitUntil(() => ROWS.every((id) => iconBg(app, id) === RENDAIR_DEFAULT));
  } finally {
    app.dispose();
  }
});

const PNG_A = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";
const PNG_B = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

/** A 1×1 PNG: the picker's handler returns bytes as they are in a headless run. */
function imageBytes(): Uint8Array {
  return Uint8Array.from(Buffer.from(PNG_A, "base64"));
}

function imageBytesB(): Uint8Array {
  return Uint8Array.from(Buffer.from(PNG_B, "base64"));
}

/** Distinct PNG bytes for a prefetch probe: a valid signature plus a marker byte (not used by other tests). */
function markedPng(marker: number): Uint8Array {
  return Uint8Array.from([...imageBytes(), marker]);
}

const decodeSource = (uri: string) => decodeURIComponent(uri.slice(uri.indexOf(",") + 1));

const imageShown = (app: { shows(selector: string): boolean }, id: string) =>
  app.shows(`id:sidebar-row-project-icon-${id} >> id:project-icon-image`);

test("Image… shows on every row, a colour clears it, and Default clears both", async () => {
  const app = await open(ENTRY, WINDOW);
  try {
    await waitRows(app);
    const openPicker = async (id: string) => {
      await app.rightClick(`id:sidebar-session-row-${id}`);
      await app.waitFor(`id:sidebar-workspace-menu-project-colour-${id}`);
      await app.press(`id:sidebar-workspace-menu-project-colour-${id}`);
      await app.waitFor("id:project-colour-dialog");
    };
    await openPicker("ses_pc_done");
    expect(app.shows("id:project-colour-image")).toBe(true);
    app.onPick(() => [{ name: "icon.png", type: "image/png", data: imageBytes() }]);
    await app.press("id:project-colour-image");
    await app.waitUntil(() => !app.shows("id:project-colour-dialog"));
    await app.waitUntil(() => ROWS.every((id) => imageShown(app, id)));
    expect(app.picks()[0]).toMatchObject({ kind: "images", maxDimension: 128 });

    // A colour switches every row back to the letter and clears the image.
    await openPicker("ses_pc_remote");
    await app.press("id:project-colour-violet");
    await app.waitUntil(() => !app.shows("id:project-colour-dialog"));
    await app.waitUntil(() => ROWS.every((id) => iconBg(app, id) === VIOLET && !imageShown(app, id)));

    // Default clears the colour too.
    await openPicker("ses_pc_pinned");
    app.onPick(() => [{ name: "icon.png", type: "image/png", data: imageBytes() }]);
    await app.press("id:project-colour-image");
    await app.waitUntil(() => ROWS.every((id) => imageShown(app, id)));
    await openPicker("ses_pc_done");
    await app.press("id:project-colour-default");
    await app.waitUntil(() => !app.shows("id:project-colour-dialog"));
    await app.waitUntil(() => ROWS.every((id) => !imageShown(app, id) && iconBg(app, id) === RENDAIR_DEFAULT));
  } finally {
    app.dispose();
  }
});

test("a second image pick replaces the first on every row", async () => {
  const prefetched: string[] = [];
  const app = await open(ENTRY, {
    ...WINDOW,
    modules: { nsh: { "Image.prefetch": (src: string) => { prefetched.push(src); return Promise.resolve(); } } },
  });
  try {
    await waitRows(app);
    const openPicker = async () => {
      await app.rightClick("id:sidebar-session-row-ses_pc_done");
      await app.waitFor("id:sidebar-workspace-menu-project-colour-ses_pc_done");
      await app.press("id:sidebar-workspace-menu-project-colour-ses_pc_done");
      await app.waitFor("id:project-colour-dialog");
    };
    const bytesA = markedPng(1);
    const bytesB = markedPng(2);
    const base64A = Buffer.from(bytesA).toString("base64");
    const base64B = Buffer.from(bytesB).toString("base64");
    await openPicker();
    app.onPick(() => [{ name: "a.png", type: "image/png", data: bytesA }]);
    await app.press("id:project-colour-image");
    await app.waitUntil(() => !app.shows("id:project-colour-dialog"));
    await app.waitUntil(() => ROWS.every((id) => imageShown(app, id)));
    await app.waitUntil(() => prefetched.some((uri) => decodeSource(uri).includes(base64A)));

    await openPicker();
    app.onPick(() => [{ name: "b.png", type: "image/png", data: bytesB }]);
    await app.press("id:project-colour-image");
    await app.waitUntil(() => !app.shows("id:project-colour-dialog"));
    await app.waitUntil(() => ROWS.every((id) => imageShown(app, id)));
    await app.waitUntil(() => prefetched.some((uri) => decodeSource(uri).includes(base64B)));
  } finally {
    app.dispose();
  }
});

test("a 60 KB source image is accepted under the 64 KB limit", async () => {
  const app = await open(ENTRY, WINDOW);
  try {
    await openDone(app);
    const big = new Uint8Array(60 * 1024);
    big.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    await app.rightClick("id:sidebar-session-row-ses_pc_done");
    await app.waitFor("id:sidebar-workspace-menu-project-colour-ses_pc_done");
    await app.press("id:sidebar-workspace-menu-project-colour-ses_pc_done");
    await app.waitFor("id:project-colour-dialog");
    app.onPick(() => [{ name: "large.png", type: "image/png", data: big }]);
    await app.press("id:project-colour-image");
    await app.waitUntil(() => !app.shows("id:project-colour-dialog"));
    await app.waitUntil(() => imageShown(app, "ses_pc_done"));
  } finally {
    app.dispose();
  }
});

test("the picker marks Image… selected after an image pick, not Default", async () => {
  const app = await open(ENTRY, WINDOW);
  try {
    await openDone(app);
    const openPicker = async () => {
      await app.rightClick("id:sidebar-session-row-ses_pc_done");
      await app.waitFor("id:sidebar-workspace-menu-project-colour-ses_pc_done");
      await app.press("id:sidebar-workspace-menu-project-colour-ses_pc_done");
      await app.waitFor("id:project-colour-dialog");
    };
    await openPicker();
    expect(app.accessibility("id:project-colour-default")?.selected).toBe(true);
    expect(app.accessibility("id:project-colour-image")?.selected).toBe(false);
    app.onPick(() => [{ name: "a.png", type: "image/png", data: imageBytes() }]);
    await app.press("id:project-colour-image");
    await app.waitUntil(() => !app.shows("id:project-colour-dialog"));
    await app.waitUntil(() => imageShown(app, "ses_pc_done"));

    await openPicker();
    expect(app.accessibility("id:project-colour-default")?.selected).toBe(false);
    expect(app.accessibility("id:project-colour-image")?.selected).toBe(true);
    await app.press("id:project-colour-violet");
    await app.waitUntil(() => !app.shows("id:project-colour-dialog"));
    await app.waitUntil(() => iconBg(app, "ses_pc_done") === VIOLET);

    await openPicker();
    expect(app.accessibility("id:project-colour-violet")?.selected).toBe(true);
    expect(app.accessibility("id:project-colour-image")?.selected).toBe(false);
  } finally {
    app.dispose();
  }
});

test("an oversized or invalid image shows an error and stores nothing", async () => {
  const app = await open(ENTRY, WINDOW);
  try {
    await openDone(app);
    const openPicker = async () => {
      await app.rightClick("id:sidebar-session-row-ses_pc_done");
      await app.waitFor("id:sidebar-workspace-menu-project-colour-ses_pc_done");
      await app.press("id:sidebar-workspace-menu-project-colour-ses_pc_done");
      await app.waitFor("id:project-colour-dialog");
    };
    await openPicker();
    app.onPick(() => [{ name: "big.png", type: "image/png", data: new Uint8Array(70 * 1024) }]);
    await app.press("id:project-colour-image");
    await app.waitUntil(() => app.texts().some((text) => text.includes("64 KB")));
    expect(imageShown(app, "ses_pc_done")).toBe(false);

    const dismissToast = async () => {
      toast.dismiss();
      await app.waitUntil(() => !app.texts().some((text) => text.includes("Pick a PNG, JPEG or WebP image.")));
    };
    app.onPick(() => [{ name: "notes.txt", type: "text/plain", data: new Uint8Array([1, 2, 3]) }]);
    await app.press("id:project-colour-image");
    await app.waitUntil(() => app.texts().some((text) => text.includes("Pick a PNG, JPEG or WebP image.")));
    await dismissToast();
    app.onPick(() => [{ name: "broken.png", type: "image/png", data: new Uint8Array([1, 2, 3]) }]);
    await app.press("id:project-colour-image");
    await app.waitUntil(() => app.texts().some((text) => text.includes("could not be read")));
    // SVG (even with a script) and XML are refused before wrapping, and store nothing.
    app.onPick(() => [{ name: "evil.svg", type: "image/svg+xml", data: new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>') }]);
    await app.press("id:project-colour-image");
    await app.waitUntil(() => app.texts().some((text) => text.includes("Pick a PNG, JPEG or WebP image.")));
    await dismissToast();
    app.onPick(() => [{ name: "icon.xml", type: "application/xml", data: new TextEncoder().encode('<?xml version="1.0"?><svg xmlns="http://www.w3.org/2000/svg"/>') }]);
    await app.press("id:project-colour-image");
    await app.waitUntil(() => app.texts().some((text) => text.includes("Pick a PNG, JPEG or WebP image.")));
    expect(imageShown(app, "ses_pc_done")).toBe(false);
    expect(iconBg(app, "ses_pc_done")).toBe(RENDAIR_DEFAULT);
  } finally {
    app.dispose();
  }
});

test("Mac: hovering a swatch rings it and shows its colour name; swatches carry their names for accessibility", async () => {
  const app = await open(ENTRY, WINDOW);
  try {
    await waitRows(app);
    await app.rightClick("id:sidebar-session-row-ses_pc_done");
    await app.waitFor("id:sidebar-workspace-menu-project-colour-ses_pc_done");
    await app.press("id:sidebar-workspace-menu-project-colour-ses_pc_done");
    await app.waitFor("id:project-colour-dialog");
    expect(app.accessibility("id:project-colour-pink")?.label).toBe("Pink");
    const disc = (app2: App) => app2.viewStyle("id:project-colour-pink-disc") as { borderColors?: string[] | null } | null | undefined;
    const rest = disc(app)?.borderColors?.[0];
    await app.hover("id:project-colour-pink");
    await app.waitFor("text:Pink");
    await app.waitUntil(() => disc(app)?.borderColors?.[0] !== rest && disc(app)?.borderColors?.[0] != null);
    // The ring is the foreground at 40% (alpha 0x66) over the disc's own 1 pt border.
    expect(disc(app)?.borderColors?.[0]).toBe("#e7e7e766");
  } finally {
    app.dispose();
  }
});

