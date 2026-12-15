#!/usr/bin/env node
// Checks the pointer cursors of the controls: no NSH API reads a cursor, but `nsh test --trace` prints every view's style,
// with its `cursor`, and its props, with its test id or accessibility label. This runs test files that drive fixture
// apps, reads that output and checks the cursor of each test id (docs/design.md 13.1).
//
//   node scripts/check-cursors.mjs [suite ...]        (default: all; suites: ui, ui-android, sidebar, composer, settings, history)
//   node scripts/check-cursors.mjs --dump <test file>  every test id the file's apps show, with its cursor
//
// A test file opens one app (opening another reuses view ids, which the trace's flat last-wins map cannot tell apart).
// `Pointer` is the hand, `Auto` the platform's own cursor (the arrow on buttons, the I-beam over an Input), `ColResize` a
// splitter's resize cursor.
import { spawnSync } from "node:child_process";

const P = "Pointer";
const A = "Auto";

/**
 * Each suite: a test file and what its test ids (or `label:<accessibility label>`) show at the end. The app a test opens
 * starts again as it settles (the trace shows more than one `── open(...)`), so the whole output is read in order and the
 * last style of a view stands.
 */
const SUITES = {
  ui: {
    file: "src/ui/controls/dev/cursor.test.tsx",
    expect: {
      pressable: A, "pressable-disabled": A,
      button: A, "button-disabled": A, "button-loading": A,
      "icon-button": A, "icon-button-disabled": A,
      // Send: the composer's DiscButton is the one control in src/ui that keeps the hand.
      disc: P, "disc-disabled": A,
      "segment-a": A, "segment-b": A, "segment-c-disabled": A,
      "tab-one": A, "tab-two": A, "tab-one-close": A,
      switch: A, "switch-disabled": A,
      radio: A, "radio-disabled": A,
      "search-clear": A,
      "menu-trigger": A, "menu-item": A, "menu-item-disabled": A, submenu: A,
      "select-option-a": A, "select-option-b": A,
      "dialog-close": A, "bg:133": A, "panel-backdrop": A,
    },
  },
  "ui-android": {
    file: "src/ui/controls/dev/cursor.android.test.tsx",
    expect: { pressable: A, button: A, "icon-button": A, "segment-a": A, "tab-one": A, switch: A, "menu-item": A },
  },
  sidebar: {
    file: "src/features/sidebar/dev/cursor.test.tsx",
    expect: {
      "sidebar-new-agent": A, "sidebar-history": A, "sidebar-search": A, "sidebar-automations": A, "sidebar-machine": A, "sidebar-add-project": A, "sidebar-hosts-trigger": A, "sidebar-settings": A, "sidebar-session-row-ses_fx_idle": A, "sidebar-session-kebab-ses_fx_idle": A, "sidebar-usage": A,
      "sidebar-frame": A, "sidebar-scroll": A,
    },
  },
  composer: {
    file: "src/features/composer/dev/cursor.test.tsx",
    expect: {
      "message-input-attach-button": A, "message-input-attach-image": A, "message-input-attach-file": A,
      // Send and Stop keep the hand; the editor's Input keeps its native I-beam (Auto, no cursor class over it).
      "message-input-send-button": P, "message-input-stop-button": P, "label:Message input": A,
      "combined-model-selector": A, "composer-mcp-pill": A,
      "context-window-meter": A, "message-input": A,
      // NSH's ResizablePanelGroup keeps the resize cursor on its handles.
      "label:Resize sidebar": "ColResize", "label:Resize side panel": "ColResize",
    },
  },
  settings: {
    file: "src/features/settings/dev/cursor.test.tsx",
    expect: {
      "settings-back-to-workspace": A, "settings-section-appearance": A, "settings-host-picker": A, "settings-host-section-models": A,
      "settings-screen": A,
    },
  },
  history: {
    file: "src/features/history/dev/cursor.test.tsx",
    expect: {
      "sidebar-history": A, "session-ses_fx_archived": A, "history-checkbox-ses_fx_archived": A, "history-delete-ses_fx_archived": A, "history-menu-ses_fx_archived": A, "sessions-host-filter-trigger": A,
      "sessions-content": A,
    },
  },
};

/** What one app's trace section says: its test ids, accessibility labels and the cursor in force on each (its own, else its nearest ancestor's). */
function read(output) {
  const testIds = new Map();
  const labels = new Map();
  const cursors = new Map();
  const parents = new Map();
  const byColor = new Map(); // a view with no test id (the dialog's backdrop, `bg:<RGBA as a number>`): the cursor of the last one of that fill
  for (const line of output.split("\n")) {
    let m = line.match(/^\s*Insert \{ parent: (\d+), child: (\d+),/);
    if (m) parents.set(m[2], m[1]);
    m = line.match(/ViewProps \{ id: (\d+),/);
    if (m) {
      const t = line.match(/test_id: Some\("([^"]*)"\)/);
      if (t) testIds.set(t[1], m[1]);
      const l = line.match(/label: Some\("([^"]*)"\)/);
      if (l) labels.set(l[1], m[1]);
    }
    m = line.match(/ViewStyle \{ id: (\d+),/);
    if (m) {
      const c = line.match(/ cursor: ([A-Za-z]+)/);
      if (c) cursors.set(m[1], c[1]);
      const bg = line.match(/background_color: Color\((\d+)\)/);
      if (bg) byColor.set(`bg:${bg[1]}`, c ? c[1] : A);
    }
  }
  const effective = (id) => {
    for (let at = id; at !== undefined; at = parents.get(at)) {
      const c = cursors.get(at);
      if (c !== undefined && c !== A) return c === "Default" ? A : c; // an explicit arrow ends the search too
    }
    return A;
  };
  return { testIds, labels, byColor, effective };
}

function trace(file) {
  const run = spawnSync("nsh", ["test", "-j", "1", "--trace", file], { encoding: "utf8", maxBuffer: 1 << 30 });
  const out = run.stdout + run.stderr;
  return { status: run.status, out };
}

if (process.argv[2] === "--dump") {
  const { status, out } = trace(process.argv[3]);
  const { testIds, labels, effective } = read(out);
  for (const [testId, id] of testIds) console.log(`${testId}: ${effective(id)}`);
  for (const [label, id] of labels) console.log(`label:${label}: ${effective(id)}`);
  process.exit(status ?? 1);
}

const wanted = process.argv.slice(2);
const names = wanted.length ? wanted : Object.keys(SUITES);
let failed = 0;

for (const name of names) {
  const suite = SUITES[name];
  if (!suite) {
    console.error(`unknown suite ${name}`);
    process.exit(2);
  }
  const { status, out } = trace(suite.file);
  if (status !== 0) {
    console.error(out.split("\n").filter((l) => /✗|error|Error/.test(l)).slice(0, 20).join("\n"));
    console.error(`${name}: the test failed (exit ${status})`);
    failed++;
    continue;
  }
  {
    const { testIds, labels, byColor, effective } = read(out);
    for (const [key, want] of Object.entries(suite.expect)) {
      let got;
      if (key.startsWith("bg:")) got = byColor.get(key);
      else if (key.startsWith("label:")) {
        const id = labels.get(key.slice("label:".length));
        if (id !== undefined) got = effective(id);
      } else if (testIds.has(key)) got = effective(testIds.get(key));
      if (got === undefined) {
        console.log(`FAIL ${name} ${key}: not in the trace`);
        failed++;
        continue;
      }
      const ok = got === want;
      if (!ok) failed++;
      console.log(`${ok ? "ok  " : "FAIL"} ${name} ${key}: ${got}${ok ? "" : ` (want ${want})`}`);
    }
  }
}
console.log(failed ? `${failed} cursor check(s) failed` : "all cursor checks passed");
process.exit(failed ? 1 : 0);
