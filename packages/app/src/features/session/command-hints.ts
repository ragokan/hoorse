// The session's `/command` and `$skill` hints for its replies: while the chat can write, the folder's commands
// (the client's own and their
// aliases always among them) and skills, read through Core's command catalog (`HostStore.holdCommandCatalog`: the
// catalog query, its events and restarts); a press inserts the token into the session's composer
// (`editingSession.insertCommand`). Null while the chat can't write.
import { computed, effect, signal, untracked, type Accessor } from "nsh";
import type { CommandCatalog, HostStore } from "../../core";
import { CLIENT_COMMAND_NAMES, insertComposerCommand } from "../composer";
import { matchCommandLink, type CommandHints } from "../timeline";

export function createCommandHints(input: {
  host: HostStore;
  hostId: string;
  sessionId: string;
  directory: Accessor<string | undefined>;
  /** The chat can write (`folderIsActive(writable, folder)`). */
  enabled: Accessor<boolean>;
}): Accessor<CommandHints | null> {
  const catalog = signal<CommandCatalog | null>(null);
  effect(() => {
    const directory = input.directory();
    if (!input.enabled() || !directory) return;
    const held = untracked(() => input.host.holdCommandCatalog(directory));
    catalog.set(held.catalog);
    return () => held.release();
  });
  return computed(() => {
    if (!input.enabled()) return null;
    const current = catalog();
    const names: ReadonlySet<string> = new Set([...(current?.commands() ?? []), ...CLIENT_COMMAND_NAMES]);
    const skills: ReadonlySet<string> = new Set(current?.skills() ?? []);
    return {
      names,
      skills,
      insert: (token: string) => {
        if (untracked(input.enabled) && matchCommandLink(token, "markdown", { names, skills }))
          insertComposerCommand(input.hostId, input.sessionId, token);
      },
    };
  });
}