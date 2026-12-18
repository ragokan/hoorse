// The fake Trustme daemon for Settings' dev entry and tests: the RPCs Settings calls, with invented people. A provider
// key is accepted and forgotten: no reply and no recorded call carries it.
import { FakeCallError } from "../../../core/fixtures";

type Row = Record<string, unknown>;
const obj = (value: unknown): Row => (value && typeof value === "object" ? (value as Row) : {});

export interface FakeSettingsOptions {
  /** The folder of the caller's archived agent (Alex's; Robin has none). */
  archivedDirectory: string;
  /** The agents that use the Google account, as `trustme.google.list` reports them. */
  usedBy: { directory: string; name: string; gmail: boolean; calendar: boolean }[];
}

export function fakeSettingsDaemon(me: "alex" | "robin", options: FakeSettingsOptions) {
  const people: { id: string; name: string; avatar?: string }[] = [
    { id: "alex", name: "Alex" },
    { id: "sam", name: "Sam" },
    { id: "robin", name: "Robin" },
  ];
  const providers: { id: string; configured: boolean; needsKey: boolean; costsMoney: boolean; lastTest?: { ok: boolean; at: number; error?: string } }[] = [
    { id: "google", configured: true, needsKey: true, costsMoney: false, lastTest: { ok: true, at: Date.now() - 3 * 3_600_000 } },
    // As on the host: the gateway has its address and needs no key.
    { id: "aigateway", configured: true, needsKey: false, costsMoney: true },
  ];
  let connection: Row | null =
    me === "robin" ? null : { email: "alex@example.test", services: ["gmail", "calendar"], connectedAt: Date.now() - 30 * 86_400_000, status: "connected" };
  let archived: Row[] =
    me === "robin" ? [] : [{ directory: options.archivedDirectory, name: "Tax Prep 2025", icon: { color: "olive" }, archivedAt: Date.now() - 3 * 86_400_000 }];
  // What the daemon was asked, without any secret: a key is recorded as the provider it was for.
  const calls: { method: string; input?: unknown }[] = [];

  async function handle(method: string, input: unknown): Promise<unknown> {
    const args = obj(input);
    switch (method) {
      case "trustme.people.list":
        return { me, people: people.map((person) => ({ ...person })) };
      case "trustme.people.update": {
        const person = people.find((entry) => entry.id === me)!;
        if (typeof args.name === "string") person.name = args.name;
        if (args.avatar === null) delete person.avatar;
        else if (typeof args.avatar === "string") person.avatar = args.avatar;
        calls.push({ method, input: { name: args.name, avatar: args.avatar === null ? null : typeof args.avatar === "string" ? "picture" : undefined } });
        return { ok: true };
      }
      case "trustme.providers.list":
        return { providers: providers.map((provider) => ({ ...provider })) };
      case "trustme.provider.update": {
        const provider = providers.find((entry) => entry.id === args.id);
        if (!provider) throw new FakeCallError(404, { message: "That provider is not on this host." });
        if (!provider.needsKey) throw new FakeCallError(400, { message: "AI Gateway needs no key: it holds the provider keys on this host" });
        if (typeof args.apiKey !== "string" || args.apiKey === "") throw new FakeCallError(400, { message: "Enter a key." });
        provider.configured = true;
        delete provider.lastTest;
        calls.push({ method, input: { id: provider.id } });
        return { provider: { id: provider.id, configured: true, needsKey: provider.needsKey, costsMoney: provider.costsMoney } };
      }
      case "trustme.provider.test": {
        const provider = providers.find((entry) => entry.id === args.id);
        if (!provider) throw new FakeCallError(404, { message: "That provider is not on this host." });
        calls.push({ method, input: { id: provider.id } });
        const result = provider.id === "google" ? { ok: true } : { ok: false, error: "The deployment was not found." };
        provider.lastTest = { ...result, at: Date.now() };
        return result;
      }
      case "trustme.google.list":
        return { connection, usedBy: options.usedBy.map((use) => ({ ...use })) };
      case "trustme.google.connect":
        calls.push({ method });
        return { url: "https://accounts.example.test/consent" };
      case "trustme.google.disconnect":
        calls.push({ method });
        connection = null;
        return { ok: true };
      case "trustme.agents.archived":
        return { agents: archived.map((agent) => ({ ...agent })) };
      case "trustme.agent.archive": {
        calls.push({ method, input: { archived: args.archived } });
        if (args.archived === false) archived = archived.filter((agent) => agent.directory !== args.directory);
        return { ok: true };
      }
      case "trustme.agents.list":
        return { agents: [] };
      default:
        return undefined;
    }
  }
  return { handle, calls };
}