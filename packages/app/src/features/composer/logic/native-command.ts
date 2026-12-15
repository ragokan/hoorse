// A message that begins with `/name` is a command, whether or not OpenCode knows the name; native skills are prompt attachments,
// named in a message as `$id` (skill-mention.ts), and the skill catalog is read only for a message
// that has a `$word` to check.
import { resolveSkillMention, skillMentionCandidates } from "./skill-mention";

export interface SkillMention {
  id: string;
  mention: { start: number; end: number; text: string };
}

export type NativeSubmission =
  | { kind: "prompt"; text: string; skills: SkillMention[] }
  | { kind: "command"; name: string; text: string; skills: SkillMention[] };

// A message that begins with `/name` is a command, whether or not OpenCode knows the name.
const COMMAND = /^\/([^\s/"']+)(?:\s+([\s\S]*))?$/;

export function isNativeComposerCommand(text: string): boolean {
  return COMMAND.test(text.trim());
}

/** The text whose `$word`s may attach skills: a command's arguments, or the whole prompt. */
function mentionText(text: string, command: RegExpExecArray | null): string {
  return command ? (command[2] ?? "") : text;
}

/** Whether the send must read the folder's skills: the text has a `$word` that could name one. */
export function needsSkillCatalog(text: string): boolean {
  return skillMentionCandidates(mentionText(text, COMMAND.exec(text.trim()))).length > 0;
}

/**
 * How a prompt goes out (submitNativeComposerPrompt without the transport): `skills` is the folder's catalog, read
 * when `needsSkillCatalog` says so (empty otherwise).
 */
export function routeNativeSubmission(text: string, skills: readonly { id: string }[]): NativeSubmission {
  const command = COMMAND.exec(text.trim());
  const body = mentionText(text, command);
  const candidates = skillMentionCandidates(body);
  const mentions = candidates.length ? skillMentions(candidates, skills) : [];
  if (!command) return { kind: "prompt", text, skills: mentions };
  return { kind: "command", name: command[1]!, text: body, skills: mentions };
}

function skillMentions(candidates: ReturnType<typeof skillMentionCandidates>, skills: readonly { id: string }[]): SkillMention[] {
  const ids = new Set(skills.map((skill) => skill.id));
  return candidates.flatMap(({ start, word }) => {
    const id = resolveSkillMention(word, ids);
    if (id === undefined) return [];
    const token = `$${id}`;
    return [{ id, mention: { start, end: start + token.length, text: token } }];
  });
}