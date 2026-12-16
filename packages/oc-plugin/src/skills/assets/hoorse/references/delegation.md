# Delegation in OpenCode

Use a configured Agent. A new child uses the explicit model, the Agent's model, or the parent's
current model, in that order. Continuing with the same Agent keeps the child's current model
unless you pass a new one. Delegate within the current OpenCode service.

## Launch, follow up and wait

- `subagent` starts work asynchronously. Keep its `sessionID` and use it to continue the same child.
- Finished children archive automatically after ten minutes idle. A follow-up revives an
  auto-archived child; `subagent_archive` archives sooner.
- `group` tags a child for coordinated waits without suppressing per-child reports.
- `subagent_send({ sessionID, prompt })` steers the running turn by default. Pass `delivery: "queue"`
  to start a new turn after the current work. Either mode starts an idle child.
- Use `tools.delegation.subagent_wait({ sessionID })` or `{ group }` when you need results now.
  Running reports can still mean a child owns a background job. A wait can also return pending input.
- `subagent_status`, `subagent_list`, `subagent_cancel` and `subagent_archive` use the same Code Mode
  namespace. If `execute` is unavailable, use the equivalent `delegation_<name>` direct tool.
  Cancel interrupts work; archive retires the session tree.

A child starts in its parent's folder, including an existing worktree. Create new
worktrees in Git or OpenCode before starting a session there.

## Parent questions

A delegated child uses the native question tool when it needs a parent decision. Use the delegated
root's `sessionID`, the native `formID` and the notice's `requestSessionID` (the actual owner, which
may be a descendant):

    subagent_send({ sessionID, formID, requestSessionID, answer: { fieldKey: optionValue } })

Keep the owner unchanged when you look up the complete form and when you answer. If details are
truncated, call `tools.delegation.subagent_status({ sessionID, formID, requestSessionID })` first.
Use native option values, with arrays for multiselect. Escalate permissions and human-only forms;
do not invent an answer. An overflow notice means the view is incomplete and does not remove any
pending request. Inspect the native descendants and their forms if the notice cannot name one.

## Archive

Review the inspection before confirming with its `expectedTreeRevision`. Archive affects
sessions and their terminals, not the checkout. Unarchive requires the original folder to exist.
