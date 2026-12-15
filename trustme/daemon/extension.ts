// Trustme's daemon extension (docs/trustme.md): the household's Access identities and signed-in devices, agent
// visibility in the OpenCode tunnel, the agents and devices RPCs, the author stamp on prompts and the web shell on the
// tunnel host.
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import type {
  DaemonExtension,
  DaemonExtensionContext,
} from "../../packages/server/src/server/extension";
import type { OpenCodeScope } from "../../packages/server/src/opencode/scope";
import { OWNER_PERMISSIONS } from "../../packages/server/src/server/authorization/index";
import { AccessCerts, verifyAccess } from "./access";
import { Activity, type ActivityBackend } from "./activity";
import { instanceProjects } from "./agent-project";
import { AgentSettings } from "./agent-settings";
import { AgentError, Agents, type AgentsBackend } from "./agents";
import { DEVICE_WS_PATH, REDEEM_PATH, serveRedeem } from "./device-http";
import { DEVICE_PRINCIPAL, DeviceError, Devices } from "./devices";
import { serveTunnelHttp } from "./http";
import { People, type Person } from "./people";

export const AGENTS_CHANGED_EVENT = "trustme.agents.changed";
const RPC_PREFIX = "/api/rpc/opencode-improved/trustme.";
const ACCESS_HEADER = "cf-access-jwt-assertion";
/** A signed-out device's own connection hears its answer before it closes. */
const SIGN_OUT_DELAY_MS = 250;

export interface TrustmeExtensionOptions {
  /** The instance root, e.g. ~/.trustme (people and agents under daemon/, the web shell under web/). */
  root: string;
  certs?: AccessCerts;
}

function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

/** The daemon's own OpenCode calls, made with its own authority (no scope). */
function backendFor(context: DaemonExtensionContext): AgentsBackend & ActivityBackend {
  const call = async (
    method: "GET" | "POST",
    path: string,
    body?: unknown,
    query?: Record<string, string>,
  ) => {
    const { payload } = await context.bridge.forward(OWNER_PERMISSIONS, {
      type: "opencode.call.request",
      requestId: randomUUID(),
      method,
      path,
      ...(query ? { query } : {}),
      ...(body === undefined ? {} : { body }),
    });
    return payload;
  };
  const failed = (payload: Awaited<ReturnType<typeof call>>) =>
    new Error(payload.error?.message ?? `OpenCode answered ${payload.status}`);
  const json = (payload: Awaited<ReturnType<typeof call>>) =>
    payload.body.encoding === "json" ? payload.body.data : undefined;
  // OpenCode answers a session as { data: session }.
  const sessionRow = (payload: Awaited<ReturnType<typeof call>>) => {
    const body = record(json(payload));
    return record(body?.data) ?? body;
  };
  const session = async (sessionID: string) => {
    const payload = await call("GET", `/api/session/${encodeURIComponent(sessionID)}`);
    if (payload.status === 404) return null;
    if (payload.error || payload.status !== 200) throw failed(payload);
    const row = sessionRow(payload);
    const directory = record(row?.location)?.directory;
    if (typeof directory !== "string") return null;
    const viewed = record(row?.time)?.viewed;
    return { directory, ...(typeof viewed === "number" ? { viewed } : {}) };
  };
  return {
    async projects() {
      const payload = await call("POST", "/api/rpc/opencode-improved/projects.list", {
        input: null,
      });
      const output = record(json(payload))?.output;
      if (!Array.isArray(output)) return [];
      return output.flatMap((row) => {
        const value = record(row);
        // opencode-improved names a project's folder `canonical`, as OpenCode does; older rows said `worktree`.
        const folder = value?.canonical ?? value?.worktree;
        if (!value || typeof folder !== "string") return [];
        const icon = record(value.icon);
        return [
          {
            worktree: folder,
            ...(typeof value.name === "string" ? { name: value.name } : {}),
            ...(icon
              ? {
                  icon: {
                    ...(typeof icon.override === "string" ? { override: icon.override } : {}),
                    ...(typeof icon.color === "string" ? { color: icon.color } : {}),
                  },
                }
              : {}),
          },
        ];
      });
    },
    async sessionFolder(sessionID) {
      return (await session(sessionID))?.directory ?? null;
    },
    session,
    async messages(sessionID, limit) {
      const payload = await call(
        "GET",
        `/api/session/${encodeURIComponent(sessionID)}/message`,
        undefined,
        { order: "desc", limit: String(limit) },
      );
      if (payload.status === 404) return [];
      if (payload.error || payload.status !== 200) throw failed(payload);
      const rows = record(json(payload))?.data;
      return Array.isArray(rows) ? rows : [];
    },
    async running() {
      const payload = await call("GET", "/api/session/active");
      if (payload.error || payload.status !== 200) throw failed(payload);
      return new Set(Object.keys(record(record(json(payload))?.data) ?? {}));
    },
    async pending(sessions) {
      const payload = await call("POST", "/api/rpc/opencode-improved/sessions.pending.list", {
        input: {
          sessions: sessions.map((entry) => ({
            id: entry.id,
            location: { directory: entry.directory },
          })),
        },
      });
      if (payload.error || payload.status !== 200) throw failed(payload);
      const output = record(record(json(payload))?.output);
      const sessionOf = (row: unknown) => record(row)?.sessionID;
      return [
        ...(Array.isArray(output?.permissions) ? output.permissions : []),
        ...(Array.isArray(output?.forms) ? output.forms : []),
      ]
        .map(sessionOf)
        .filter((id): id is string => typeof id === "string");
    },
    async createSession(directory, title) {
      const payload = await call("POST", "/api/session", { title, location: { directory } });
      const id = sessionRow(payload)?.id;
      if (payload.error || typeof id !== "string") throw failed(payload);
      return id;
    },
    changed() {
      context.bridge.publish({ type: AGENTS_CHANGED_EVENT, data: {} });
    },
  };
}

export function createTrustmeExtension(options: TrustmeExtensionOptions): DaemonExtension {
  const people = new People(join(options.root, "daemon", "people.json"));
  const devices = new Devices(options.root);
  const certs = options.certs ?? new AccessCerts();
  let context: DaemonExtensionContext | undefined;
  let agents: Agents | undefined;
  let backend: (AgentsBackend & ActivityBackend) | undefined;
  let activity: Activity | undefined;
  let stopEvents: (() => void) | undefined;
  let settings: AgentSettings | undefined;
  // Each session's latest author through this daemon: its turn's notifications go to them.
  const authors = new Map<string, string>();

  const identify = async (request: Request) => {
    const result = await verifyAccess(request.headers.get(ACCESS_HEADER), people, certs);
    if ("refused" in result)
      context?.logger.warn(
        { reason: result.refused },
        "Refused a tunnel request without a household identity",
      );
    return result;
  };

  /** The person behind a principal: a device's, else the household's rule (`owner` is the local person). */
  const personFor = (principalId: string): Person | undefined => {
    if (!principalId.startsWith(DEVICE_PRINCIPAL)) return people.forPrincipal(principalId);
    const device = devices.byId(principalId.slice(DEVICE_PRINCIPAL.length));
    return device ? people.byId(device.person) : undefined;
  };

  const deviceRpc = (person: Person, principalId: string, method: string, input: unknown) => {
    switch (method) {
      case "trustme.devices.pair":
        return devices.pair(person.id);
      case "trustme.devices.list": {
        const current = principalId.startsWith(DEVICE_PRINCIPAL)
          ? principalId.slice(DEVICE_PRINCIPAL.length)
          : undefined;
        return { devices: devices.list(person.id, current) };
      }
      case "trustme.devices.revoke": {
        const id = devices.revoke(person.id, input);
        setTimeout(() => context?.disconnect(DEVICE_PRINCIPAL + id), SIGN_OUT_DELAY_MS).unref?.();
        return { ok: true };
      }
      default:
        return undefined;
    }
  };

  const rpc = async (
    person: Person,
    principalId: string,
    method: string,
    input: unknown,
  ): Promise<unknown> => {
    const store = agents!;
    if (method.startsWith("trustme.devices.")) {
      const answer = deviceRpc(person, principalId, method, input);
      if (answer !== undefined) return answer;
    }
    switch (method) {
      case "trustme.agents.list":
        return { agents: await store.list(person) };
      case "trustme.people.list":
        return {
          me: person.id,
          people: people.current().people.map((candidate) => store.personView(candidate)),
        };
      case "trustme.agent.share":
        return { agent: await store.share(person, input) };
      case "trustme.agent.main":
        return { sessionId: await store.main(person, input) };
      case "trustme.agent.read":
        store.read(person, input);
        return { ok: true };
      case "trustme.agent.create":
        return await settings!.create(person, input);
      case "trustme.agent.settings":
        return settings!.settings(person, input);
      case "trustme.agent.update":
        return await settings!.update(person, input);
      case "trustme.agent.archive":
        return settings!.archive(person, input);
      case "trustme.agent.archived":
        return settings!.archived(person);
      default:
        throw new AgentError(`method not found: ${method}`);
    }
  };

  const scopeFor = (principalId: string): OpenCodeScope => {
    const person = () => {
      try {
        return personFor(principalId);
      } catch {
        return undefined;
      }
    };
    return {
      hiddenFolders: () => agents!.hiddenFor(person()),
      // A member's connection reaches their agents' folders and nothing else on the host.
      visibleFolders: () => agents!.visibleFor(person()),
      async answer(call) {
        if (call.method !== "POST" || !call.path.startsWith(RPC_PREFIX)) return undefined;
        const who = person();
        if (!who) return { status: 403, body: { error: "Not a household member" } };
        const method = "trustme." + call.path.slice(RPC_PREFIX.length);
        try {
          return {
            status: 200,
            body: { output: await rpc(who, principalId, method, record(call.body)?.input) },
          };
        } catch (error) {
          if (error instanceof AgentError || error instanceof DeviceError)
            return { status: 400, body: { error: error.message } };
          throw error;
        }
      },
      prompt(body, sessionID) {
        const who = person();
        if (!who) return body;
        authors.set(sessionID, who.id);
        // The daemon's stamp replaces anything the client sent: nobody writes as someone else.
        return {
          ...body,
          metadata: { ...record(body.metadata), trustme: { author: who.id } },
        };
      },
    };
  };

  return {
    start(started) {
      context = started;
      backend = backendFor(started);
      activity = new Activity({
        root: options.root,
        backend,
        mainSessions: () => agents!.mainSessions(),
        changed: () => backend!.changed(),
        log: (message) => started.logger.warn(message),
      });
      agents = new Agents(options.root, people, backend, activity);
      const seen = activity;
      stopEvents = started.bridge.observeEvents((event) => seen.observe(event));
      settings = new AgentSettings({
        root: options.root,
        people,
        projects: instanceProjects(options.root),
        changed: () => backend!.changed(),
        log: (message) => started.logger.warn(message),
      });
      people.current();
    },
    e2eePaths: [DEVICE_WS_PATH],
    async identify(request, encryptedHost) {
      // The device path takes a device token and nothing else, on every hostname: no Access, no daemon password.
      if (new URL(request.url).pathname === DEVICE_WS_PATH) return { extensionOnly: true };
      if (!encryptedHost) return undefined;
      const result = await identify(request);
      return "person" in result
        ? { principalId: result.person.id }
        : new Response("Forbidden", { status: 403 });
    },
    admitPassword(password) {
      const device = devices.authenticate(password);
      if (!device || !people.byId(device.person)) return undefined;
      return { principalId: DEVICE_PRINCIPAL + device.id };
    },
    async http(request, encryptedHost, peer) {
      if (new URL(request.url).pathname === REDEEM_PATH)
        return serveRedeem(request, { devices, peer });
      if (!encryptedHost || !context || !agents) return undefined;
      return serveTunnelHttp(request, {
        root: options.root,
        identify,
        agents,
        bootstrap: (person) => ({
          serverId: context!.serverId,
          e2eePublicKey: context!.e2eePublicKey ?? "",
          daemonVersion: context!.daemonVersion,
          me: agents!.personView(person),
        }),
      });
    },
    stop() {
      stopEvents?.();
      activity?.stop();
    },
    openCodeScope: scopeFor,
    async pushAudience(sessionID) {
      // A session OpenCode can't place now throws, and the notification waits for its next attempt.
      const folder = await backend!.sessionFolder(sessionID);
      const recipients = agents!.audience(folder, authors.get(sessionID));
      return (principalId) => {
        const person = personFor(principalId);
        return person !== undefined && recipients.has(person.id);
      };
    },
  };
}
