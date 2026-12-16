import { createHash } from "node:crypto";
import { mkdir, readFile, realpath } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { ArkErrors } from "arktype/runtime";
import { writeFileAtomicSync } from "cc-proxy/control";
import { ServiceRegistration } from "#aot/src/runtime/runtime.schema.js";
import { registrationFile } from "../runtime/registration-file";
import { controlFolder } from "../shared/control-folder";
import { marksDirectory, marksSource } from "./marks-local";
import { AnnotationError } from "./policy";

/** Bind the sidecar to this native service registration without putting its path on the wire. */
export async function publishMarksSource(database: string) {
  if (database === ":memory:") return;
  const file = registrationFile();
  const registration = await readFile(file, "utf8");
  const record = ServiceRegistration(JSON.parse(registration));
  if (record instanceof ArkErrors || record.pid !== process.pid) return;
  const source = marksSource(dirname(database), file, registration);
  writeFileAtomicSync(source.path, source.prefix + basename(database), { mode: 0o600 });
}

/** OpenCode 2.5.1 resolves relative overrides inside its XDG data directory. */
export async function marksDatabase(version: string) {
  const override = process.env.OPENCODE_DB;
  if (override === ":memory:") return override;
  const sharedDefault = /^(?:1|true)$/.test(process.env.OPENCODE_DISABLE_CHANNEL_DB ?? "");
  if (override === undefined && !sharedDefault && !/^\d+\.\d+\.\d+$/.test(version))
    throw new AnnotationError("marks_unavailable", "Session marks are unavailable");
  const data = process.env.XDG_DATA_HOME || join(homedir(), ".local/share");
  // Resolve the existing native file without opening it. Symlink aliases must use one pin cap.
  const native = await realpath(resolve(data, "opencode", override ?? "opencode.db"));
  const directory = marksDirectory(controlFolder());
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const hash = createHash("sha256").update(native).digest("hex");
  return join(directory, `${hash}.sqlite`);
}
