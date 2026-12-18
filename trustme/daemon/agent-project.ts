// Registers an agent's folder as an OpenCode project with its name and picture, the way trustme/migrate/apply.ts does
// (the instance's own HTTP API with its service password, from the host's service.json; never a client's tunnel).
import { join } from "node:path";
import { ensureDir, readJson, record } from "./agent-settings-files";

export interface ProjectIcon {
  override: string;
  color?: string;
}

export interface ProjectBackend {
  /** Sets the project's name and (when given) picture; the project is created for the folder when OpenCode has none. */
  register(directory: string, project: { name: string; icon?: ProjectIcon }): Promise<void>;
}

export interface InstanceProjectsOptions {
  fetch?: typeof fetch;
  /** The folder OpenCode runs host-wide plugin calls in. */
  controlDir?: string;
}

function unwrap(value: unknown): unknown {
  const row = record(value);
  return row && "data" in row ? row.data : value;
}

/** A project backend over the instance whose service.json sits under `<root>/opencode/config/opencode/`. */
export function instanceProjects(
  root: string,
  options: InstanceProjectsOptions = {},
): ProjectBackend {
  const call = options.fetch ?? fetch;
  const controlDir =
    options.controlDir ?? join(root, "opencode", "data", "opencode-improved", "control");
  const request = async (method: string, path: string, directory: string, body?: unknown) => {
    const service = readJson(join(root, "opencode", "config", "opencode", "service.json"));
    if (typeof service.password !== "string" || typeof service.port !== "number")
      throw new Error("The OpenCode instance has no service.json yet");
    const host = typeof service.hostname === "string" ? service.hostname : "127.0.0.1";
    const headers: Record<string, string> = {
      authorization: `Basic ${Buffer.from(`opencode:${service.password}`).toString("base64")}`,
      "x-opencode-directory": encodeURIComponent(directory),
    };
    if (body !== undefined) headers["content-type"] = "application/json";
    const response = await call(`http://${host}:${service.port}${path}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(15_000),
    });
    const text = await response.text();
    if (!response.ok) throw new Error(`OpenCode answered ${response.status} for ${path}`);
    return text ? (JSON.parse(text) as unknown) : undefined;
  };
  return {
    async register(directory, project) {
      const location = record(unwrap(await request("GET", "/api/location", directory)));
      const projectID = record(location?.project)?.id;
      if (typeof projectID !== "string") throw new Error("OpenCode has no project for this folder");
      ensureDir(controlDir);
      await request("POST", "/api/rpc/opencode-improved/projects.update", controlDir, {
        input: { projectID, name: project.name, ...(project.icon ? { icon: project.icon } : {}) },
      });
    },
  };
}
