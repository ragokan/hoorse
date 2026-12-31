// The model of an agent's chats. A chat keeps a model it once got, and nothing in a Trustme chat can change it: Settings
// moves the open ones to the agent's model, and a chat restored from the archive takes it.
import type { HostStore, ModelRef, SessionInfo } from "../../../core";
import { sameDirectory } from "../types";
import { splitModel } from "./model-options";
import { readAgentSettings } from "./rpc";

/** The level a chat gets when the agent's settings leave it at Default (resolveEffort, features/composer). */
const DEFAULT_LEVEL = "high";

function modelRef(saved: string): ModelRef {
  const { id, variant } = splitModel(saved);
  const slash = id.indexOf("/");
  return { providerID: id.slice(0, slash), id: id.slice(slash + 1), ...(variant ? { variant } : {}) };
}

/** A chat without a model follows the agent already. */
function onAnother(chat: SessionInfo, wanted: ModelRef): boolean {
  const { model } = chat;
  return !!model && (model.providerID !== wanted.providerID || model.id !== wanted.id || (model.variant ?? DEFAULT_LEVEL) !== (wanted.variant ?? DEFAULT_LEVEL));
}

/** The agent's open chats on another model than `saved` (tracked). */
export function chatsOnAnother(host: HostStore, directory: string, saved: string): SessionInfo[] {
  const wanted = modelRef(saved);
  return host.sessions().filter((chat) => !chat.parentID && !chat.time.archived && sameDirectory(chat.location.directory, directory) && onAnother(chat, wanted));
}

export async function moveChats(host: HostStore, chats: readonly SessionInfo[], saved: string): Promise<void> {
  const results = await Promise.allSettled(chats.map((chat) => host.setModel(chat.id, modelRef(saved))));
  if (results.some((result) => result.status === "rejected")) throw new Error("The settings are saved, but not every chat got the new model. Save again to finish.");
}

/** Gives a chat restored from the archive its agent's model. When that fails, Settings still offers to move it. */
export async function takeAgentModel(host: HostStore, sessionId: string): Promise<void> {
  try {
    const chat = await host.api.getSession(sessionId);
    if (!chat.model) return;
    const wanted = modelRef((await readAgentSettings(host.api, chat.location.directory)).model);
    if (onAnother(chat, wanted)) await host.setModel(sessionId, wanted);
  } catch (error) {
    console.warn("[trustme] a restored chat kept its model", error);
  }
}
