// The schedule form: its times become OpenCode triggers, and an existing schedule reads back into the form.
import { expect, test } from "nsh/test";
import { emptyForm, formFromTrigger, parseTime, triggerFromForm, type ScheduleForm } from "../draft";

const NOW = new Date(2026, 11, 16, 8, 30).getTime();
const form = (extra: Partial<ScheduleForm>): ScheduleForm => ({ ...emptyForm(new Date(NOW)), ...extra });

test("daily and weekday times become cron triggers", () => {
  expect(triggerFromForm(form({ repeat: "daily", time: "9:05" }), NOW)).toEqual({
    ok: true,
    trigger: { type: "cron", cron: "5 9 * * *" },
  });
  expect(triggerFromForm(form({ repeat: "weekdays", time: "18:00" }), NOW)).toEqual({
    ok: true,
    trigger: { type: "cron", cron: "0 18 * * 1-5" },
  });
});

test("a bad clock time is refused, with the format asked for", () => {
  expect(parseTime("24:00")).toBeUndefined();
  expect(parseTime("9.30")).toBeUndefined();
  expect(triggerFromForm(form({ repeat: "daily", time: "noon" }), NOW)).toEqual({
    ok: false,
    error: "Enter the time as HH:MM, 24-hour.",
  });
});

test("every N minutes or hours is a whole number inside its range", () => {
  expect(triggerFromForm(form({ repeat: "every", every: "6", unit: "hours" }), NOW)).toEqual({
    ok: true,
    trigger: { type: "every", every: "6 hours" },
  });
  expect(triggerFromForm(form({ repeat: "every", every: "0", unit: "minutes" }), NOW).ok).toBe(false);
  expect(triggerFromForm(form({ repeat: "every", every: "1.5", unit: "hours" }), NOW).ok).toBe(false);
  expect(triggerFromForm(form({ repeat: "every", every: "169", unit: "hours" }), NOW).ok).toBe(false);
});

test("once is an instant in the device's zone, and must be in the future", () => {
  const later = triggerFromForm(form({ repeat: "once", date: "2026-12-17", time: "07:00" }), NOW);
  expect(later).toEqual({ ok: true, trigger: { type: "at", at: new Date(2026, 11, 17, 7, 0).toISOString() } });
  expect(triggerFromForm(form({ repeat: "once", date: "2026-12-15", time: "07:00" }), NOW)).toEqual({
    ok: false,
    error: "Pick a time in the future.",
  });
  expect(triggerFromForm(form({ repeat: "once", date: "2026-02-30", time: "07:00" }), NOW)).toEqual({
    ok: false,
    error: "That date does not exist.",
  });
});

test("an existing schedule reads back into the form it was made from", () => {
  const now = new Date(NOW);
  expect(formFromTrigger({ type: "cron", cron: "0 9 * * 1-5" }, now)).toMatchObject({
    repeat: "weekdays",
    time: "09:00",
  });
  expect(formFromTrigger({ type: "cron", cron: "30 7 * * *" }, now)).toMatchObject({ repeat: "daily", time: "07:30" });
  expect(formFromTrigger({ type: "every", every: "6 hours" }, now)).toMatchObject({
    repeat: "every",
    every: "6",
    unit: "hours",
  });
  expect(formFromTrigger({ type: "at", at: new Date(2026, 11, 17, 7, 5).toISOString() }, now)).toMatchObject({
    repeat: "once",
    date: "2026-12-17",
    time: "07:05",
  });
  expect(formFromTrigger({ type: "cron", cron: "*/5 * * * *" }, now)).toBeUndefined();
});

test("a form read back and saved again gives the same trigger", () => {
  const original = { type: "cron" as const, cron: "0 9 * * 1-5" };
  const read = formFromTrigger(original, new Date(NOW));
  expect(read && triggerFromForm(read, NOW)).toEqual({ ok: true, trigger: original });
});
