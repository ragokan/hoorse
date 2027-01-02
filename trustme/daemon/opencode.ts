// The daemon's own calls to its OpenCode instance, made with its own authority through the tunnel's bridge (no scope,
// never a person's).
import type { DaemonExtensionContext } from "../../packages/server/src/server/extension";
import { OWNER_PERMISSIONS } from "../../packages/server/src/server/authorization/index";
import type { ActivityBackend } from "./activity";
import { record } from "./agent-settings-files";
import type { AgentsBackend } from "./agents";

const AGENTS_CHANGED_EVENT = "trustme.agents.changed";

type Method = "GET" | "POST" | "DELETE";

/** One call: its status and its JSON body. */
export type OpenCodeCall = (
  method: Method,
  path: string,
  query?: Record<string, string>,
  body?: unknown,
) => Promise<{ status: number; data: unknown; error?: string }>;

/** A call's JSON body. Anything but a success throws; `missing` answers undefined for a 404 instead. */
export type OpenCodeRequest = (
  method: Method,
  path: string,
  options?: { query?: Record<string, string>; body?: unknown; missing?: true },
) => Promise<Record<string, unknown> | undefined>;

export function openCodeCall(bridge: DaemonExtensionContext["bridge"]): OpenCodeCall {
  return async (method, path, query, body) => {
    const { payload } = await bridge.forward(OWNER_PERMISSIONS, {
      type: "opencode.call.request",
      requestId: crypto.randomUUID(),
      method,
      path,
      ...(query ? { query } : {}),
      ...(body === undefined ? {} : { body }),
    });
    return {
      status: payload.status,
      data: payload.body.encoding === "json" ? payload.body.data : undefined,
      ...(payload.error ? { error: payload.error.message } : {}),
    };
  };
}

export function openCodeRequest(call: OpenCodeCall): OpenCodeRequest {
  return async (method, path, { query, body, missing } = {}) => {
    const answer = await call(method, path, query, body);
    if (missing && answer.status === 404) return undefined;
    if (answer.error !== undefined || answer.status < 200 || answer.status > 299)
      throw new Error(answer.error || `OpenCode answered ${answer.status} to ${method} ${path}`);
    // A route that answers a bare list (`/api/project`) reads as `{ data }`, like the ones that wrap it.
    return record(Array.isArray(answer.data) ? { data: answer.data } : answer.data);
  };
}

const RPC = "/api/rpc/opencode-improved/";
const sessionPath = (id: string) => `/api/session/${encodeURIComponent(id)}`;

/** What the agents list and their activity read from OpenCode. */
export function openCodeBackend(
  request: OpenCodeRequest,
  bridge: DaemonExtensionContext["bridge"],
): AgentsBackend & ActivityBackend {
  const session = async (sessionID: string) => {
    const row = record((await request("GET", sessionPath(sessionID), { missing: true }))?.data);
    const directory = record(row?.location)?.directory;
    if (typeof directory !== "string") return null;
    const viewed = record(row?.time)?.viewed;
    return { directory, ...(typeof viewed === "number" ? { viewed } : {}) };
  };
  return {
    async projects() {
      const answer = await request("GET", "/api/project");
      const rows = Array.isArray(answer?.data) ? answer.data.map(record) : [];
      return rows.flatMap((row) => {
        // OpenCode names a project's folder `canonical`.
        if (typeof row?.canonical !== "string") return [];
        const icon = record(row.icon);
        return [
          {
            worktree: row.canonical,
            ...(typeof row.name === "string" ? { name: row.name } : {}),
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
      const answer = await request("GET", `${sessionPath(sessionID)}/message`, {
        query: { order: "desc", limit: String(limit) },
        missing: true,
      });
      return Array.isArray(answer?.data) ? answer.data : [];
    },
    running: () => runningSessions(request),
    async pending(sessions) {
      const answer = await request("POST", `${RPC}sessions.pending.list`, {
        body: {
          input: {
            sessions: sessions.map(({ id, directory }) => ({ id, location: { directory } })),
          },
        },
      });
      const output = record(answer?.output);
      return [output?.permissions, output?.forms]
        .flatMap((rows) => (Array.isArray(rows) ? rows : []))
        .map((row) => record(row)?.sessionID)
        .filter((id): id is string => typeof id === "string");
    },
    async createSession(directory, title) {
      const answer = await request("POST", "/api/session", {
        body: { title, location: { directory } },
      });
      const id = record(answer?.data)?.id;
      if (typeof id !== "string") throw new Error("OpenCode created no session");
      return id;
    },
    changed() {
      bridge.publish({ type: AGENTS_CHANGED_EVENT, data: {} });
    },
  };
}

/** The sessions with a running turn. */
export async function runningSessions(request: OpenCodeRequest): Promise<Set<string>> {
  return new Set(Object.keys(record((await request("GET", "/api/session/active"))?.data) ?? {}));
}

export interface ProjectIcon {
  override: string;
  color?: string;
}

export interface ProjectBackend {
  /** Sets the project's name and (when given) picture; the project is created for the folder when OpenCode has none. */
  register(directory: string, project: { name: string; icon?: ProjectIcon }): Promise<void>;
}

/** An agent's folder as an OpenCode project with its name and picture. */
export function openCodeProjects(request: OpenCodeRequest): ProjectBackend {
  return {
    async register(directory, { name, icon }) {
      const answer = await request("GET", "/api/location", {
        query: { "location[directory]": directory },
      });
      // OpenCode answers a location bare or as { data }.
      const location = record(answer?.data) ?? answer;
      const projectID = record(location?.project)?.id;
      if (typeof projectID !== "string") throw new Error("OpenCode has no project for this folder");
      await request("POST", `${RPC}projects.update`, {
        body: { input: { projectID, name, ...(icon ? { icon } : {}) } },
      });
    },
  };
}
