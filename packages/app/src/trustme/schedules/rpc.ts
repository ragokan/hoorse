// The schedule writes through OpenCode's automation API: create, run now and an edit's fields here; pause and resume are
// HostAutomations'.
import { ApiError } from "../../core/api";
import type { HostStore } from "../../core";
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

const promptAction = (input: Pick<ScheduleInput, "mainSessionId" | "prompt">) => ({
  type: "prompt" as const,
  prompt: input.prompt,
  to: { session: input.mainSessionId },
});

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
      action: promptAction(input),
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

/** What the editor saves; without a `trigger` the times stay as they are. */
export type ScheduleEdit = Pick<ScheduleInput, "name" | "mainSessionId" | "prompt"> & { trigger?: TriggerInput };

/**
 * Saves an edited schedule in place. Only what changed is sent, so OpenCode keeps the rest: its runs, a pause, a time zone
 * and what someone else changed meanwhile.
 */
export async function updateSchedule(host: HostStore, old: AutomationInfo, input: ScheduleEdit): Promise<void> {
  const automations = hostAutomations(host);
  const { action } = old;
  const kept = action.type === "prompt" && action.prompt === input.prompt && action.to.session === input.mainSessionId;
  const change = {
    ...(input.name === old.name ? {} : { name: input.name }),
    ...(input.trigger ? { trigger: input.trigger } : {}),
    ...(kept ? {} : { action: promptAction(input) }),
  };
  try {
    await automations.update(old.id, change).catch((error: unknown) => {
      // OpenCode refuses a new time after the schedule's end date, which the form doesn't show: then the date goes. Only
      // the host can tell, because the time is on its clock; a change refused for another reason is refused again.
      if (!input.trigger || old.expires === undefined || !(error instanceof ApiError && error.status === 400)) throw error;
      return automations.update(old.id, { ...change, expires: false });
    });
  } catch (error) {
    // For a schedule that is gone the daemon tells a household member only that they may not.
    const gone = await automations.get(old.id).then(
      () => false,
      (reason: unknown) => reason instanceof ApiError && reason.status === 404,
    );
    throw gone ? new Error("This schedule was deleted.", { cause: error }) : error;
  }
}
