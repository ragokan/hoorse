// The settings sheet's draft: what the person has typed and picked since opening it, and the partial update that
// sends only what changed.
import { signal } from "nsh";
import { joinModel, splitModel } from "./model-options";
import type { AgentSettingsView } from "@hoorse/protocol/trustme/views";
import type { UpdateAgentInput } from "./types";

/** A picture picked in the sheet: a glyph on a colour, or an uploaded image (a data URI). */
export type PictureChoice = { kind: "glyph"; glyph: string; color: string } | { kind: "image"; image: string };

export function createDraft(initial: AgentSettingsView) {
  const model = splitModel(initial.model);
  const name = signal(initial.name);
  const picture = signal<PictureChoice | null>(null);
  const modelId = signal(model.id);
  const variant = signal(model.variant ?? "");
  const instructions = signal(initial.instructions);
  const browser = signal(initial.browser);
  const web = signal(initial.web);
  const images = signal(initial.images);
  const gmail = signal(initial.google.gmail);
  const calendar = signal(initial.google.calendar);
  const googlePerson = signal(initial.google.person ?? "");
  const messageAgents = signal<readonly string[]>(initial.messageAgents);

  const sameList = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((item) => b.includes(item));
  const changes = (): Omit<UpdateAgentInput, "directory"> => {
    const input: Omit<UpdateAgentInput, "directory"> = {};
    if (name().trim() !== initial.name) input.name = name().trim();
    const pick = picture();
    if (pick?.kind === "glyph") Object.assign(input, { icon: pick.glyph, color: pick.color });
    if (pick?.kind === "image") input.image = pick.image;
    const nextModel = joinModel(modelId(), variant() || undefined);
    if (nextModel !== initial.model) input.model = nextModel;
    if (instructions() !== initial.instructions) input.instructions = instructions();
    if (browser() !== initial.browser) input.browser = browser();
    if (web() !== initial.web) input.web = web();
    if (images() !== initial.images) input.images = images();
    const google: NonNullable<UpdateAgentInput["google"]> = {};
    if (gmail() !== initial.google.gmail) google.gmail = gmail();
    if (calendar() !== initial.google.calendar) google.calendar = calendar();
    if (googlePerson() !== (initial.google.person ?? "")) google.person = googlePerson() || null;
    if (Object.keys(google).length > 0) input.google = google;
    if (!sameList(messageAgents(), initial.messageAgents)) input.messageAgents = [...messageAgents()];
    return input;
  };
  return {
    name,
    picture,
    modelId,
    variant,
    instructions,
    browser,
    web,
    images,
    gmail,
    calendar,
    googlePerson,
    messageAgents,
    changes,
    dirty: () => Object.keys(changes()).length > 0,
    valid: () => name().trim().length > 0,
  };
}

export type SettingsDraft = ReturnType<typeof createDraft>;