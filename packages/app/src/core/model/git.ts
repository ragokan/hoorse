// Native VCS shapes for the branch label and the composer diff count.
import type { VcsInfo as ClientVcsInfo } from "@opencode/client";

export type VcsDiffMode = "working" | "branch" | "committed";

/** `GET /api/vcs`'s `data`: `provider` is "git" in a repository, absent outside one. */
export type VcsInfo = ClientVcsInfo;

/** A response that does not have the expected shape (the app's zod parse failure). */
export class GitResponseError extends Error {
  constructor(what: string) {
    super(`Unexpected ${what} response`);
    this.name = "GitResponseError";
  }
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);
const optionalString = (value: unknown) => value === undefined || typeof value === "string";

/** The current branch out of a VCS reply (`{ location, data: { branch: { current } } }`). */
export function branchOf(value: unknown): string {
  const branch = (value as { data?: { branch?: { current?: unknown } } } | undefined)?.data?.branch;
  return typeof branch?.current === "string" ? branch.current : "";
}

export function parseVcsInfo(value: unknown): VcsInfo {
  const data = isObject(value) ? value.data : undefined;
  if (!isObject(data) || !optionalString(data.provider) || !isObject(data.branch)) throw new GitResponseError("vcs");
  const branch = data.branch;
  if (!optionalString(branch.current) || !optionalString(branch.default)) throw new GitResponseError("vcs");
  return {
    ...(typeof data.provider === "string" ? { provider: data.provider } : {}),
    branch: {
      ...(typeof branch.current === "string" ? { current: branch.current } : {}),
      ...(typeof branch.default === "string" ? { default: branch.default } : {}),
    },
  };
}
