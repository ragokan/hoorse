import { rmSync } from "node:fs";

/** For a `using` declaration: removes the directory or file when the scope ends, however it ends. */
export function removeAfter(path: string): Disposable {
  return { [Symbol.dispose]: () => rmSync(path, { recursive: true, force: true }) };
}
