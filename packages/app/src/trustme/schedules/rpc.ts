// The schedule writes through OpenCode's automation API: create and run now here; pause, resume and delete are
// HostAutomations'. OpenCode has no update route, so an edited schedule is created anew (paused again if it was) and the
// old one removed.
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

/** Saves an edited schedule: the new one is created first, then the old one is removed. */
export async function replaceSchedule(
  host: HostStore,
  old: AutomationInfo,
  input: ScheduleInput,
): Promise<AutomationInfo> {
  const created = await createSchedule(host, input);
  if (old.status === "paused") await hostAutomations(host).pause(created.id);
  await hostAutomations(host).remove(old.id);
  return created;
}
