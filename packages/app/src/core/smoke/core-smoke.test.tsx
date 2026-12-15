// Live smoke test of src/core against the local Hoorse daemon (read-only: lists folders and
// sessions, counts only). Run with `nsh test --target macos src/core/smoke/core-smoke.test.tsx`.
// Skips (passes with a note) when the daemon is not running.
import { expect, open, test } from "nsh/test";

test("lists folders and sessions from the local daemon (read-only)", async () => {
  const app = await open("./CoreSmoke.tsx", { network: "live", platform: "macos", width: 900, height: 300 });
  await app.waitFor("id:smoke-done", { timeout: 30_000 });
  const line = app.texts().find((text) => text.startsWith("SMOKE_")) ?? "";
  console.log(line);
  if (line.startsWith("SMOKE_SKIP")) return;
  expect(line).toMatch(/^SMOKE_OK /);
  const field = (name: string) => Number(new RegExp(`${name}=(\\d+)`).exec(line)?.[1] ?? NaN);
  expect(field("sessions")).toBeGreaterThanOrEqual(0);
  expect(field("folders")).toBeGreaterThanOrEqual(field("sessions") > 0 ? 1 : 0);
  expect(line).toMatch(/server=srv_/);
  // The local daemon is this machine's (its serverId matches the pid file's).
  expect(line).toMatch(/ local=yes /);
  // Files work through the real connection (list, find, watch).
  expect(line).toMatch(/ files=(none|list:\d+\/find:\d+\/watch:(ready|none)) /);
  // A reachable, synced host needs no callout.
  expect(line).toMatch(/ avail=ready /);
  expect(line).toMatch(/ usage=(none|[a-z]+:[^ ]+) /);
  // dirs: the daemon's home scan stops at 2 s, so the folder is sometimes not among the answers.
  expect(line).toMatch(/ composer=cmds:\d+\/skills:\d+\/fsfind:\d+\/dirs:(found|missing)\d+\/resolve:ok\/sid:ok\/auth:none /);
  // Git reads go through the typed service; failures show as error(…).
  expect(line).toMatch(/ git=info:(git|none)\/diff:(\d+|error\([^)]*\))\/oldq:(refused|accepted|error)\/gone:yes /);
}, 60_000);