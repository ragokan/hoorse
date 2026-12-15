import "@hoorse/protocol/arktype.config";
import { readFile, rm } from "node:fs/promises";
import path from "node:path";
import { type } from "arktype";
import { redactText } from "@hoorse/protocol/problem-log";
import { writePrivateFileAtomic } from "./private-files.js";

// Why the last start failed, kept until a start succeeds, so `hoorse daemon status` can say why a
// daemon that refused to start is stopped. The message is kept as redacted text.
const FILE = "last-start-failure.json";
const StartFailureFile = type({ at: "string", message: "string" });

export interface StartFailure {
  at: string;
  reason: string;
}

export async function recordStartFailure(
  hoorseHome: string,
  error: unknown,
  at = new Date(),
): Promise<void> {
  // Annotated, so ArkType's precompiler can tell no Type is read.
  const described: { message: string } | null = error instanceof Error ? error : null;
  const message = redactText(described ? described.message : String(error));
  await writePrivateFileAtomic(
    path.join(hoorseHome, FILE),
    `${JSON.stringify({ at: at.toISOString(), message })}\n`,
  );
}

export async function clearStartFailure(hoorseHome: string): Promise<void> {
  await rm(path.join(hoorseHome, FILE), { force: true });
}

/** The last start failure, or null when the last start succeeded or the record is unreadable. */
export async function readStartFailure(hoorseHome: string): Promise<StartFailure | null> {
  try {
    const record = StartFailureFile.assert(
      JSON.parse(await readFile(path.join(hoorseHome, FILE), "utf8")),
    );
    return { at: record.at, reason: record.message };
  } catch {
    return null;
  }
}
