/**
 * Whether a form is a native question the plugin routes to the session's parent agent, as the
 * plugin's answer authority does. Unknown and other forms still page the human.
 */
export function isParentQuestion(form: unknown): boolean {
  if (typeof form !== "object" || form === null) return false;
  const metadata = (form as { metadata?: unknown }).metadata;
  if (typeof metadata !== "object" || metadata === null || Array.isArray(metadata)) return false;
  const { kind, humanOnly } = metadata as { kind?: unknown; humanOnly?: unknown };
  return kind === "question" && humanOnly !== true;
}
