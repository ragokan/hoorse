import type { Plugin } from "@opencode/plugin";
import type { RpcCallContext, RpcHandlers } from "@opencode/plugin/promise/rpc";
import { ArkErrors } from "arktype/runtime";
import { realpath } from "node:fs/promises";
import { HiddenProjects } from "#aot/src/projects/projects.schema.js";
import { locked } from "../runtime/locks";
import { controlFolder, controlFolderReal } from "../shared/control-folder";
import { isRecord } from "../shared/record";
import { ttlMemo } from "../shared/ttl-memo";
import { ownService, OwnServiceError, type OwnServiceClient } from "../runtime/own-service";
import { text, icon, project, hidden, errors } from "./schemas";
import { withProjectIcons } from "./icons";
import { projectRows } from "./projection";
import { isTemporaryPath, temporaryRoots } from "./temp";

class ProjectsPolicyError extends Error {}
// The app lists projects on every start and connect, and each list probed every folder. A busy
// OpenCode makes each of those probes slow, so the answers are kept for a minute: a folder
// deleted or restored shows within it.
const remember = ttlMemo(60_000);
function object(value: unknown): Record<string, unknown> {
  if (!isRecord(value)) throw new ProjectsPolicyError("invalid_input");
  return { ...value };
}
function requiredText(value: Record<string, unknown>, name: string): string {
  const result = value[name];
  if (typeof result !== "string" || !result) throw new ProjectsPolicyError(`invalid_${name}`);
  return result;
}
/** The hidden projects record, as `projects.hide` writes it. */
export function parseHidden(value: unknown): Hidden {
  if (value === undefined) return { projectIDs: [], rev: 0 };
  const stored = HiddenProjects(value);
  if (stored instanceof ArkErrors) throw new ProjectsPolicyError("invalid_hidden_state");
  return stored;
}
type NativeProject = Awaited<ReturnType<OwnServiceClient["project"]["list"]>>[number];
interface Hidden {
  projectIDs: string[];
  rev: number;
}
type PolicyContext = RpcCallContext<{ input: {}; output: {}; errors: typeof errors }>;
const hiddenKey = "projects/hidden";
const methods = {
  "projects.list": {
    input: { type: "null" },
    output: { type: "array", items: { type: "object" } },
    errors,
  },
  "projects.update": {
    input: {
      type: "object",
      additionalProperties: false,
      required: ["projectID"],
      properties: {
        projectID: text,
        name: { type: "string", maxLength: 4096 },
        icon,
      },
    },
    output: project,
    errors,
  },
  "projects.hide": {
    input: {
      type: "object",
      additionalProperties: false,
      required: ["projectID", "hidden"],
      properties: { projectID: text, hidden: { type: "boolean" } },
    },
    output: hidden,
    errors,
  },
  "projects.hidden.list": { input: { type: "null" }, output: hidden, errors },
} as const;

export async function createProjectsRpc(ctx: Plugin.Context) {
  const directory = await realpath(ctx.location.directory);
  const controlPath = controlFolder();
  async function policy<T>(context: PolicyContext, run: () => Promise<T>) {
    try {
      if (directory !== (await controlFolderReal(controlPath)))
        throw new ProjectsPolicyError("control_folder_required");
      return await run();
    } catch (error) {
      if (error instanceof ProjectsPolicyError)
        return context.error("projects.policy", error.message, { code: error.message });
      if (error instanceof OwnServiceError)
        return context.error("projects.policy", error.code, { code: error.code });
      if (
        error instanceof Error &&
        "code" in error &&
        ["ENOENT", "ENOTDIR", "EACCES", "EEXIST", "ENOTEMPTY"].includes(String(error.code))
      )
        return context.error("projects.policy", "Directory is unavailable", {
          code: "directory_unavailable",
        });
      throw error;
    }
  }
  async function exists(projectID: string) {
    const projects = await (await ownService()).project.list();
    const found = projects.find((item) => item.id === projectID);
    if (!found) throw new ProjectsPolicyError("project_not_found");
    return found;
  }
  async function readHidden(): Promise<Hidden> {
    return parseHidden(await ctx.storage.get(hiddenKey));
  }
  const handlers: RpcHandlers<{ id: "opencode-improved"; methods: typeof methods; events: {} }> = {
    "projects.list": (_input, context) =>
      policy(context, async () =>
        locked(
          "projects/icons",
          async () => {
            const service = await ownService();
            const rows = await service.project.list(undefined, { signal: context.signal });
            const visible = await projectRows(
              rows,
              (projectID, signal) => service.worktree.list({ projectID }, { signal }),
              context.signal,
              remember,
            );
            const listed = await withProjectIcons(visible, context.signal);
            // Throwaway folders (temp roots, tmp/.tmp/temp segments) stay listed, marked, so the
            // app's project lists leave them out while their sessions and folder routes still work.
            const roots = await remember("temporary-roots", () => temporaryRoots());
            return listed.map((row) =>
              isTemporaryPath(row.canonical, roots)
                ? Object.assign({}, row, { temporary: true })
                : row,
            );
          },
          context.signal,
        ),
      ),
    "projects.update": (input, context) =>
      policy(context, async () => {
        const value = object(input);
        const projectID = requiredText(value, "projectID");
        return locked(`projects/update/${projectID}`, async () => {
          await exists(projectID);
          const body: Record<string, unknown> = {};
          if (value.name !== undefined) {
            if (typeof value.name !== "string") throw new ProjectsPolicyError("invalid_name");
            body.name = value.name;
          }
          if (value.icon !== undefined) {
            const fields = object(value.icon);
            const selected: Record<string, string> = {};
            for (const field of ["url", "override", "color"]) {
              const setting = fields[field];
              if (setting === undefined) continue;
              if (typeof setting !== "string") throw new ProjectsPolicyError("invalid_icon");
              selected[field] = setting;
            }
            body.icon = selected;
          }
          return (await ownService()).request<NativeProject>(
            "PATCH",
            `/api/project/${encodeURIComponent(projectID)}`,
            { body, signal: context.signal },
          );
        });
      }),
    "projects.hide": (input, context) =>
      policy(context, () =>
        locked(hiddenKey, async () => {
          const value = object(input);
          const projectID = requiredText(value, "projectID");
          if (typeof value.hidden !== "boolean") throw new ProjectsPolicyError("invalid_hidden");
          await exists(projectID);
          const before = await readHidden();
          const selected = new Set(before.projectIDs);
          if (value.hidden) selected.add(projectID);
          else selected.delete(projectID);
          const next = { projectIDs: [...selected].sort(), rev: before.rev + 1 };
          await ctx.storage.set(hiddenKey, next);
          return next;
        }),
      ),
    "projects.hidden.list": (_input, context) =>
      policy(context, () => locked(hiddenKey, readHidden)),
  };
  return { methods, handlers };
}
