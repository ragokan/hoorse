import { claudeEnvironment } from "cc-proxy/control";
import { stripMarkers } from "./marker";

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
  return {
    argv: args,
    initialize: clean.initialize,
    env,
    sessionID: utility ? undefined : route?.sessionID,
  };
}
