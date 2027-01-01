// P5 flicker sweep, the session screen: the model picker and the slash completions.
// Frame by frame on a manual clock (flicker-sweep-kit.ts, src/testing/frame-sweep.ts).
//   nsh test src/features/session/dev/flicker-sweep.composer.test.tsx
import { expect, test } from "nsh/test";
import { findFlickers, recorder, type SweepProbe } from "../../../testing/frame-sweep";
import { warmUp } from "../../../testing/warm-up";
import { ENTRY, MAC, openSwept, report } from "./flicker-sweep-kit";

await warmUp(ENTRY, MAC);

const PICKER_HEADINGS = ["openai", "anthropic", "opendesign"].map((p) => "id:model-picker-provider-" + p);

test("composer: the model picker opens, its search is typed and cleared; the headings never blank and the composer holds", async () => {
  const app = await openSwept();
  const probe: SweepProbe = {
    counts: { providerHeadings: () => PICKER_HEADINGS.filter((id) => app.count(id) > 0).length },
    anchors: { composer: "id:session-composer", header: "id:session-header", picker: "id:model-picker" },
  };
  const rec = recorder(app, probe);
  rec.mark();
  rec.phase("settle", true);
  await rec.run(5);
  rec.phase("open picker", false);
  await app.press("id:combined-model-selector");
  await rec.run(30);
  rec.phase("picker settled", true);
  await rec.run(10);
  rec.phase("type claude", false);
  await app.type("label:Search models", "claude");
  await rec.run(30);
  rec.phase("clear search", false);
  await app.clear("label:Search models");
  await rec.run(30);
  const flickers = findFlickers(rec.frames, probe, rec.phases);
  report("composer model picker", rec.frames, flickers);
  expect(flickers).toEqual([]);
  app.dispose();
}, 240_000);

test("composer: the slash completions typed, refined and cleared; the option rows do not blank while the list narrows", async () => {
  const app = await openSwept();
  const options = ["review", "frontend-design", "init", "btw"].map((o) => "id:composer-autocomplete-option-" + o);
  const probe: SweepProbe = {
    counts: { options: () => options.filter((id) => app.count(id) > 0).length },
    anchors: { composer: "id:session-composer", list: "id:composer-autocomplete-list" },
  };
  const rec = recorder(app, probe);
  rec.mark();
  rec.phase("settle", true);
  await rec.run(5);
  rec.phase("type /", false);
  await app.type("id:message-input", "/");
  await rec.run(60);
  rec.phase("refine /re", false);
  await app.type("id:message-input", "re");
  await rec.run(60);
  rec.phase("clear", false);
  await app.clear("id:message-input");
  await rec.run(60);
  rec.phase("settled", true);
  await rec.run(10);
  const flickers = findFlickers(rec.frames, probe, rec.phases);
  console.log("SWEEP " + JSON.stringify({ scenario: "composer slash completions", frames: rec.frames.length, flickers, optionsPerFrame: rec.frames.map((f) => f.counts.options).join("") }));
  expect(flickers).toEqual([]);
  app.dispose();
}, 180_000);
