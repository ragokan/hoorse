import { isRecord } from "../../shared/record.js";

// The automation that resumes a session after the pool's limit. Hoorse reads these too, so this
// module imports nothing beyond a shared guard.
export const POOL_RESUME_NAME = "Claude pool auto-resume";
export const POOL_RESUME_PROMPT =
  "[Automatic Claude quota recovery]\nThis is an automatic scheduled resume, not a new request from the user. Before doing any work, check the session history; count only user-authored messages, not automatic schedule messages. If any user message arrived after the usage-limit stop, do nothing: do not use tools, resume work, or create another schedule; end this turn immediately. Otherwise, resume the interrupted work in this session. Keep the same task and model; do not repeat completed work.";

/** Whether `value` is this plugin's pool resume for `sessionID`: a one-shot that prompts it. */
export function isOwnedPoolResume(value: unknown, sessionID: string): boolean {
  if (!isRecord(value) || !isRecord(value.trigger) || !isRecord(value.action)) return false;
  const { trigger, action } = value;
  return (
    value.name === POOL_RESUME_NAME &&
    value.sessionID === sessionID &&
    trigger.type === "at" &&
    action.type === "prompt" &&
    isRecord(action.to) &&
    action.to.session === sessionID &&
    action.prompt === POOL_RESUME_PROMPT
  );
}
