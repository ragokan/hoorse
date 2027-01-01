import type { Plugin } from "@opencode/plugin";
import type { Project, ProjectUpdateInput } from "@opencode/client";
import type { RpcCallContext } from "@opencode/plugin/promise/rpc";
import { ArkErrors } from "arktype/runtime";
import { realpath } from "node:fs/promises";
import { HiddenProjects } from "#aot/src/projects/projects.schema.js";
import { locked } from "../runtime/locks";
import { controlFolder, controlFolderReal } from "../shared/control-folder";
import { answer, area, input } from "../runtime/rpc";
import { ttlMemo } from "../shared/ttl-memo";
import { ownService, OwnServiceError } from "../runtime/own-service";
import { markTemporaryProjects } from "./projection";

class ProjectsPolicyError extends Error {}
// The app lists projects on every start and connect: the temp roots are worked out once a minute.
const remember = ttlMemo(60_000);
/** The hidden projects record, as `projects.hide` writes it. */
export function parseHidden(value: unknown): Hidden {
  if (value === undefined) return { projectIDs: [], rev: 0 };
  const stored = HiddenProjects(value);
  if (stored instanceof ArkErrors) throw new ProjectsPolicyError("invalid_hidden_state");
  return stored;
}
interface Hidden {
  projectIDs: string[];
  rev: number;
}
const hiddenKey = "projects/hidden";
const text = { type: "string", minLength: 1, maxLength: 4096 } as const;
const errors = {
  "projects.policy": {
    type: "object",
    additionalProperties: false,
    required: ["code"],
    properties: { code: text },
  },
} as const;
const methods = {
  "projects.list": {
    input: { type: "null" },
    output: answer<readonly Project[]>(),
    errors,
  },
  "projects.update": {
    input: input<Pick<ProjectUpdateInput, "projectID" | "name" | "icon">>({
      type: "object",
      additionalProperties: false,
      required: ["projectID"],
      properties: {
        projectID: text,
        name: { type: "string", maxLength: 4096 },
        icon: {
          type: "object",
          additionalProperties: false,
          properties: {
            url: { type: "string" },
            override: { type: "string" },
            color: { type: "string" },
          },
        },
      },
    }),
    output: answer<Project>(),
    errors,
  },
  "projects.hide": {
    input: input<{ projectID: string; hidden: boolean }>({
      type: "object",
      additionalProperties: false,
      required: ["projectID", "hidden"],
      properties: { projectID: text, hidden: { type: "boolean" } },
    }),
    output: answer<Hidden>(),
    errors,
  },
  "projects.hidden.list": { input: { type: "null" }, output: answer<Hidden>(), errors },
} as const;

type PolicyContext = RpcCallContext<{ input: {}; output: {}; errors: typeof errors }>;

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
  return area(methods, {
    "projects.list": (_input, context) =>
      policy(context, async () =>
        locked(
          "projects/list",
          async () => {
            const service = await ownService();
            const rows = await service.project.list(undefined, { signal: context.signal });
            // Icons and the archiving of a project whose folders are gone are OpenCode's own.
            // Throwaway folders (temp roots, tmp/.tmp/temp segments) stay listed, marked, so the
            // app's project lists leave them out while their sessions and folder routes still work.
            return markTemporaryProjects(rows, remember);
          },
          context.signal,
        ),
      ),
    "projects.update": ({ projectID, name, icon }, context) =>
      policy(context, () =>
        locked(`projects/update/${projectID}`, async () => {
          await exists(projectID);
          return (await ownService()).project.update(
            { projectID, name, icon },
            { signal: context.signal },
          );
        }),
      ),
    "projects.hide": ({ projectID, hidden }, context) =>
      policy(context, () =>
        locked(hiddenKey, async () => {
          await exists(projectID);
          const before = await readHidden();
          const selected = new Set(before.projectIDs);
          if (hidden) selected.add(projectID);
          else selected.delete(projectID);
          const next = { projectIDs: [...selected].sort(), rev: before.rev + 1 };
          await ctx.storage.set(hiddenKey, next);
          return next;
        }),
      ),
    "projects.hidden.list": (_input, context) =>
      policy(context, () => locked(hiddenKey, readHidden)),
  });
}
