export function automaticInput(kind: string) {
  return { opencodeImprovedInput: { type: "automatic" as const, kind } };
}

export function parentWorkInput(kind: "delegation-start" | "parent-send" = "parent-send") {
  return { opencodeImprovedInput: { type: "parent-work" as const, kind } };
}

/** Only direct human prompts and explicitly marked parent tasks start a new work budget. */
export function isNewWorkInput(metadata: unknown): boolean {
  if (typeof metadata !== "object" || metadata === null) return true;
  // Older transcripts retain their schedule metadata. Neither kind is a parent assignment.
  if ("automation" in metadata || "schedule" in metadata) return false;
  // OpenCode's `opencode.session.prompt` writes a user message naming the session that sent it.
  if ("sessionOrigin" in metadata) return false;
  if (!("opencodeImprovedInput" in metadata)) return true;
  const provenance = metadata.opencodeImprovedInput;
  return (
    typeof provenance === "object" &&
    provenance !== null &&
    "type" in provenance &&
    provenance.type === "parent-work" &&
    "kind" in provenance &&
    (provenance.kind === "delegation-start" || provenance.kind === "parent-send")
  );
}
