/** The errno `code` a failed file or process call carries (`ENOENT`, `EEXIST`), or undefined. */
export function errorCode(error: unknown): string | undefined {
  const code: unknown =
    typeof error === "object" && error !== null ? Reflect.get(error, "code") : undefined;
  return typeof code === "string" ? code : undefined;
}

/** True when the path a call named is not there. */
export function isNotFound(error: unknown): boolean {
  return errorCode(error) === "ENOENT";
}
