// The schedule form's logic: the repeat choice and its times become the OpenCode trigger, and an existing schedule's
// trigger reads back into the form when it is edited. Times are the device's clock (the trigger carries no zone, so OI
// uses the host's zone; a Once time is sent as an instant).
import type { AutomationInfo } from "../../core/ext";

export type Repeat = "daily" | "weekdays" | "every" | "once";
export type EveryUnit = "minutes" | "hours";

export interface ScheduleForm {
  repeat: Repeat;
  /** HH:MM, 24-hour. Daily, weekdays and once. */
  time: string;
  /** YYYY-MM-DD. Once. */
  date: string;
  /** A whole number of `unit`. Every. */
  every: string;
  unit: EveryUnit;
}

export type TriggerInput =
  | { type: "cron"; cron: string }
  | { type: "every"; every: string }
  | { type: "at"; at: string };

export type TriggerResult = { ok: true; trigger: TriggerInput } | { ok: false; error: string };

const TIME = /^(\d{1,2}):(\d{2})$/;
const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
const MAX_EVERY: Record<EveryUnit, number> = { minutes: 1440, hours: 168 };

export function emptyForm(now: Date): ScheduleForm {
  const date = [now.getFullYear(), pad(now.getMonth() + 1), pad(now.getDate())].join("-");
  return { repeat: "daily", time: "09:00", date, every: "1", unit: "hours" };
}

/** Clock time as hours and minutes, or undefined. */
export function parseTime(value: string): { hour: number; minute: number } | undefined {
  const match = TIME.exec(value.trim());
  if (!match) return undefined;
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  return hour < 24 && minute < 60 ? { hour, minute } : undefined;
}

export function triggerFromForm(form: ScheduleForm, now: number): TriggerResult {
  if (form.repeat === "daily" || form.repeat === "weekdays") {
    const time = parseTime(form.time);
    if (!time) return { ok: false, error: "Enter the time as HH:MM, 24-hour." };
    const days = form.repeat === "daily" ? "*" : "1-5";
    return { ok: true, trigger: { type: "cron", cron: `${time.minute} ${time.hour} * * ${days}` } };
  }
  if (form.repeat === "every") {
    const count = Number(form.every.trim());
    if (!Number.isInteger(count) || count < 1 || count > MAX_EVERY[form.unit]) {
      return { ok: false, error: `Enter a whole number of ${form.unit}, from 1 to ${MAX_EVERY[form.unit]}.` };
    }
    return { ok: true, trigger: { type: "every", every: `${count} ${form.unit}` } };
  }
  const date = DATE.exec(form.date.trim());
  const time = parseTime(form.time);
  if (!date || !time) return { ok: false, error: "Enter the date as YYYY-MM-DD and the time as HH:MM." };
  const at = new Date(Number(date[1]), Number(date[2]) - 1, Number(date[3]), time.hour, time.minute);
  if (Number.isNaN(at.getTime()) || at.getDate() !== Number(date[3]))
    return { ok: false, error: "That date does not exist." };
  if (at.getTime() <= now) return { ok: false, error: "Pick a time in the future." };
  return { ok: true, trigger: { type: "at", at: at.toISOString() } };
}

/** The form an existing schedule reads back into, or undefined for a trigger the form can't show (edit it in OpenCode). */
export function formFromTrigger(trigger: AutomationInfo["trigger"], now: Date): ScheduleForm | undefined {
  const base = emptyForm(now);
  if (trigger.type === "cron") {
    const match = /^(\d{1,2}) (\d{1,2}) \* \* (\*|1-5)$/.exec(trigger.cron.trim());
    if (!match) return undefined;
    const repeat = match[3] === "*" ? "daily" : "weekdays";
    return { ...base, repeat, time: pad(Number(match[2])) + ":" + pad(Number(match[1])) };
  }
  if (trigger.type === "every") {
    const match = /^(\d+) (minutes|hours)$/.exec(trigger.every.trim());
    return match ? { ...base, repeat: "every", every: match[1]!, unit: match[2] as EveryUnit } : undefined;
  }
  if (trigger.type === "at") {
    const at = new Date(trigger.at);
    if (Number.isNaN(at.getTime())) return undefined;
    const date = [at.getFullYear(), pad(at.getMonth() + 1), pad(at.getDate())].join("-");
    return { ...base, repeat: "once", date, time: pad(at.getHours()) + ":" + pad(at.getMinutes()) };
  }
  return undefined;
}

function pad(value: number): string {
  return String(value).padStart(2, "0");
}
