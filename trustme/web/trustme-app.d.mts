/** Calls `build(dir)` with the app folder copied to `dir`, Trustme's manifest in its nsh.json; removes the copy after. */
export function withTrustmeApp<T>(
  appDir: string,
  build: (dir: string) => T | Promise<T>,
): Promise<T>;
