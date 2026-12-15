// The composer's own error text for its toasts and inline alerts: an Error's full message (never a
// userMessage rewrite), anything else stringified. Kept local to the composer, unlike core's
// errorMessage, so these surfaces keep the wording they have always shown.
export function composerErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
