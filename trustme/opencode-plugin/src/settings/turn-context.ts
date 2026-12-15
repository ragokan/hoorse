// The turn's author for the model (INTERFACES.md §9): "Sent by <name>." and that person's personal instructions, added
// to a request as the last system part, so the cached prefix before it stays the same while the author does. Names come
// from <root>/daemon/people.json and instructions from <root>/daemon/people-instructions.json, both host config, read
// per request so an edit applies at once. A turn no person started (an automation) gets neither.
import type { Plugin } from "@opencode/plugin";
import type { Registration } from "@opencode/plugin/promise/registration";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { authorFromMetadata } from "./author";

async function readJson(path: string): Promise<unknown> {
  try {
    return JSON.parse(await readFile(path, "utf8"));
  } catch {
    // Missing or unreadable host config: the person is named by id and has no instructions.
    return undefined;
  }
}

const field = (value: unknown, key: string): unknown =>
  value !== null && typeof value === "object" ? (value as Record<string, unknown>)[key] : undefined;

/** The system text for a turn by `author`. */
export async function turnContextText(root: string, author: string): Promise<string> {
  const people = field(await readJson(join(root, "daemon", "people.json")), "people");
  const person = Array.isArray(people)
    ? people.find((entry) => field(entry, "id") === author)
    : undefined;
  const name = field(person, "name");
  const shown = typeof name === "string" && name.trim() ? name.trim() : author;
  const instructions = field(
    await readJson(join(root, "daemon", "people-instructions.json")),
    "instructions",
  );
  const body = field(field(instructions, author), "body");
  const parts = [`The latest message was sent by ${shown}.`];
  if (typeof body === "string" && body.trim())
    parts.push(
      `${shown}'s personal instructions, for the messages ${shown} sends:\n${body.trim()}`,
    );
  return parts.join("\n\n");
}

export async function registerTurnContext(
  ctx: Plugin.Context,
  root: string | undefined,
): Promise<Registration | undefined> {
  if (root === undefined) return undefined;
  return ctx.session.hook("context", async (input) => {
    const last = input.messages.toReversed().find((message) => message.role === "user");
    const author = authorFromMetadata(last?.metadata);
    if (author === undefined) return;
    input.system.push({ type: "text", text: await turnContextText(root, author) });
  });
}
