// The edit form's model (docs/forms.md): the draft, what it checks and the PATCH it sends. One model per
// opening, seeded from the record being edited; a refreshed list never reaches into the draft.
import { signal } from "nsh";
import type { AutomationInfo } from "@opencode/client";
import type { AutomationPatch } from "../../core/ext";

export type TriggerKind = "at" | "every" | "cron";
export type EditField = "name" | "trigger" | "action" | "expires" | "timeout";

export const TRIGGER_KINDS: readonly { value: TriggerKind; label: string; testID: string }[] = [
  { value: "at", label: "Once", testID: "automation-edit-kind-at" },
  { value: "every", label: "Every", testID: "automation-edit-kind-every" },
  { value: "cron", label: "Cron", testID: "automation-edit-kind-cron" },
];

/** Why an automation has no Edit, or null: an MCP event watch is authorized from a tool call in a local session. */
export function editBlocker(info: AutomationInfo): string | null {
  return info.trigger.type === "event" ? "An event watch can only be edited by an agent's automation_update tool in a local session." : null;
}

function triggerValue(trigger: AutomationInfo["trigger"]): { kind: TriggerKind; value: string } {
  switch (trigger.type) {
    case "at":
      return { kind: "at", value: trigger.at };
    case "every":
      return { kind: "every", value: trigger.every };
    case "cron":
      return { kind: "cron", value: trigger.cron };
    case "event":
      throw new Error("An event watch has no edit form");
  }
}

/** The action's text: a prompt, a shell command or Code Mode JavaScript. */
export function actionText(action: AutomationInfo["action"]): { label: string; value: string; mono: boolean } {
  if (action.type === "prompt") return { label: "Prompt", value: action.prompt, mono: false };
  if (action.type === "shell") return { label: "Command", value: action.command, mono: true };
  return { label: "Code Mode JavaScript", value: action.code, mono: true };
}

const REQUIRED: Record<TriggerKind, string> = {
  at: "Time is required",
  every: "Interval is required",
  cron: "Cron expression is required",
};

export class AutomationEditModel {
  readonly name = signal("");
  readonly kind = signal<TriggerKind>("every");
  /** Each kind keeps what was typed for it, so switching back and forth loses nothing. */
  private readonly triggerDrafts = signal<Record<TriggerKind, string>>({ at: "", every: "", cron: "" });
  readonly action = signal("");
  readonly expires = signal("");
  readonly timeout = signal("");
  readonly pending = signal(false);
  /** The last attempt's failure; it goes with the next edit. */
  readonly failure = signal<string | null>(null);
  private readonly touched = signal<ReadonlySet<EditField>>(new Set());
  private readonly attempted = signal(false);

  private readonly seed: { name: string; kind: TriggerKind; trigger: string; action: string; expires: string; timeout: string };

  constructor(readonly info: AutomationInfo) {
    const trigger = triggerValue(info.trigger);
    this.seed = {
      name: info.name,
      kind: trigger.kind,
      trigger: trigger.value,
      action: actionText(info.action).value,
      // An instant: unambiguous whatever zone the automation runs in.
      expires: info.expires === undefined ? "" : new Date(info.expires).toISOString(),
      timeout: info.timeout ?? "",
    };
    this.name.set(this.seed.name);
    this.kind.set(trigger.kind);
    this.triggerDrafts.set({ at: "", every: "", cron: "", [trigger.kind]: trigger.value });
    this.action.set(this.seed.action);
    this.expires.set(this.seed.expires);
    this.timeout.set(this.seed.timeout);
  }

  /** The timeout applies to code and shell actions only. */
  get hasTimeout(): boolean {
    return this.info.action.type !== "prompt";
  }

  triggerText(): string {
    return this.triggerDrafts()[this.kind()];
  }

  private edit(field: EditField, apply: () => void) {
    apply();
    this.failure.set(null);
    if (!this.touched().has(field)) this.touched.set(new Set([...this.touched(), field]));
  }

  setName(value: string) {
    this.edit("name", () => this.name.set(value));
  }
  setKind(kind: TriggerKind) {
    this.edit("trigger", () => this.kind.set(kind));
  }
  setTrigger(value: string) {
    this.edit("trigger", () => this.triggerDrafts.set({ ...this.triggerDrafts(), [this.kind()]: value }));
  }
  setAction(value: string) {
    this.edit("action", () => this.action.set(value));
  }
  setExpires(value: string) {
    this.edit("expires", () => this.expires.set(value));
  }
  setTimeout(value: string) {
    this.edit("timeout", () => this.timeout.set(value));
  }

  /** What is wrong with the draft, by field. OpenCode checks the formats (times, durations, cron) and answers a failed save. */
  private problems(): Partial<Record<EditField, string>> {
    const problems: Partial<Record<EditField, string>> = {};
    if (!this.name().trim()) problems.name = "Name is required";
    if (!this.triggerText().trim()) problems.trigger = REQUIRED[this.kind()];
    if (!this.action().trim()) problems.action = `${actionText(this.info.action).label} is required`;
    return problems;
  }

  /** A field's error: after you edited it, and for every field once you tried to save. */
  error(field: EditField): string | null {
    return (this.attempted() || this.touched().has(field) ? this.problems()[field] : undefined) ?? null;
  }

  /** The fields that changed, as the PATCH body (OpenCode keeps what is left out). */
  patch(): AutomationPatch {
    const { info, seed } = this;
    const patch: { -readonly [K in keyof AutomationPatch]: AutomationPatch[K] } = {};
    const name = this.name().trim();
    if (name !== seed.name) patch.name = name;
    const trigger = this.triggerText().trim();
    if (this.kind() !== seed.kind || trigger !== seed.trigger) {
      // The zone the details show: a changed trigger would otherwise take the host's default.
      patch.trigger = { type: this.kind(), tz: info.tz, [this.kind()]: trigger } as NonNullable<AutomationPatch["trigger"]>;
    }
    const text = this.action();
    if (text !== seed.action) {
      const action = info.action;
      patch.action =
        action.type === "prompt"
          ? { type: "prompt", prompt: text, to: action.to }
          : action.type === "shell"
            ? { type: "shell", command: text }
            : { type: "code", code: text, ...(action.args === undefined ? {} : { args: action.args }) };
    }
    const expires = this.expires().trim();
    if (expires !== seed.expires) patch.expires = expires === "" ? false : expires;
    if (this.hasTimeout) {
      const timeout = this.timeout().trim();
      if (timeout !== seed.timeout) patch.timeout = timeout === "" ? false : timeout;
    }
    return patch;
  }

  changed(): boolean {
    return Object.keys(this.patch()).length > 0;
  }

  /** Saves the changes through `save`; true when the form is done (saved, or nothing changed). A failure stays in `failure`. */
  async submit(save: (patch: AutomationPatch) => Promise<unknown>): Promise<boolean> {
    if (this.pending()) return false;
    this.attempted.set(true);
    if (Object.keys(this.problems()).length > 0) return false;
    const patch = this.patch();
    if (Object.keys(patch).length === 0) return true;
    this.failure.set(null);
    this.pending.set(true);
    try {
      await save(patch);
      return true;
    } catch (error) {
      this.failure.set(error instanceof Error && error.message ? error.message : "Unable to save");
      return false;
    } finally {
      this.pending.set(false);
    }
  }
}
