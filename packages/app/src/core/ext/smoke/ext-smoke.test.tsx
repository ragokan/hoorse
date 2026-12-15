// Live smoke test of src/core/ext against the local Hoorse daemon, read-only: every module's read
// path once (config, models, agents, MCP catalog and one folder's policy, the Claude pool,
// automations, a machine snapshot, problem logs, daemon and OpenCode service
// status, hidden projects). Run with
//   nsh test --target macos src/core/ext/smoke/ext-smoke.test.tsx
// Skips (passes with a note) when the daemon is not running.
import { expect, open, test } from "nsh/test";

test("reads every ext module from the local daemon (read-only)", async () => {
  const app = await open("./ExtSmoke.tsx", { network: "live", platform: "macos", width: 1400, height: 300 });
  await app.waitFor("id:smoke-done", { timeout: 120_000 });
  const line = app.texts().find((text) => text.startsWith("EXT_SMOKE_")) ?? "";
  console.log(line);
  if (line.startsWith("EXT_SMOKE_SKIP")) return;
  expect(line).toMatch(/^EXT_SMOKE_OK /);
  expect(line).toMatch(/server=srv_/);
  // The plugin and daemon reads every Settings page needs.
  expect(line).toMatch(/ config=agents:\d+\/mcp:\d+ /);
  expect(line).toMatch(/ models=\d+\/\d+ /);
  expect(line).toMatch(/ agents=\d+\/modes:\d+ /);
  expect(line).toMatch(/ mcp=\d+\/folder:(\d+|none) /);
  expect(line).toMatch(/ logs=\d+\/clients:\d+ /);
  expect(line).toMatch(/ daemon=pid:\d+ /);
  expect(line).toMatch(/ service=\d+\.\d+\.\d+ /);
  expect(line).toMatch(/ projects=\d+\/hidden:\d+$/);
  // These depend on the host's setup, but must not fail outright.
  expect(line).toMatch(/ claude=(\d+|unavailable\([a-z_]+\)) /);
  expect(line).toMatch(/ automations=(\d+|disabled) /);
  expect(line).toMatch(/ machine=(live:\d+|unsupported|error|offline) /);
}, 180_000);
