// Run by ws-outbound.test.ts under shadow-preload.ts: validates invalid payloads for every session
// message type, so shadow mode compares each precompiled validator's errors with arktype's.
import "@hoorse/protocol/arktype.config";
import type { SessionOutboundMessage } from "../../src/messages.js";
import { validateWSOutboundMessage } from "../../src/validation/ws-outbound.js";

// Every session message type: the record fails to typecheck if one is missing or extra.
const SESSION_OUTBOUND_TYPES = {
  "daemon.config.reload.response": true,
  "opencode.call.response": true,
  "opencode.call.cancel.response": true,
  "daemon.logs.list.response": true,
  "daemon.logs.delete.response": true,
  "daemon.logs.clear.response": true,
  "daemon.clients.subscribe.response": true,
  "daemon.clients.changed": true,
  get_daemon_config_response: true,
  file_explorer_response: true,
  file_download_token_response: true,
  "fs.entry.create.response": true,
  "fs.entry.delete.response": true,
  "fs.file.subscribe.response": true,
  "fs.file.update": true,
  directory_suggestions_response: true,
  "opencode.event": true,
  "opencode.events.gap": true,
  "opencode.events.subscribe.response": true,
  rpc_error: true,
  "file.upload.response": true,
  "daemon.get_status.response": true,
  "notifications.completion": true,
  "notifications.board": true,
  "machine.icon.response": true,
  "machine.snapshot.response": true,
  "machine.list.response": true,
  "machine.remote.snapshot.response": true,
  "usage.opendesign.get.response": true,
  "git.repos.response": true,
  "git.status.response": true,
  "git.diff.response": true,
  "git.branches.response": true,
  "git.commits.response": true,
  "git.commitDiff.response": true,
  "git.stage.response": true,
  "git.unstage.response": true,
  "git.discard.response": true,
  "git.commit.response": true,
  "git.branch.checkout.response": true,
  "git.stash.response": true,
  "git.sync.response": true,
  "git.worktree.unreachable.response": true,
  pong: true,
  "push.unregister.response": true,
  "subscription.release.response": true,
  status: true,
} satisfies Record<SessionOutboundMessage["type"], true>;

const payloads = [undefined, null, false, 0, "", [], {}, { requestId: 42, ok: "yes", error: null }];
const types = Object.keys(SESSION_OUTBOUND_TYPES);
for (const type of types) {
  for (const payload of payloads) {
    const result = validateWSOutboundMessage({ type: "session", message: { type, payload } });
    if (!result.success) {
      // Reading them has shadow mode compare each issue and the summary.
      void result.error.summary;
      void result.error.issues.map((issue) => [issue.code, [...issue.path], issue.message]);
    }
  }
}
console.info(`checked ${types.length} session message types`);
