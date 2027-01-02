// What the Trustme daemon's `trustme.*` RPCs answer with, as the daemon writes it and the app reads it. The app still
// checks each reply, so a malformed one can't break a screen (its parsers keep only these fields).

/** An uploaded profile picture's limit. */
export const AVATAR_MAX_BYTES = 96 * 1024;

export interface PersonView {
  id: string;
  name: string;
  /** A `data:image/…` URI. */
  avatar?: string;
}

export interface AgentIcon {
  /** The picture, a `data:image/…` URI. */
  override?: string;
  color?: string;
  /** Names the `override` picture, for an app that says which it has (`trustme.agents.list`). */
  picture?: string;
}

export interface LastMessage {
  /** Plain text, at most 140 characters. */
  text: string;
  time: number;
  role: "user" | "assistant";
  /** The person who sent a user message, when a person did. */
  author?: string;
}

/** An agent's main conversation, as the caller stands to it. */
export interface AgentActivity {
  lastMessage?: LastMessage;
  /** A turn runs in the main conversation. */
  running: boolean;
  /** Permission requests and questions waiting in the agent's sessions. */
  needsYou: number;
  /** Replies in the main conversation the caller hasn't read. */
  unread: number;
}

export interface AgentView {
  /** The agent's folder on the host. */
  directory: string;
  name: string;
  icon?: AgentIcon;
  /** The one person who owns the agent. */
  owner: string;
  /** The people besides its owner who see and use it; the owner chooses them. */
  sharedWith: string[];
  /** The main conversation; absent until `trustme.agent.main` creates it. */
  mainSessionId?: string;
  activity: AgentActivity;
}

/** A glyph on a colour. */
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

/** What an agent may use. */
export interface AgentReach {
  browser: boolean;
  /** Searching the web and reading a page. */
  web: boolean;
  /** Making pictures. */
  images: boolean;
  google: AgentGoogle;
  /** Folders of the agents this one may message. */
  messageAgents: string[];
}

export interface AgentSettingsView extends AgentReach {
  directory: string;
  name: string;
  owner: string;
  sharedWith: string[];
  archived: boolean;
  appearance?: Appearance;
  /** `provider/model` or `provider/model#variant`. */
  model: string;
  instructions: string;
  /** Where the instructions are kept: the agent's entry, or the AGENTS.md in its folder. */
  instructionsSource: "entry" | "file";
  /** Only the owner edits; people it is shared with read. */
  canEdit: boolean;
  canShare: boolean;
  canArchive: boolean;
  canDelete: boolean;
}

/** An archived agent the caller owns; nobody else's are listed. */
export interface ArchivedAgentView {
  directory: string;
  name: string;
  icon?: Omit<AgentIcon, "picture">;
  /** 0 when it was archived before the time was kept. */
  archivedAt: number;
}

/** What a person changes of their own profile; a null avatar removes the picture. */
export interface ProfileUpdate {
  name?: string;
  avatar?: string | null;
}

/** A provider the instance calls with a key. No reply carries the key. */
export interface ProviderView {
  /** The provider's id in the instance (`google`, `aigateway`). */
  id: string;
  /** Ready to use: its key is saved, or, needing none, the host has its address. */
  configured: boolean;
  /** The household sets a key for it; the AI Gateway holds its own. */
  needsKey: boolean;
  /** Its test makes a billed call: the app asks first. */
  costsMoney: boolean;
  lastTest?: { ok: boolean; at: number; error?: string };
}

/** The caller's own Google account. */
export interface GoogleConnectionView {
  email: string;
  services: ("gmail" | "calendar")[];
  connectedAt: number;
  /** `needs_reconnect`: Google stopped trusting the sign-in, so the person signs in again. */
  status: "connected" | "needs_reconnect";
}

/** An agent that may use the Google account. */
export interface AgentGoogleUse {
  directory: string;
  name: string;
  gmail: boolean;
  calendar: boolean;
}

export interface GoogleView {
  connection: GoogleConnectionView | null;
  /** The agents the caller can see that have Gmail or Calendar on. */
  usedBy: AgentGoogleUse[];
}

/** A device the caller signed in with. */
export interface DeviceView {
  id: string;
  name: string;
  platform: string;
  createdAt: number;
  lastSeenAt?: number;
  /** The device asking. */
  current: boolean;
}

/** `/trustme/bootstrap.json`, which the web app reads before it connects. */
export interface WebBootstrap {
  serverId: string;
  /** The daemon's static key, in the pairing payload's encoded form. */
  e2eePublicKey: string;
  daemonVersion: string;
  me: PersonView;
}
