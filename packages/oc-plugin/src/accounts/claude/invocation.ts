import { claudeEnvironment } from "cc-proxy/control";
import { stripMarkers } from "./marker";

/** Above every Claude model's output maximum, so Claude Code applies the model's own. */
const UTILITY_OUTPUT_TOKENS = 128_000;

/** Arguments passed to the standalone cc-proxy launcher. */
export function proxyInvocation(
  argv: readonly string[],
  initialize: string,
  source: NodeJS.ProcessEnv,
) {
  const clean = stripMarkers(argv, initialize);
  const args = ["run"];
  const route = clean.routing;
  if (route) {
    args.push("--session", route.sessionID);
    if (route.parentID) args.push("--parent", route.parentID);
    if (route.forkOf) args.push("--fork-of", route.forkOf);
  }
  const utility = route?.utility || clean.argv.includes("--no-session-persistence");
  if (route && utility) args.push("--utility");
  args.push("--", ...clean.argv);
  // No home: the proxy picks one. cc-proxy's filter drops CC_PROXY_HOME, which this pool needs.
  const env = claudeEnvironment(null, source);
  const home = source.OPENCODE_IMPROVED_CC_PROXY_ROOT || source.CC_PROXY_HOME;
  if (home !== undefined) env.CC_PROXY_HOME = home;
  delete env.OPENCODE_IMPROVED_CC_PROXY_ROOT;
  // cc-proxy can also be a compiled Bun executable.
  delete env.BUN_BE_BUN;
  delete env.OPENCODE_IMPROVED_CC_PROXY_OPTIONS;
  delete env.OPENCODE_IMPROVED_CC_PROXY_WAIT_MS;
  // Claude Code stops a reply at 32 000 output tokens unless this is set, and a long session's
  // compaction summary outgrows that. OpenCode can't ask for more: with no configured output limit
  // it sends none, and a request is never raised above 32 000. Claude Code lowers a larger value
  // to the model's own maximum. Only one-shot calls (compaction, generate, title) get it; a
  // conversation keeps OpenCode's choice.
  if (utility) env.CLAUDE_CODE_MAX_OUTPUT_TOKENS ??= String(UTILITY_OUTPUT_TOKENS);
  return {
    argv: args,
    initialize: clean.initialize,
    env,
    sessionID: utility ? undefined : route?.sessionID,
  };
}
