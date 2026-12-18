// What `trustme.agent.{settings,update,create,archive,archived,delete}` carry (trustme/daemon/agent-settings.ts).

export interface Appearance {
  glyph: string;
  color: string;
}

export interface AgentGoogle {
  gmail: boolean;
  calendar: boolean;
  /** Whose Google account automation turns use. */
  person?: string;
}

export interface AgentSettings {
  directory: string;
  name: string;
  owner: string;
  sharedWith: string[];
  archived: boolean;
  appearance?: Appearance;
  /** `provider/model` or `provider/model#variant`. */
  model: string;
  instructions: string;
  /** Where the daemon keeps the instructions; the app edits them wherever they are. */
  instructionsSource: "entry" | "file";
  browser: boolean;
  /** Web search and reading pages; image generation. */
  web: boolean;
  images: boolean;
  google: AgentGoogle;
  /** Folders of the agents this one may message. */
  messageAgents: string[];
  /** Only the owner edits; people it is shared with read. */
  canEdit: boolean;
  canShare: boolean;
  canArchive: boolean;
  /** The owner, for an agent the daemon can delete. */
  canDelete: boolean;
}

/** A partial update: only the fields that changed. A picture is a glyph + colour, or an uploaded image. */
export interface UpdateAgentInput {
  directory: string;
  name?: string;
  icon?: string;
  color?: string;
  image?: string;
  model?: string;
  instructions?: string;
  browser?: boolean;
  web?: boolean;
  images?: boolean;
  google?: { gmail?: boolean; calendar?: boolean; person?: string | null };
  messageAgents?: string[];
}

export type CreateAgentInput = Omit<UpdateAgentInput, "directory" | "browser" | "web" | "images" | "google" | "messageAgents">;

const isRecord = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value);
const strings = (value: unknown): string[] => (Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : []);

function parseAppearance(value: unknown): Appearance | undefined {
  if (!isRecord(value) || typeof value.glyph !== "string" || typeof value.color !== "string") return undefined;
  return { glyph: value.glyph, color: value.color };
}

/** The settings from a reply, or undefined when it is malformed. */
export function parseAgentSettings(value: unknown): AgentSettings | undefined {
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
    // An older daemon sends neither: a new agent has both on.
    web: value.web !== false,
    images: value.images !== false,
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
