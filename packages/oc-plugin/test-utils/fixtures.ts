import { type OpenCodeService, ownsRegistration, registerService } from "./opencode.js";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { isRecord } from "../src/shared/record";
import { awaitLocationPlugins } from "../src/runtime/activation";

/** This checkout, as a plugin path for `startOpenCode`. */
export const improvedPlugin = new URL("../", import.meta.url).href;

/** Load beside the plugin to read what it reported; see `reported`. */
export const problemsPlugin = new URL("./problems-plugin/", import.meta.url).pathname;

export interface Reported {
  problems: { code: string; message: string; directory?: string; at: string }[];
  diagnostics: { code: string; state: string; attempts: number; [field: string]: unknown }[];
}

/** The problems and diagnostics opencode-improved reported in `problemsPlugin`'s process. */
export async function reported(
  client: {
    rpc: {
      call(input: {
        rpcID: string;
        method: string;
        input: unknown;
        location: { directory: string };
      }): Promise<{ output: unknown }>;
    };
  },
  directory: string,
) {
  const { output } = await client.rpc.call({
    rpcID: "test-problems",
    method: "list",
    input: null,
    location: { directory },
  });
  if (
    !isRecord(output) ||
    !Array.isArray(output.problems) ||
    !output.problems.every(isProblem) ||
    !Array.isArray(output.diagnostics) ||
    !output.diagnostics.every(
      (row): row is Reported["diagnostics"][number] =>
        isRecord(row) &&
        typeof row.code === "string" &&
        typeof row.state === "string" &&
        typeof row.attempts === "number",
    )
  )
    throw new Error("Invalid problem report");
  return { ...output, problems: output.problems, diagnostics: output.diagnostics };
}

export function isProblem(row: unknown): row is Reported["problems"][number] {
  return (
    isRecord(row) &&
    typeof row.code === "string" &&
    typeof row.message === "string" &&
    typeof row.at === "string" &&
    (row.directory === undefined || typeof row.directory === "string")
  );
}

export function pendingInputs(output: unknown) {
  const rows = (value: unknown): value is { id: string; sessionID: string }[] =>
    Array.isArray(value) &&
    value.every(
      (row) => isRecord(row) && typeof row.id === "string" && typeof row.sessionID === "string",
    );
  if (!isRecord(output) || !rows(output.permissions) || !rows(output.forms))
    throw new Error("Invalid pending inputs");
  return { ...output, permissions: output.permissions, forms: output.forms };
}

export type Requests = ReturnType<typeof requests>;

export async function git(directory: string, ...args: string[]) {
  const child = Bun.spawn(["git", "-C", directory, ...args], {
    env: {
      ...process.env,
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_CONFIG_GLOBAL: "/dev/null",
      GIT_TERMINAL_PROMPT: "0",
    },
    stdout: "pipe",
    stderr: "pipe",
  });
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  if (code !== 0) throw new Error(`git ${args[0]}: ${stderr}`);
  return stdout.trim();
}

export async function repository(root: string, name = "repo") {
  const directory = join(root, name);
  await mkdir(directory, { recursive: true });
  await git(directory, "init", "-b", "main");
  await git(directory, "config", "user.email", "spike@example.invalid");
  await git(directory, "config", "user.name", "Spike");
  await git(directory, "config", "commit.gpgsign", "false");
  await git(directory, "config", "credential.helper", "");
  await Bun.write(join(directory, "file.txt"), "initial\n");
  await git(directory, "add", ".");
  await git(directory, "commit", "-m", "initial");
  return directory;
}

export function requests(service: OpenCodeService) {
  // A managed service registered itself, and OpenCode stops it when that file changes.
  const registered = ownsRegistration(service).then((own) =>
    own ? undefined : registerService(service, { version: "2.2.7" }),
  );
  const authorization = `Basic ${Buffer.from(`opencode:${service.password}`).toString("base64")}`;
  async function request(
    path: string,
    directory?: string,
    body?: unknown,
    method?: string,
    signal?: AbortSignal,
  ) {
    await registered;
    // A caller waits for a cold Location's plugins, as the daemon does (src/runtime/activation.ts).
    if (
      path.startsWith("/api/rpc/") &&
      (method ?? (body === undefined ? "GET" : "POST")) === "POST"
    )
      await awaitLocationPlugins({
        base: new URL(`${service.url}/`),
        headers: { authorization },
        directory,
        pluginID: decodeURIComponent(path.split("/")[3]),
        signal,
      });
    const headers: Record<string, string> = { authorization };
    if (directory) headers["x-opencode-directory"] = encodeURIComponent(directory);
    if (body !== undefined) headers["content-type"] = "application/json";
    return fetch(service.url + path, {
      headers,
      method: method ?? (body === undefined ? "GET" : "POST"),
      body: body === undefined ? undefined : JSON.stringify(body),
      signal,
    });
  }
  async function json(path: string, directory?: string, body?: unknown, method?: string) {
    const response = await request(path, directory, body, method);
    const text = await response.text();
    if (!response.ok) throw new Error(`${response.status} ${path}: ${text}`);
    return text ? JSON.parse(text) : undefined;
  }
  return {
    request,
    json,
    rpc: async (directory: string, method: string, input: unknown) => {
      const response = await json(`/api/rpc/opencode-improved/${method}`, directory, { input });
      return response.output;
    },
  };
}

export async function eventually(check: () => Promise<void>, timeout = 10000) {
  const deadline = Date.now() + timeout;
  let failure: unknown;
  do {
    try {
      await check();
      return;
    } catch (error) {
      failure = error;
    }
    await Bun.sleep(50);
  } while (Date.now() < deadline);
  throw failure;
}
