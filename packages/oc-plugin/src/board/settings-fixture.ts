// A Board settings file for a test: a temp dotenv file the plugin options name, a clock the test moves and the log
// lines the plugin wrote. The made-up token and owners go in the `content`; nothing here reads a real file.
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { configureBoardEnv, resetBoardEnv } from "./env";

const roots: string[] = [];

/** The settings file with `content` (null: no file), configured as the plugin options would be. */
export async function boardSettings(content: string | null, options: Record<string, unknown> = {}) {
  const dir = await mkdtemp(join(tmpdir(), "board-settings-"));
  roots.push(dir);
  const file = join(dir, ".env");
  if (content !== null) await writeFile(file, content);
  const clock = { t: Date.now() };
  const logged: Record<string, unknown>[] = [];
  const configure = (over: Record<string, unknown> = {}) =>
    configureBoardEnv(
      {
        boardEnvFile: file,
        boardTokenKey: "BOARD_TOKEN",
        boardOwnersKey: "BOARD_OWNERS",
        ...options,
        ...over,
      },
      { now: () => clock.t, log: (entry) => void logged.push(entry) },
    );
  configure();
  return {
    file,
    clock,
    logged,
    configure,
    /** A new content for the file, and a minute and a second on, so it is looked at again. */
    async change(next: string) {
      await writeFile(file, next);
      clock.t += 61_000;
    },
  };
}

/** For `afterEach`: forget the options and remove the files. */
export async function cleanupBoardSettings() {
  resetBoardEnv();
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
}
