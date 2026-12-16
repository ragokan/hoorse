// The schedule writes through OpenCode's automation API: create and run now here; pause, resume and delete are
// HostAutomations'. OpenCode has no update route, so an edited schedule is created anew (paused again if it was) and the
// old one removed; a failure on the way removes the new one again, so an edit never leaves two.
import { ApiError } from "../../core/api";
import { errorMessage, type HostStore } from "../../core";
import { AUTOMATION_PATH, canManageAutomation, hostAutomations, type AutomationInfo } from "../../core/ext";
import type { TriggerInput } from "./draft";

export interface ScheduleInput {
  name: string;
  /** The agent's folder. */
  directory: string;
  /** The agent's main conversation: the schedule prompts it, and the schedule is created from it. */
  mainSessionId: string;
  trigger: TriggerInput;
  prompt: string;
}

function requireManage(host: HostStore): void {
  if (!canManageAutomation(host)) throw new Error("Cannot manage automations on this host");
}

export async function createSchedule(host: HostStore, input: ScheduleInput): Promise<AutomationInfo> {
  requireManage(host);
  const reply = await host.api.native<{ data: AutomationInfo }>("POST", AUTOMATION_PATH, {
    body: {
      sessionID: input.mainSessionId,
      directory: input.directory,
      name: input.name,
      trigger: input.trigger,
      action: { type: "prompt", prompt: input.prompt, to: { session: input.mainSessionId } },
    },
  });
  void hostAutomations(host).refresh();
  return reply.data;
}

/** Fires the schedule now, as if its trigger were due. */
export async function runSchedule(host: HostStore, automationID: string): Promise<void> {
  requireManage(host);
  try {
    await host.api.native("POST", `${AUTOMATION_PATH}/${automationID}/run`);
  } finally {
    void hostAutomations(host).refresh();
  }
}

/** Whether a schedule is still on the host: "unknown" when the host can't say (anything but a 404). */
async function presence(host: HostStore, automationID: string): Promise<"present" | "gone" | "unknown"> {
  try {
    await hostAutomations(host).get(automationID);
    return "present";
  } catch (error) {
    return error instanceof ApiError && error.status === 404 ? "gone" : "unknown";
  }
}

/** Removes the new copy after a failed edit and rethrows; when that fails too, says that two copies are left. */
async function undoReplacement(host: HostStore, created: AutomationInfo, error: unknown): Promise<never> {
  try {
    await hostAutomations(host).remove(created.id);
  } catch (undo) {
    throw new Error(`${errorMessage(error)} "${created.name}" is now listed twice; delete one.`, { cause: undo });
  }
  throw error;
}

/**
 * Saves an edited schedule: the new one is created first, then the old one is removed. If the old one stays (its delete
 * failed and the host still lists it), the new one is removed again and the error shown. A delete whose reply was lost
 * but which went through keeps the new one; when the host can't say either way, both stay and the error says so.
 */
export async function replaceSchedule(
  host: HostStore,
  old: AutomationInfo,
  input: ScheduleInput,
): Promise<AutomationInfo> {
  const created = await createSchedule(host, input);
  const automations = hostAutomations(host);
  if (old.status === "paused") {
    await automations.pause(created.id).catch((error: unknown) => undoReplacement(host, created, error));
  }
  try {
    await automations.remove(old.id);
  } catch (error) {
    const state = await presence(host, old.id);
    if (state === "present") await undoReplacement(host, created, error);
    if (state === "unknown")
      throw new Error(`${errorMessage(error)} "${old.name}" may now be listed twice; check Schedules.`, { cause: error });
  }
  return created;
}
