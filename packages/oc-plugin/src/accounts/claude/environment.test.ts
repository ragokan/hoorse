import { expect, test } from "bun:test";
import { claudeEnvironment, isClaudeAuthVariable } from "cc-proxy/control";

const authNames = [
  "ANTHROPIC_API_KEY",
  "ANTHROPIC_BASE_URL",
  "CLAUDE_CODE_OAUTH_TOKEN",
  "CLAUDE_CODE_API_KEY_HELPER",
  "CLAUDE_CODE_GATEWAY_TOKEN",
  "CLAUDE_CODE_HOST_AUTH_REFRESH",
  "CLAUDE_CODE_HOST_CREDS_FILE",
  "CLAUDE_CODE_SESSION_ACCESS_TOKEN",
  "CLAUDE_CODE_USE_BEDROCK",
  "CLAUDE_CODE_USE_GATEWAY",
  "CLAUDE_CODE_SKIP_VERTEX_AUTH",
  "AWS_ACCESS_KEY_ID",
  "AWS_PROFILE",
  "GOOGLE_APPLICATION_CREDENTIALS",
];
const keptNames = ["PATH", "HOME", "AWS_REGION", "CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC"];

test("the launcher filters cc-proxy's auth-variable denylist and sets no home", () => {
  const source = Object.fromEntries([...authNames, ...keptNames].map((name) => [name, "v"]));
  for (const name of authNames) expect(isClaudeAuthVariable(name)).toBe(true);
  for (const name of keptNames) expect(isClaudeAuthVariable(name)).toBe(false);
  expect(Object.keys(claudeEnvironment(null, source)).sort()).toEqual(keptNames.slice().sort());
});
