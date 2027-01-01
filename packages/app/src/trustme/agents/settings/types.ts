// What `trustme.agent.{settings,update,create,archive,archived,delete}` carry (trustme/daemon/agent-settings.ts).
import { isRecord } from "@hoorse/protocol/guards";
import type { AgentReach, AgentSettingsView, Appearance } from "@hoorse/protocol/trustme/views";

/** A partial update: only the fields that changed. A picture is a glyph + colour, or an uploaded image. */
export interface UpdateAgentInput extends Partial<Omit<AgentReach, "google">> {
  directory: string;
  name?: string;
  icon?: string;
  color?: string;
  image?: string;
  model?: string;
  instructions?: string;
  google?: { gmail?: boolean; calendar?: boolean; person?: string | null };
}

export type CreateAgentInput = Omit<UpdateAgentInput, "directory" | keyof AgentReach>;

const strings = (value: unknown): string[] => (Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : []);

function parseAppearance(value: unknown): Appearance | undefined {
  if (!isRecord(value) || typeof value.glyph !== "string" || typeof value.color !== "string") return undefined;
  return { glyph: value.glyph, color: value.color };
}

/** The settings from a reply, or undefined when it is malformed. */
export function parseAgentSettings(value: unknown): AgentSettingsView | undefined {
  if (!isRecord(value) || typeof value.directory !== "string" || typeof value.name !== "string") return undefined;
  if (typeof value.model !== "string" || typeof value.instructions !== "string") return undefined;
  const google = isRecord(value.google) ? value.google : {};
  const appearance = parseAppearance(value.appearance);
  return {
    directory: value.directory,
    name: value.name,
    owner: typeof value.owner === "string" ? value.owner : "",
    sharedWith: strings(value.sharedWith),
    archived: value.archived === true,
    ...(appearance ? { appearance } : {}),
    model: value.model,
    instructions: value.instructions,
    instructionsSource: value.instructionsSource === "entry" ? "entry" : "file",
    browser: value.browser === true,
    web: value.web === true,
    images: value.images === true,
    google: {
      gmail: google.gmail === true,
      calendar: google.calendar === true,
      ...(typeof google.person === "string" ? { person: google.person } : {}),
    },
    messageAgents: strings(value.messageAgents),
    canEdit: value.canEdit === true,
    canShare: value.canShare === true,
    canArchive: value.canArchive === true,
    canDelete: value.canDelete === true,
  };
}
