// Throwaway entry: the fixture app with the Files and panel features registered. Tests and
// screenshots open it; `nsh build src/features/files/dev/Entry.tsx -o .nsh/files-out` builds it.
// The test plays the host app to change the fixture's files as another program would:
// `app.host.send("files.touch", { path, content })` writes a file (`content: null` deletes it),
// `app.host.send("files.link", { status })` sets the fixture host's connection ("online", "offline",
// "connecting": the host reconnecting), `app.host.send("files.openLine", { path, lineStart? })` opens a
// file (at a line, as a Markdown link to a line does), `app.host.send("files.side-chat", { reason })` registers the
// session feature's New Side chat action (the panel's "+" menu), `app.host.send("files.fail-list", { path })` makes
// the host refuse to list that folder ("." is the root; null: none). Each file the host reads is recorded in Storage under
// `READS_RECORD_KEY` (`app.storage()`: the paths as asked). Add to chat (`composer.add-file`) has no composer
// here: a stand-in records each request in Storage under `ADD_TO_CHAT_RECORD_KEY` (`app.storage()`). Downloads
// never touch the disk: each one is recorded in Storage under `DOWNLOADS_RECORD_KEY` (`{ path, size }`, saved as
// the Mac saves, into /Users/demo/Downloads).
import { host, mount, signal, Storage } from "nsh";
import { createFixtureCore, fixtureLink, fixtureTransport } from "../../../core/fixtures";
import {
  addToChatCommand,
  configureDownloads,
  navigate,
  openInSidePanel,
  HoorseApp,
  registerAction,
  revealInFilesTab,
  type AddToChatRequest,
} from "../../../app";
import { registerFilesFeature } from "../register";
import { registerPanelFeature } from "../../panel";
import { addFilesFixture } from "./fixture-files";

const core = createFixtureCore();
addFilesFixture(core);
registerFilesFeature();
registerPanelFeature();

host.on<{ path: string; content: string | null }>("files.touch", (data) => {
  fixtureTransport(core).touchFile(data.path, data.content);
});
host.on<{ error: string | null }>("files.fail-delete", (data) => {
  fixtureTransport(core).deleteError = data.error;
});
host.on<{ enabled: boolean }>("files.delete-moves-to-trash", (data) => {
  fixtureLink(core).setDeleteMovesToTrash(data.enabled);
});
host.on<{ status: "online" | "offline" | "connecting" }>("files.link", (data) => {
  fixtureLink(core).setStatus(data.status);
});
host.on<{ path: string; lineStart?: number; lineEnd?: number }>("files.openLine", (data) => {
  openInSidePanel({
    scope: { hostId: "local", folder: "/Users/demo/code/aurora", sessionId: "ses_fx_idle" },
    target: { kind: "file", path: data.path, lineStart: data.lineStart, lineEnd: data.lineEnd },
  });
});

host.on<{ sessionId: string }>("files.goto", (data) => {
  navigate({ kind: "session", hostId: "local", sessionId: data.sessionId });
});

// Plays Changes' "Reveal in Files": `app.host.send("files.reveal", { path, expand })` asks the shell for
// the fixture folder's Files tab to reveal `path`; the shell's answer lands in Storage under
// `@hoorse:files-dev/reveal-taken` ("true" or "false").
host.on<{ path: string; expand?: boolean }>("files.reveal", (data) => {
  const taken = revealInFilesTab({ hostId: "local", folder: "/Users/demo/code/aurora", sessionId: "ses_fx_idle" }, data.path, { expand: data.expand });
  void Storage.setItem("@hoorse:files-dev/reveal-taken", String(taken)).catch(() => {});
});

// Plays the session feature's `session.side-chat` (session/side-chat.tsx), which the panel's "+" menu offers:
// `app.host.send("files.side-chat", { reason })` registers it with `reason` (null: it applies) and a later one changes
// it; `app.host.send("files.side-chat-off")` removes it. Each run is recorded in Storage under
// `SIDE_CHAT_RUNS_KEY` (the source that ran it: "menu").
const SIDE_CHAT_RUNS_KEY = "@hoorse:files-dev/side-chat-runs";
const sideChatReason = signal<string | null>(null);
const sideChatRuns: string[] = [];
let removeSideChat: (() => void) | null = null;
host.on<{ reason: string | null }>("files.side-chat", (data) => {
  sideChatReason.set(data.reason);
  removeSideChat ??= registerAction({
    id: "session.side-chat",
    reason: sideChatReason,
    run: (context) => {
      sideChatRuns.push(context.source);
      void Storage.setItem(SIDE_CHAT_RUNS_KEY, JSON.stringify(sideChatRuns)).catch(() => {});
    },
  });
});
host.on("files.side-chat-off", () => {
  removeSideChat?.();
  removeSideChat = null;
});

const READS_RECORD_KEY = "@hoorse:files-dev/reads";
const transport = fixtureTransport(core);
const readFile = transport.readFile.bind(transport);
const reads: string[] = [];
transport.readFile = (cwd, path, maxBytes) => {
  reads.push(path);
  void Storage.setItem(READS_RECORD_KEY, JSON.stringify(reads)).catch(() => {});
  return readFile(cwd, path, maxBytes);
};

let unreadable: string | null = null;
host.on<{ path: string | null }>("files.fail-list", (data) => {
  unreadable = data.path;
});
const listDirectory = transport.listDirectory.bind(transport);
transport.listDirectory = (cwd, path) =>
  path === unreadable ? Promise.reject(new Error("EACCES: permission denied, scandir")) : listDirectory(cwd, path);

const ADD_TO_CHAT_RECORD_KEY = "@hoorse:files-dev/add-to-chat";
const addedToChat: AddToChatRequest[] = [];
addToChatCommand.handle((request) => {
  addedToChat.push(request);
  void Storage.setItem(ADD_TO_CHAT_RECORD_KEY, JSON.stringify(addedToChat)).catch(() => {});
  return true;
});

const DOWNLOADS_RECORD_KEY = "@hoorse:files-dev/downloads";
const downloaded = new Map<string, number>();
configureDownloads({
  directory: "/Users/demo/Downloads",
  mode: "save",
  saveFile: async ({ directory, fileName }) => `${directory}/${fileName}`,
  fs: {
    mkdir: async () => {},
    writeFile: async (path, data) => {
      downloaded.set(path, data.byteLength);
      const record = [...downloaded].map(([saved, size]) => ({ path: saved, size }));
      await Storage.setItem(DOWNLOADS_RECORD_KEY, JSON.stringify(record));
    },
  },
});

mount(() => <HoorseApp core={core} />);