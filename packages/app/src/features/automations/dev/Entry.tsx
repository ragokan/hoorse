// Dev entry for the Automations feature: the shell over the fixture Core with the ext fixtures (three
// automations on "studio", an offline "Build box").
//   nsh build src/features/automations/dev/Entry.tsx -o .nsh/automations-out
//   nsh test src/features/automations/dev/automations.test.tsx
// Storage "@hoorse:dev/automations-route": the route to open (default { kind: "automations" }), e.g.
//   { kind: "host-automations", hostId, sessionId?, status? } for a session's automations on its host.
// Storage "@hoorse:dev/automations-grants": "read-only" drops `automation.manage`; "no-write" drops `session.write`.
// Storage "@hoorse:dev/automations-updates": the bodies of the automation updates (PATCH) the app sent, as a JSON array.
// Storage "@hoorse:dev/automations-data": "empty" starts with no automations; "archived" points the
//   standup automation at the archived fixture session; "detail-error" refuses the first detail read; "event" turns
//   the standup automation into an MCP event watch; "update-error" refuses automation updates.
// Storage "@hoorse:dev/automations-hosts": "one" leaves out the offline host; "reconnects" lets the host
//   filter's retry on opening bring it online (by default it stays down).
// Storage "@hoorse:dev/automations-pool-resume": "on" adds an automatic Claude resume of "Add jittered
//   retries to the webhook dispatcher" (`aut_fx_pool_resume`) and keeps that session's resume read as its
//   screen does (`host.poolResume(id)`): its rows go to Storage "@hoorse:dev/automations-pool-resume-rows",
//   and each read of them counts in "@hoorse:dev/automations-pool-resume-reads".
// Storage "@hoorse:dev/automations-detail": counts the standup automation's detail reads and its session's
//   reads ("@hoorse:dev/automations-detail-reads", "...-session-reads") and does one thing after the first
//   detail read, noted in "@hoorse:dev/automations-detail-step": "churn" brings Build box online (another
//   host's connection changes), "reconnect" takes the local host offline and back, "offline-error" refuses
//   that read and takes the local host offline, "slow-retry" refuses it and holds the later reads for 800 ms.
// The current route is written to Storage "@hoorse:dev/automations-route-now" (JSON).
import { cleanup, effect, mount, Storage, untracked } from "nsh";
import { POOL_RESUME_NAME, POOL_RESUME_PROMPT } from "@hoorse/protocol/pool-resume";
import { navigate, HoorseApp, route, type Route } from "../../../app";
import { useCore, type Core } from "../../../core";
import type { AutomationInfo } from "../../../core/ext";
import { createFixtureCore, fixtureIds, fixtureLink, fixtureTransport } from "../../../core/fixtures";
import { extFixture, withExtFixtures } from "../../../core/ext/fixtures";
import { registerAutomationsFeature } from "..";

export const ROUTE_KEY = "@hoorse:dev/automations-route";
export const GRANTS_KEY = "@hoorse:dev/automations-grants";
export const DATA_KEY = "@hoorse:dev/automations-data";
export const HOSTS_KEY = "@hoorse:dev/automations-hosts";
export const UPDATES_KEY = "@hoorse:dev/automations-updates";
export const ROUTE_NOW_KEY = "@hoorse:dev/automations-route-now";
export const POOL_RESUME_KEY = "@hoorse:dev/automations-pool-resume";
export const POOL_RESUME_ROWS_KEY = "@hoorse:dev/automations-pool-resume-rows";
export const POOL_RESUME_READS_KEY = "@hoorse:dev/automations-pool-resume-reads";
export const DETAIL_KEY = "@hoorse:dev/automations-detail";
export const DETAIL_READS_KEY = "@hoorse:dev/automations-detail-reads";
export const SESSION_READS_KEY = "@hoorse:dev/automations-session-reads";
export const DETAIL_STEP_KEY = "@hoorse:dev/automations-detail-step";

registerAutomationsFeature();

function DevRouter(props: { target: Route }) {
  let done = false;
  effect(() => {
    if (done || route().kind === "startup") return;
    done = true;
    untracked(() => navigate(props.target));
  });
  effect(() => {
    const now = route();
    if (done) void Storage.setItem(ROUTE_NOW_KEY, JSON.stringify(now));
  });
  return null;
}

/** The session's automatic Claude resumes, read as its screen keeps them. */
function PoolResumeWatch() {
  const read = useCore().host("local")!.poolResume(fixtureIds.working);
  cleanup(read.retain());
  effect(() => void Storage.setItem(POOL_RESUME_ROWS_KEY, String(read.rows().length)));
  return null;
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** Counts the standup's detail reads and its session's, and does one thing to the hosts after the first detail read. */
function probeDetail(core: Core, mode: string) {
  const note = (step: string) => void Storage.setItem(DETAIL_STEP_KEY, step);
  let details = 0;
  let sessions = 0;
  fixtureTransport(core).addRoute(async (call, next) => {
    if (call.method !== "GET") return undefined;
    if (call.path === `/api/session/${fixtureIds.working}`) {
      void Storage.setItem(SESSION_READS_KEY, String(++sessions));
      return undefined;
    }
    if (call.path !== "/api/experimental/automation/aut_fx_standup") return undefined;
    const read = ++details;
    void Storage.setItem(DETAIL_READS_KEY, String(read));
    const refused = read === 1 && (mode === "offline-error" || mode === "slow-retry");
    if (mode === "slow-retry" && read > 1) await sleep(800);
    const answer = refused ? { status: 500, headers: {}, body: { encoding: "json" as const, data: { message: "Could not read details" } } } : await next();
    if (read === 1) {
      if (mode === "churn")
        setTimeout(() => {
          fixtureLink(core, "buildbox").setStatus("online");
          note("churned");
        }, 200);
      if (mode === "reconnect") {
        setTimeout(() => fixtureLink(core).setStatus("offline"), 200);
        setTimeout(() => {
          fixtureLink(core).setStatus("online");
          note("reconnected");
        }, 400);
      }
      if (mode === "offline-error")
        setTimeout(() => {
          fixtureLink(core).setStatus("offline");
          note("offline");
        }, 200);
    }
    return answer;
  });
}

/** An automatic Claude resume of the working session, as the plugin schedules it. */
function poolResumeAutomation(directory: string): AutomationInfo {
  const now = Date.now();
  return {
    id: "aut_fx_pool_resume",
    name: POOL_RESUME_NAME,
    projectID: "prj_aurora",
    sessionID: fixtureIds.working,
    directory,
    trigger: { type: "at", at: new Date(now + 3_600_000).toISOString(), tz: "UTC" },
    tz: "UTC",
    action: { type: "prompt", prompt: POOL_RESUME_PROMPT, to: { session: fixtureIds.working } },
    status: "active",
    nextDueAt: now + 3_600_000,
    runCount: 0,
    time: { created: now - 60_000, updated: now - 60_000 },
  };
}

void Promise.all([
  Storage.getItem(ROUTE_KEY),
  Storage.getItem(GRANTS_KEY),
  Storage.getItem(DATA_KEY),
  Storage.getItem(HOSTS_KEY),
  Storage.getItem(POOL_RESUME_KEY),
  Storage.getItem(DETAIL_KEY),
])
  .catch(() => [null, null, null, null, null, null] as const)
  .then(([rawRoute, grants, data, hosts, poolResume, detail]) => {
    let target: Route = { kind: "automations" };
    try {
      if (rawRoute) target = JSON.parse(rawRoute) as Route;
    } catch {
      // keep the default
    }
    const core = createFixtureCore({ offlineHost: hosts !== "one" });
    // Build box is down: opening the host filter retries offline hosts, and the fixture link would connect on a
    // retry.
    if (hosts !== "one" && hosts !== "reconnects") fixtureLink(core, "buildbox").retry = () => {};
    if (detail) probeDetail(core, detail);
    const updates: unknown[] = [];
    fixtureTransport(core).addRoute(async (call) => {
      if (call.method !== "PATCH" || !call.path.startsWith("/api/experimental/automation/")) return undefined;
      updates.push(call.body);
      void Storage.setItem(UPDATES_KEY, JSON.stringify(updates));
      if (data !== "update-error") return undefined;
      return { status: 400, headers: {}, body: { encoding: "json" as const, data: { message: "Invalid timeout: soon. Use a positive duration like \"10 minutes\", or omit for no limit." } } };
    });
    withExtFixtures(core);
    const fixture = extFixture(core);
    if (grants === "read-only") fixture.daemon.grants.set(fixture.daemon.grants().filter((grant) => grant !== "automation.manage"));
    if (grants === "no-write") fixture.daemon.grants.set(fixture.daemon.grants().filter((grant) => grant !== "session.write"));
    if (data === "event")
      fixture.automations = fixture.automations.map((automation) =>
        automation.id === "aut_fx_standup" ? { ...automation, trigger: { type: "event", server: "forge", event: "merge" } } : automation,
      );
    if (data === "empty") fixture.automations = [];
    if (data === "detail-error") {
      let refused = false;
      const answer = fixture.automation.bind(fixture);
      fixture.automation = (call) => {
        if (!refused && call.method === "GET" && call.path === "/api/experimental/automation/aut_fx_standup") {
          refused = true;
          return { status: 500, headers: {}, body: { encoding: "json", data: { message: "Could not read details" } } };
        }
        return answer(call);
      };
    }
    if (data === "archived")
      fixture.automations = fixture.automations.map((automation) =>
        automation.id === "aut_fx_standup" && automation.action.type === "prompt"
          ? { ...automation, action: { ...automation.action, to: { session: fixtureIds.archived } } }
          : automation,
      );
    // Every automation list read counts in Storage "@hoorse:dev/automations-list-reads".
    let listReads = 0;
    const answerList = fixture.automation.bind(fixture);
    fixture.automation = (call) => {
      if (call.method === "GET" && call.path === "/api/experimental/automation") void Storage.setItem("@hoorse:dev/automations-list-reads", String(++listReads));
      return answerList(call);
    };
    if (poolResume === "on") {
      const standup = fixture.automations.find((automation) => automation.id === "aut_fx_standup");
      fixture.automations = [poolResumeAutomation(standup?.directory ?? ""), ...fixture.automations];
      let reads = 0;
      const answer = fixture.automation.bind(fixture);
      fixture.automation = (call) => {
        if (call.method === "GET" && call.path === "/api/experimental/automation" && call.query?.sessionID === fixtureIds.working)
          void Storage.setItem(POOL_RESUME_READS_KEY, String(++reads));
        return answer(call);
      };
    }
    mount(() => (
      <HoorseApp core={core}>
        <DevRouter target={target} />
        <If when={poolResume === "on"}>
          <PoolResumeWatch />
        </If>
      </HoorseApp>
    ));
  });
