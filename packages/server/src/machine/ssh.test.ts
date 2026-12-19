import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { REMOTE_SCRIPT } from "./ssh.js";

// Runs REMOTE_SCRIPT in a local bash with a stand-in for top, as a Mac runs it over SSH.
const scratch = mkdtempSync(join(tmpdir(), "machine-ssh-"));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

function fakeTop(name: string, body: string): string {
  const path = join(scratch, name);
  writeFileSync(path, `#!/bin/sh\necho $$ > "${path}.pid"\n${body}\n`, { mode: 0o755 });
  return path;
}

async function run(top: string, requests: number) {
  const child = Bun.spawn(["/bin/bash", "--noprofile", "--norc", "-s"], {
    stdin: "pipe",
    stdout: "pipe",
    stderr: "ignore",
  });
  await child.stdin.write(REMOTE_SCRIPT.replace("/usr/bin/top", top));
  let output = "";
  void (async () => {
    for await (const chunk of child.stdout) output += new TextDecoder().decode(chunk);
  })();
  const answers: { text: string; ms: number }[] = [];
  for (let index = 0; index < requests; index++) {
    const started = performance.now();
    output = "";
    await child.stdin.write("sample\n");
    await child.stdin.flush();
    while (!output.includes("@@end\n")) await Bun.sleep(10);
    answers.push({ text: output, ms: performance.now() - started });
  }
  await child.stdin.end();
  await child.exited;
  return answers;
}

const alive = (path: string) => {
  try {
    process.kill(Number(readFileSync(path + ".pid", "utf8")), 0);
    return true;
  } catch {
    return false;
  }
};
const leftovers = () =>
  readdirSync(process.env.TMPDIR ?? tmpdir()).filter((name) => name.startsWith("hoorse."));
const topSection = (text: string) => text.slice(text.indexOf("@@top\n") + 6, text.indexOf("@@end"));

test.skipIf(process.platform !== "darwin")(
  "a top that takes too long is stopped: the sample answers with an empty top section, the next ones skip it, nothing is left running",
  async () => {
    const before = leftovers().length;
    const top = fakeTop("slow-top", "sleep 60; echo '    1 99M'");
    const [first, second] = await run(top, 2);
    expect(first.text).toContain("@@ps\n");
    expect(topSection(first.text).trim()).toBe("");
    // The cap is four seconds of the shell's clock; the old script waited for top however long it took.
    expect(first.ms).toBeLessThan(6000);
    expect(topSection(second.text).trim()).toBe("");
    expect(second.ms).toBeLessThan(1500);
    await Bun.sleep(300);
    expect(alive(top)).toBe(false);
    expect(leftovers().length).toBe(before);
  },
  20_000,
);

test.skipIf(process.platform !== "darwin")(
  "a top that finishes in time gives its lines and leaves no file",
  async () => {
    const before = leftovers().length;
    const top = fakeTop("quick-top", "echo 'PID    MEM'; echo '578    153M'");
    const [answer] = await run(top, 1);
    expect(topSection(answer.text)).toBe("PID    MEM\n578    153M\n");
    expect(answer.ms).toBeLessThan(3000);
    expect(leftovers().length).toBe(before);
  },
  20_000,
);
