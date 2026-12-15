import { isOwnedPoolResume } from "opencode-improved/pool-resume";

export { POOL_RESUME_NAME, POOL_RESUME_PROMPT } from "opencode-improved/pool-resume";

export interface PoolResumeRow {
  id: string;
  sessionID: string;
  nextDueAt: number | null;
}

/** Input is the native unwrapped list. Unknown deadlines retain cancellation ownership only. */
export function activePoolResumeRows(value: unknown, sessionID: string): PoolResumeRow[] {
  if (!Array.isArray(value)) return [];
  const rows: PoolResumeRow[] = [];
  for (const candidate of value) {
    // The plugin's own ownership test: a one-shot automation that prompts the session it belongs to.
    if (!isOwnedPoolResume(candidate, sessionID)) continue;
    const { id, status, nextDueAt } = candidate as Record<string, unknown>;
    if (typeof id !== "string" || id.trim().length === 0 || status !== "active") continue;
    const validDeadline =
      typeof nextDueAt === "number" &&
      Number.isSafeInteger(nextDueAt) &&
      nextDueAt >= 0 &&
      nextDueAt <= 8_640_000_000_000_000;
    rows.push({ id, sessionID, nextDueAt: validDeadline ? nextDueAt : null });
  }
  return rows;
}
