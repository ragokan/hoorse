// Dev entry for the household's app (household.ts) over the fixture Core: the sidebar, the Dashboard, the chats and their
// requests. Test runs resolve #trustme to off.ts, so this entry registers the Trustme runtime
// itself.
// Storage "@hoorse:dev/trustme-household": the scenario. "@hoorse:dev/trustme-replies": the answers the host was sent, as JSON.
// "@hoorse:dev/trustme-unread": "1" makes every read of a request's message fail until "reads" says otherwise; "@hoorse:dev/trustme-reads"
// counts those reads by message, as JSON.
import { host, mount, platform, Storage } from "nsh";
import { HoorseApp } from "../../../app";
import { createFixtureCore, fixtureTransport, type FakeLink } from "../../../core/fixtures";
import { withExtFixtures } from "../../../core/ext/fixtures";
import { registerFeatures } from "../../../features";
import { registerTrustme, registerTrustmeSidebar } from "../../agents/runtime";
import { householdAgents, installHousehold, MY_ADDRESS, folderOf, SESSIONS, type HouseholdScenario } from "./household";

const SCENARIO_KEY = "@hoorse:dev/trustme-household";
const REPLIES_KEY = "@hoorse:dev/trustme-replies";
const UNREAD_KEY = "@hoorse:dev/trustme-unread";
const READS_KEY = "@hoorse:dev/trustme-reads";

function start(scenario: HouseholdScenario, unread: boolean): void {
  void Storage.setItem("harness.platform", platform.os);
  const now = Date.now();
  const core = createFixtureCore({ autoReply: false, streamDelayMs: 1, offlineHost: false, now });
  const transport = fixtureTransport(core);
  installHousehold(transport, now, scenario);
  const automations = withExtFixtures(core).get("local")!.automations;
  // Three schedules: one coming, one paused, one that ran this morning.
  const plans = [
    { name: "Morning mail", agent: "post", output: "Three need you, nine can wait." },
    { name: "Plan the week’s dinners", agent: "kitchen", output: "" },
    { name: "Water the plants", agent: "garden", output: "" },
  ];
  automations.splice(plans.length);
  for (const [index, plan] of plans.entries()) {
    const row = automations[index];
    if (!row) continue;
    const { lastRunAt: _ran, lastOutput: _output, lastOutcome: _outcome, ...rest } = row;
    automations[index] = {
      ...rest,
      name: plan.name,
      directory: folderOf(plan.agent),
      status: "active",
      nextDueAt: now + (index + 1) * 5 * 60 * 60_000,
      ...(plan.output ? { lastRunAt: now - 60_000, lastOutcome: "fired" as const, lastOutput: plan.output } : {}),
    };
  }
  const agents = householdAgents(now, scenario);
  const card = (agent: string, id: string, kind: string, title: string, size: string, props: Record<string, unknown>, ago: number) => ({ directory: folderOf(agent), id, kind, title, size, props, updatedAt: now - ago * 60_000 });
  const cards =
    scenario === "one"
      ? []
      : [
          card("kitchen", "tonight", "note", "Tonight", "wide", { value: "Lentil soup at 19:30. Sam cooks. Take the bread out at seven." }, 41),
          card("post", "mail", "number", "Unread mail", "small", { label: "Unread mail", value: 12, delta: "-3", trend: "down", upIsGood: false, spark: [18, 16, 15, 15, 12] }, 20),
          card("house", "chores", "number", "Chores done", "small", { label: "Chores done", value: "8 of 10", progress: 80, caption: "This week" }, 240),
          card("house", "spend", "chart", "Spending in December", "wide", { variant: "hbar", data: [{ label: "Rent", value: 1200 }, { label: "Groceries", value: 430 }, { label: "Fun", value: 180 }, { label: "Transport", value: 120 }] }, 120),
        ];
  transport.addRpcHandler(async (method, input) => {
    switch (method) {
      case "trustme.people.list":
        return { output: { payload: { me: "alex", people: [{ id: "alex", name: "Alex" }, { id: "sam", name: "Sam" }, { id: "noor", name: "Noor" }] } } };
      case "trustme.agents.list":
        return { output: { payload: { agents } } };
      case "trustme.agent.main":
        return { output: { payload: { sessionId: agents.find((agent) => agent.directory === input?.directory)?.mainSessionId ?? SESSIONS.garden } } };
      case "trustme.agent.read":
        return { output: { payload: { ok: true } } };
      case "trustme.cards.list":
        return { output: { cards } };
      case "trustme.google.list":
        return { output: { payload: { connection: { email: MY_ADDRESS, services: ["gmail", "calendar"], connectedAt: now, status: "connected" }, usedBy: [] } } };
      default:
        return undefined;
    }
  });
  // Every answer the host is sent, in order; "answer-elsewhere" plays another device's answer to a request.
  const replies: unknown[] = [];
  const local = core.host("local")!;
  const api = local.api;
  const record = (reply: unknown) => {
    replies.push(reply);
    void Storage.setItem(REPLIES_KEY, JSON.stringify(replies));
  };
  const replyPermission = api.replyPermission.bind(api);
  api.replyPermission = (sessionID, requestID, decision, message) => {
    record({ requestID, decision });
    return replyPermission(sessionID, requestID, decision, message);
  };
  const replyForm = api.replyForm.bind(api);
  api.replyForm = (form, answer) => {
    record({ formID: form.id, answer });
    return replyForm(form, answer);
  };
  host.on<{ type: string; data: Record<string, unknown> }>("emit", (event) => transport.emit(event.type, event.data));
  // The reads of a request's message: counted, and made to fail or to wait.
  const reads: Record<string, number> = {};
  let fail = unread;
  let held: Promise<void> | null = null;
  let release = () => {};
  const getMessage = api.getMessage.bind(api);
  api.getMessage = async (sessionID, messageID, signal) => {
    reads[messageID] = (reads[messageID] ?? 0) + 1;
    void Storage.setItem(READS_KEY, JSON.stringify(reads));
    const refused = fail;
    await held;
    if (refused) throw Object.assign(new Error("Host disconnected"), { code: "connection_lost" });
    return getMessage(sessionID, messageID, signal);
  };
  host.on<"fail" | "hold" | "answer">("reads", (mode) => {
    fail = mode === "fail";
    release();
    held = mode === "hold" ? new Promise((resolve) => (release = resolve)) : null;
  });
  host.on<"online" | "offline">("link", (status) => (local.link as FakeLink).setStatus(status));
  host.on<"resumed">("stream", (type) => transport.frame({ type }));
  // Another device answers while this one is away: the host says nothing about it.
  host.on<string>("answer-unseen", (id) => (transport.permissions = transport.permissions.filter((request) => request.id !== id)));

  registerFeatures(core);
  registerTrustme(core);
  registerTrustmeSidebar();
  mount(() => <HoorseApp core={core} />);
}

void Promise.all([Storage.getItem(SCENARIO_KEY), Storage.getItem(UNREAD_KEY)])
  .catch(() => [null, null])
  .then(([scenario, unread]) => start((scenario ?? "default") as HouseholdScenario, unread === "1"));