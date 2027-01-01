// Not a Claude fake: the OpenCode-service fixture for the pool auto-resume tests. It starts the
// isolated service (isolated.ts, which installs ./fake-claude.ts as `claude`) and swaps the
// cc-proxy stand-in script to refuse a launch or recover. Neither fake Claude in the repository
// is shared with `cc-proxy/testing`.
import { expect } from "bun:test";
import { rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { startIsolated, until } from "./isolated";
import { removeSessions, sharedPool } from "../../../test-utils/shared-fixture";
import type { OpenCodeConfig } from "../../../test-utils/opencode";
import { isRecord } from "../../shared/record";

export type Service = Awaited<ReturnType<typeof fixture>>;
export async function fixture(
  options: {
    duplicate?: boolean;
    fault?: string;
    authFeedback?: boolean | "async";
    config?: OpenCodeConfig;
    projectConfig?: boolean;
  } = {},
) {
  const service = await startIsolated({
    plain: true,
    config: options.config,
    env: {
      ...(options.duplicate ? { S1_DUPLICATE_RECOVERY_HOOK: "1" } : {}),
      ...(options.authFeedback
        ? { S1_AUTH_FEEDBACK: options.authFeedback === "async" ? "async" : "1" }
        : {}),
      ...(options.fault ? { S1_RECOVERY_FAULT: options.fault } : {}),
      ...(options.projectConfig
        ? { OPENCODE_DISABLE_PROJECT_CONFIG: "false", OPENCODE_CONFIG_PROJECT_DISABLE: "false" }
        : {}),
    },
  });
  const proxy = join(service.root, "proxy-bin/cc-proxy");
  const script = await Bun.file(proxy).text();
  await service.claudeReady();
  return {
    ...service,
    // Keep the getter live after a private restart.
    get client() {
      return service.client;
    },
    async fail(message = "All accounts are spent; retry in 3798 seconds", code = 75) {
      // A restarted OpenCode also runs a sessionless provider probe. Refuse only actual work;
      // the probe uses the normal fake proxy and must not increment the session's attempt log.
      await writeFile(
        proxy,
        `#!/bin/sh
if [ "$1" = run ] && [ "$2" = --session ]; then
  echo attempt >> '${service.root}/refusals'
  echo '${message}' >&2
  exit ${code}
fi
${script}`,
        { mode: 0o700 },
      );
    },
    async recover() {
      await writeFile(proxy, script, { mode: 0o700 });
    },
    create(parentID?: string) {
      return service.claudeSession({ title: "Scheduled pool recovery", parentID });
    },
  };
}
/**
 * `fixture()` on one service that a file's cases share (see sharedPool), for the cases that neither
 * restart it nor set an option. Each starts with no sessions, no refusal and a fresh Location, and
 * its `cleanup` hands the service back.
 */
export function sharedFixtures() {
  const shared = sharedPool<Service, never>({
    start: () => fixture(),
    close: (service) => service.cleanup(),
    async reset(service) {
      await service.recover();
      await rm(join(service.root, "refusals"), { force: true });
      await service.reset();
    },
    quiesce: (service) => removeSessions(service.client),
  });
  return async function sharedFixture(): Promise<Service> {
    const service = await shared();
    return {
      ...service,
      get client() {
        return service.client;
      },
      cleanup: () => shared.release(service),
    };
  };
}
export async function rows(
  service: Service,
  sessionID: string,
): Promise<
  {
    id: string;
    status: string;
    nextDueAt: number;
    name: string;
    action: { prompt: string };
    runCount: number;
  }[]
> {
  return (await service.call(`/api/experimental/automation?sessionID=${sessionID}`)).data;
}
export async function refuse(service: Service, sessionID: string) {
  await service.call(`/api/session/${sessionID}/prompt`, { text: "Finish the interrupted task." });
  await service.call(`/api/experimental/session/${sessionID}/wait`, {});
  expect((await service.call(`/api/session/${sessionID}`)).data.outcome).toBe("failed");
  // The failure hook saves the recovery row after the session reports its outcome.
  await until(async () => (await rows(service, sessionID)).length > 0);
  const list = await rows(service, sessionID);
  expect(list).toHaveLength(1);
  expect(list[0].status).toBe("active");
  return list[0];
}
/** Restarts the service and loads the plugin again in the fixture's Location. */
export async function reopen(service: Service, between?: Parameters<Service["restart"]>[0]) {
  await service.restart(between);
  await service.call(`/api/integration?location[directory]=${encodeURIComponent(service.root)}`);
}
export async function fireAfterRestart(service: Service, id: string) {
  // Only the stopped private fixture's database is clocked forward. Production has no short-delay knob.
  await reopen(service, (database) => {
    database.query("UPDATE automation SET next_due_at = ? WHERE id = ?").run(Date.now() + 1200, id);
  });
}

/** Calls the plugin in the fixture's Location. */
export async function call(
  service: Service,
  method: string,
  input: Record<string, string> = {},
  signal?: AbortSignal,
) {
  return (
    await service.client.rpc.call(
      { rpcID: "opencode-improved", method, input, location: { directory: service.root } },
      { signal },
    )
  ).output;
}
export function reconcile(service: Service, sessionID?: string) {
  return call(service, "claude.auto_resume.reconcile", sessionID ? { sessionID } : {});
}
function isState(value: unknown): value is { value: unknown; running: boolean; chain: unknown } {
  return (
    isRecord(value) && "value" in value && "chain" in value && typeof value.running === "boolean"
  );
}
export async function state(service: Service, sessionID: string) {
  const result = await call(service, "fixture.recovery_state", { sessionID });
  if (!isState(result)) throw new Error("Invalid recovery state");
  return result;
}
function isPointer(value: unknown): value is { held: boolean; admissionPending: boolean } {
  return (
    isRecord(value) &&
    typeof value.held === "boolean" &&
    typeof value.admissionPending === "boolean"
  );
}
export async function pointer(service: Service, sessionID: string) {
  const result = await call(service, "fixture.recovery_pointer", { sessionID });
  if (!isPointer(result)) throw new Error("Invalid recovery pointer");
  return result;
}

/** The native subagent reports a parent received for one child. */
export async function childNotices(service: Service, parentID: string, childID: string) {
  return (await service.client.session.context({ sessionID: parentID })).filter(
    (message) => message.metadata?.source === "subagent" && message.metadata?.childID === childID,
  );
}

/** Native Claude's wording for a cc-proxy pool refusal that carries a countdown. */
export const POOL_REFUSAL_429 = `API Error: 429 ${JSON.stringify({ type: "error", error: { type: "rate_limit_error", message: "cc-proxy: all accounts are spent; retry in 90 seconds" } })}`;
