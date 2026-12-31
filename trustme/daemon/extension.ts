// Trustme's daemon extension (docs/trustme.md): the household's Access identities and signed-in devices, agent
// visibility in the OpenCode tunnel, the agents, devices and Settings RPCs, the author stamp on prompts, and the web shell
// and Google's sign-in answer on the tunnel host.
import { join } from "node:path";
import type {
  DaemonExtension,
  DaemonExtensionContext,
} from "../../packages/server/src/server/extension";
import { OpenCodeFault } from "../../packages/server/src/opencode/connection";
import { OPENCODE_ERROR_CODES } from "../../packages/protocol/src/opencode/index";
import type { OpenCodeScope } from "../../packages/server/src/opencode/scope";
import { OWNER_PERMISSIONS } from "../../packages/server/src/server/authorization/index";
import { AccessCerts, verifyAccess } from "./access";
import { Activity, type ActivityBackend } from "./activity";
import { instanceProjects } from "./agent-project";
import { AgentSettings } from "./agent-settings";
import { record } from "./agent-settings-files";
import { type OpenCodeCall, openCodeTrash } from "./agent-trash";
import { AgentError, Agents, type AgentsBackend } from "./agents";
import { BusyCalls } from "./busy";
import { Cards } from "./cards";
import { ACCESS_SIGN_IN_PATH, serveAccessSignIn } from "./device-access";
import { DEVICE_WS_PATH } from "./device-http";
import { DEVICE_PRINCIPAL, DeviceError, Devices } from "./devices";
import { GENUI_TICKED_EVENT, parseTick, Ticks } from "./genui/ticks";
import { GoogleConnections } from "./google";
import { serveTunnelHttp, webBootstrap } from "./http";
import { memberRules } from "./member-requests";
import { People, type Person } from "./people";
import { updateProfile } from "./profile";
import { Providers } from "./providers";

export const AGENTS_CHANGED_EVENT = "trustme.agents.changed";
/** The Dashboard's cards changed (a person's edit; an agent's own writes show with its next activity). */
export const CARDS_CHANGED_EVENT = "trustme.cards.changed";
const RPC_PREFIX = "/api/rpc/opencode-improved/trustme.";
const ACCESS_HEADER = "cf-access-jwt-assertion";
/** A signed-out device's own connection hears its answer before it closes. */
const SIGN_OUT_DELAY_MS = 250;

export interface TrustmeExtensionOptions {
  /** The instance root, e.g. ~/.trustme (people and agents under daemon/, the web shell under web/). */
  root: string;
  certs?: AccessCerts;
}

/** Settings → Archived agents' row: the instance's picture when it has one, else the agent's colour. */
interface ArchivedRow {
  directory: string;
  name: string;
  archivedAt: number;
  icon?: { override?: string; color?: string };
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
      requestId: crypto.randomUUID(),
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
        // opencode-improved names a project's folder `canonical`, as OpenCode does.
        const folder = value?.canonical;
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

/** One OpenCode call with the daemon's own authority, for deleting an agent (agent-trash.ts). */
function openCodeCall(context: DaemonExtensionContext): OpenCodeCall {
  return async (method, path, query) => {
    const { payload } = await context.bridge.forward(OWNER_PERMISSIONS, {
      type: "opencode.call.request",
      requestId: crypto.randomUUID(),
      method,
      path,
      ...(query ? { query } : {}),
    });
    return {
      status: payload.status,
      data: payload.body.encoding === "json" ? payload.body.data : undefined,
      ...(payload.error?.message ? { error: payload.error.message } : {}),
    };
  };
}

export function createTrustmeExtension(options: TrustmeExtensionOptions): DaemonExtension {
  const people = new People(join(options.root, "daemon", "people.json"));
  const devices = new Devices(options.root);
  const providers = new Providers({ root: options.root });
  const google = new GoogleConnections({ root: options.root });
  const busy = new BusyCalls(options.root);
  const ticks = new Ticks(options.root);
  const certs = options.certs ?? new AccessCerts();
  const cards = new Cards(() => context?.bridge.publish({ type: CARDS_CHANGED_EVENT, data: {} }));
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

  /** The caller's own archived agents with their pictures (the instance's project icons). */
  const archivedAgents = async (person: Person) => {
    const projects = await backend!.projects().catch(() => []);
    const icons = new Map(projects.map((project) => [project.worktree, project.icon]));
    return {
      agents: settings!.archived(person).agents.map((agent) => {
        const row: ArchivedRow = {
          directory: agent.directory,
          name: agent.name,
          archivedAt: agent.archivedAt,
        };
        const override = icons.get(agent.directory)?.override;
        const color = icons.get(agent.directory)?.color ?? agent.appearance?.color;
        if (override || color) row.icon = {};
        if (override) row.icon!.override = override;
        if (color) row.icon!.color = color;
        return row;
      }),
    };
  };

  /** Settings → Profile, Providers & Google and Archived agents; undefined for any other method. */
  const settingsRpc = async (person: Person, method: string, input: unknown): Promise<unknown> => {
    switch (method) {
      case "trustme.people.update": {
        const saved = updateProfile(people, options.root, person, input);
        backend?.changed();
        return { person: agents!.personView(saved) };
      }
      case "trustme.providers.list":
        return providers.list();
      case "trustme.provider.update":
        return providers.update(input);
      case "trustme.provider.test":
        return await providers.test(input);
      case "trustme.google.list":
        return await google.list(person, settings!.googleUses([...agents!.visibleFor(person)]));
      case "trustme.google.connect":
        return await google.connect(person);
      case "trustme.google.disconnect":
        return await google.disconnect(person);
      case "trustme.agents.archived":
        return await archivedAgents(person);
      default:
        return undefined;
    }
  };

  const tick = async (person: Person, input: unknown) => {
    const saved = parseTick(input);
    if (!saved) throw new AgentError("Invalid checklist tick.");
    const directory = await backend!.sessionFolder(saved.sessionId);
    if (!directory || !agents!.visibleFor(person).has(directory))
      throw new AgentError("That checklist is no longer in the conversation.");
    ticks.save(saved);
    // Its folder holds the event to the people who see that agent.
    context!.bridge.publish({ type: GENUI_TICKED_EVENT, location: { directory }, data: saved });
    return { ok: true };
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
    const setting = await settingsRpc(person, method, input);
    if (setting !== undefined) return setting;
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
      case "trustme.agent.delete":
        return await settings!.delete(person, input);
      case "trustme.cards.list":
        return await cards.list([...store.visibleFor(person)]);
      case "trustme.cards.edit":
        return await cards.edit(store.visibleFor(person), input);
      case "trustme.genui.tick":
        return await tick(person, input);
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
    const scope: OpenCodeScope = {
      hiddenFolders: () => agents!.hiddenFor(person()),
      // A member's connection reaches their agents' folders and nothing else on the host.
      visibleFolders: () => agents!.visibleFor(person()),
      // Every connection but the maintainer's own (the daemon password or local credential) is a member's.
      ...(principalId === "owner"
        ? {}
        : {
            member: memberRules(
              () => agents!.visibleFor(person()),
              join(context!.hoorseHome, "uploads"),
            ),
          }),
      async answer(call, signal) {
        const chat = ticks.chatRead(call);
        if (chat) {
          // OpenCode's own answer under this connection's scope, as if it had not been stopped here.
          const { payload } = await context!.bridge.forward(
            OWNER_PERMISSIONS,
            call,
            signal,
            undefined,
            scope,
          );
          const { error } = payload;
          if (error)
            throw new OpenCodeFault(
              OPENCODE_ERROR_CODES.find((code) => code === error.code) ?? "opencode_unavailable",
              error.message,
            );
          const body = payload.body.encoding === "json" ? payload.body.data : null;
          return { status: payload.status, body: ticks.addTo(chat, body) };
        }
        if (call.method !== "POST" || !call.path.startsWith(RPC_PREFIX)) return undefined;
        const who = person();
        if (!who) return { status: 403, body: { error: "Not a household member" } };
        const method = "trustme." + call.path.slice(RPC_PREFIX.length);
        try {
          return {
            status: 200,
            body: {
              output: await busy.run(method, () =>
                rpc(who, principalId, method, record(call.body)?.input),
              ),
            },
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
    return scope;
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
      stopEvents = started.bridge.observeEvents((event) => {
        seen.observe(event);
        const sessionID = record(event.data)?.sessionID;
        if (event.type === "session.deleted" && typeof sessionID === "string")
          ticks.forget(sessionID);
      });
      settings = new AgentSettings({
        root: options.root,
        people,
        projects: instanceProjects(options.root),
        trash: openCodeTrash(openCodeCall(started)),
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
      // `owner` is the daemon's name for the maintainer's own connection, so no person is admitted under it.
      return "person" in result && result.person.id !== "owner"
        ? { principalId: result.person.id }
        : new Response("Forbidden", { status: 403 });
    },
    admitPassword(password) {
      const device = devices.authenticate(password);
      if (!device || !people.byId(device.person)) return undefined;
      return { principalId: DEVICE_PRINCIPAL + device.id };
    },
    async http(request, encryptedHost) {
      const url = new URL(request.url);
      // The app's sign-in through Access: only where Access stands in front (the tunnel host).
      if (encryptedHost && url.pathname === ACCESS_SIGN_IN_PATH)
        return serveAccessSignIn(request, { devices, identify });
      if (!encryptedHost || !context || !agents) return undefined;
      if (request.method === "GET" && google.isCallback(url.pathname)) {
        const who = await identify(request);
        if ("refused" in who) return new Response("Forbidden", { status: 403 });
        return google.finish(who.person, url);
      }
      return serveTunnelHttp(request, {
        root: options.root,
        identify,
        agents,
        bootstrap: (person) =>
          webBootstrap(
            {
              serverId: context!.serverId,
              e2eePublicKey: context!.e2eePublicKey ?? "",
              daemonVersion: context!.daemonVersion,
            },
            agents!.personView(person),
          ),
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
