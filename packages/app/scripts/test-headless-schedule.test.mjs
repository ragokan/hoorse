// The sweep's scheduling rules (scripts/test-headless-schedule.mjs).
//   node --test packages/app/scripts/test-headless-schedule.test.mjs   (run from packages/app)
import assert from "node:assert/strict";
import { test } from "node:test";
import { cargoTargetFor, cpuMeter, governor, longestFirst, splitLight, withoutPrefixes } from "./test-headless-schedule.mjs";

test("files run longest first; an unmeasured file weighs as much as the longest and ties sort by name", () => {
  const seconds = { "a.test.ts": 1, "b.test.ts": 30, "c.test.ts": 5, "d.test.ts": 9 };
  const files = ["a.test.ts", "newer.test.ts", "b.test.ts", "c.test.ts", "d.test.ts", "new.test.ts"];
  assert.deepEqual(longestFirst(files, seconds), [
    "b.test.ts",
    "new.test.ts",
    "newer.test.ts",
    "d.test.ts",
    "c.test.ts",
    "a.test.ts",
  ]);
});

test("the files of a moment leave the governed batch, and an unmeasured one does not", () => {
  const seconds = { "a.test.ts": 0.1, "b.test.ts": 30, "c.test.ts": 3, "d.test.ts": 3.1 };
  assert.deepEqual(splitLight(["a.test.ts", "b.test.ts", "c.test.ts", "d.test.ts", "new.test.ts"], seconds), {
    light: ["a.test.ts", "c.test.ts"],
    heavy: ["b.test.ts", "d.test.ts", "new.test.ts"],
  });
});

test("without any measurement every file weighs the same and the order is by name", () => {
  assert.deepEqual(longestFirst(["b", "a", "c"], {}), ["a", "b", "c"]);
});

function fakeCpu(script) {
  // script: [idle, busy] tick counts added per sample, one core.
  let step = 0;
  let idle = 0;
  let busy = 0;
  let at = 0;
  const meter = cpuMeter({
    read: () => [{ times: { user: busy, nice: 0, sys: 0, idle, irq: 0 } }],
    now: () => at,
    windowMs: 2000,
  });
  return {
    meter,
    tick(ms = 500) {
      const [i, b] = script[Math.min(step++, script.length - 1)];
      idle += i;
      busy += b;
      at += ms;
      meter.sample();
    },
  };
}

test("the CPU meter reports the busy share of the window and forgets older samples", () => {
  const cpu = fakeCpu([[0, 0], [75, 25], [75, 25], [75, 25], [75, 25], [0, 100], [0, 100], [0, 100], [0, 100]]);
  cpu.tick();
  assert.equal(cpu.meter.busy(), 0, "one sample says nothing");
  for (let i = 0; i < 4; i++) cpu.tick();
  assert.ok(Math.abs(cpu.meter.busy() - 0.25) < 1e-9);
  for (let i = 0; i < 4; i++) cpu.tick();
  assert.ok(cpu.meter.busy() > 0.99, "a 2 s window of a saturated core is fully busy");
});

test("the governor keeps a floor of files running, then follows the CPU and a ramp", () => {
  let at = 0;
  let busy = 0.9;
  const gate = governor({ cap: 6, target: 0.8, floor: 2, rampMs: 400, busy: () => busy, now: () => at });
  // Under the floor a file starts whatever the CPU says, with no ramp.
  assert.equal(gate.mayStart(0), true);
  assert.equal(gate.mayStart(1), true);
  // Above it a busy machine holds the next file back.
  assert.equal(gate.mayStart(2), false);
  busy = 0.5;
  at = 100;
  // The CPU has room, but the last start was 100 ms ago.
  assert.equal(gate.mayStart(2), false);
  at = 500;
  assert.equal(gate.mayStart(2), true);
  at = 600;
  assert.equal(gate.mayStart(3), false, "ramp: the file started at 500 ms has not shown its CPU yet");
  at = 1000;
  assert.equal(gate.mayStart(3), true);
  // The cap wins over an idle machine.
  at = 5000;
  assert.equal(gate.mayStart(6), false);
  assert.equal(gate.mayStart(5), true);
});

test("a cap below the floor is the width", () => {
  const gate = governor({ cap: 1, floor: 2, busy: () => 1, now: () => 0 });
  assert.equal(gate.mayStart(0), true);
  assert.equal(gate.mayStart(1), false);
});

test("native/harness builds in a target of its own, the app's files in the shared one", () => {
  const env = { CARGO_TARGET_DIR: "/t/key" };
  assert.equal(cargoTargetFor("native/harness/crypto.test.ts", env), "/t/key/harness");
  assert.equal(cargoTargetFor("src/app/back.test.tsx", env), "/t/key");
  // Without a shared target NSH keeps each workspace's own.
  assert.equal(cargoTargetFor("native/harness/crypto.test.ts", {}), undefined);
});

test("files under an excluded prefix are left out; no prefix leaves them all", () => {
  const files = ["native/harness/crypto.test.ts", "src/app/back.test.tsx", "native/harness-x/a.test.ts", "App.test.tsx"];
  assert.deepEqual(withoutPrefixes(files, "native/harness/"), ["src/app/back.test.tsx", "native/harness-x/a.test.ts", "App.test.tsx"]);
  assert.deepEqual(withoutPrefixes(files, " native/harness/ , App.test.tsx,"), ["src/app/back.test.tsx", "native/harness-x/a.test.ts"]);
  assert.deepEqual(withoutPrefixes(files), files);
  assert.deepEqual(withoutPrefixes(files, ""), files);
});
