import { afterAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Ticks } from "./ticks";

const root = mkdtempSync(join(tmpdir(), "trustme-ticks-"));
mkdirSync(join(root, "daemon", "ticks"), { recursive: true });
afterAll(() => rmSync(root, { recursive: true, force: true }));

const ticks = new Ticks(root);
const answer = { data: [{ type: "assistant", content: [{ type: "tool", id: "part" }] }] };
const ticked = {
  data: [{ ...answer.data[0], metadata: { trustme: { ticks: { part: { a: true } } } } }],
};
const fileOf = (id: string) => join(root, "daemon", "ticks", `${id}.json`);

test("a chat whose tick file is empty or cut off still reads, and takes the next tick", () => {
  for (const [id, text] of [
    ["ses_empty", ""],
    ["ses_cut", '{"part": {"a": tr'],
  ]) {
    writeFileSync(fileOf(id), text);
    expect(ticks.addTo(id, answer)).toEqual(answer);
    ticks.save({ sessionId: id, partId: "part", key: "a", checked: true });
    expect(ticks.addTo(id, answer)).toEqual(ticked);
  }
});

test("a chat's ticks stop at 256 KB, and the ones it has stay", () => {
  const save = (key: string) =>
    ticks.save({ sessionId: "ses_full", partId: "part", key, checked: true });
  save("a");
  expect(() => {
    for (let i = 0; i < 1000; i++) save(String(i).padStart(500, "k"));
  }).toThrow("too many ticks");
  expect(statSync(fileOf("ses_full")).size).toBeLessThanOrEqual(256 * 1024);
  expect(JSON.stringify(ticks.addTo("ses_full", answer))).toContain('"a":true');
});
