Use OpenCode's native sessions and configured Agents. opencode-improved extends the single
`subagent` tool; OpenCode owns execution, history and background jobs. Local delegation works
without a Hoorse daemon. Read tool descriptions for current arguments and output schemas.

## Delegation

Choose an Agent that permits subagent execution. Use the user's named Agent when supplied;
otherwise choose from the configured catalog for the task. The native `general` and `explore`
subagents are available unless disabled in OpenCode config.
An optional model is `provider/model#variant`; `tools.opencode.models` discovers available
models (find it with `search`). Agent permissions and human-only forms remain in force.

Brief the child with the task, relevant paths, acceptance checks and its edit boundary. For a
read-only opinion, explicitly forbid file changes. For independent coding, define file ownership
and tell the child other agents may be working in the same folder.

`subagent` returns a `sessionID`. Keep it. Continue the same
child with that ID, or use `subagent_send`; do not create a second child to retry an uncertain
launch. Reconcile its status/operation first. If a child or group wait returns
`pending-input`, answer eligible questions or escalate human-only requests; the child stays alive.
Every child runs asynchronously; ordinary children report each idle period. Inside `execute`, use
`tools.delegation.subagent_wait({ sessionID })` and `tools.delegation.subagent_status` (the direct
`delegation_subagent_wait` and `delegation_subagent_status` if `execute` is denied) when you need an
immediate result after resolving input.
See [delegation](references/delegation.md) for answering, placement, waiting and cleanup.

## Reading, waiting and cleanup

The read, wait, cancel and archive tools are not direct tools. Call them inside `execute`, as
`await tools.delegation.<name>(input)`: `subagent_status`, `subagent_wait`, `subagent_list`,
`subagent_cancel` and `subagent_archive`. The catalog lists only `subagent_status` and `subagent_wait`; find the others with
`search({ namespace: "delegation" })` and call the path it returns. Each returns JSON text, so `JSON.parse` it when you need a field, and a script can read
several at once with `Promise.all`:

```js
const [list, status] = await Promise.all([
  tools.delegation.subagent_list({}),
  tools.delegation.subagent_status({ sessionID }),
]);
return JSON.stringify({ tree: JSON.parse(list), status: JSON.parse(status) });
```

`subagent` (launch) and `subagent_send` stay direct tools. Launch and send with separate tool calls,
not from a script.

If the session's Agent denies `execute`, OpenCode lists the same tools directly instead, named by the
namespace and the tool joined with `_`: every `tools.delegation.<name>` in this skill is then
`delegation_<name>` (`delegation_subagent_wait`). Call them as ordinary tools; the arguments are the
same. Web tools follow the native catalog: read a page with `fetch` inside `execute`; search with
direct `websearch` when offered, else `tools.websearch` inside `execute`.

A child needing a parent decision uses the native question tool with a concise question and options;
the parent answers an eligible form or escalates to the human. A final child report starts with
`DONE`, `BLOCKED: <what>` for a non-form blocker, or `FAILED: <why>`, then its evidence. When another
session started your task, report in the same form. Read the evidence before accepting a result;
distinguish tests the child ran from checks it only inspected.

To message another session, which is not your child, call OpenCode's
`tools.opencode.session.prompt({ sessionID, text })` inside `execute`, and only when the user asks for it.
`tools.opencode.session.create` starts a new one.
