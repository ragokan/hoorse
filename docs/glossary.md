# Glossary

Use these names in prose and UI. Keep OpenCode's spelling in API identifiers.

| Term           | Meaning                                                                                                                                                |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Hoorse         | The product and installed name; see [permanent install identities](../UPDATE.md#installed-identities)                                                  |
| Hoorse daemon  | The app's host service; see [architecture](architecture.md)                                                                                            |
| OpenCode       | The one execution runtime                                                                                                                              |
| oc-plugin      | hoorse-oc-plugin, our OpenCode plugin (`packages/oc-plugin`); runtime ID `opencode-improved`; see [config and plugin](opencode.md#config-and-plugin)   |
| Host           | A machine reached through a Hoorse daemon; app identity is `serverId`                                                                                  |
| Session        | An OpenCode conversation, addressed in Hoorse by `(serverId, sessionID)`                                                                               |
| Subagent       | A native child session                                                                                                                                 |
| Nested child   | A child whose shown parent owns its read state; see [unread](data-model.md#unread)                                                                     |
| Agent          | An OpenCode definition other than the build and plan modes; capitalized when naming the setting. See [Agents](opencode.md#agents)                      |
| Mode           | build or plan, OpenCode's built-in primary agents; only Defaults picks one, and the picker does not list them                                          |
| Model          | The model selected for a session, with an optional native variant                                                                                      |
| Model provider | A native OpenCode model integration; see [accounts](accounts.md) for managed logins                                                                    |
| Folder         | The directory of a native Location; API spelling is `location.directory`                                                                               |
| Project        | OpenCode's repository/project identity                                                                                                                 |
| Worktree       | A Git worktree created outside Hoorse; its sessions group under their source Project                                                                   |
| Hidden project | A Project left out of Hoorse's lists by the user or as throwaway; see [data model](data-model.md#plugin-storage)                                       |
| Control folder | The host-wide plugin RPC folder, with MCP disabled; see [MCP](mcp-servers.md)                                                                          |
| Account        | A login selected for a session; see [accounts](accounts.md)                                                                                            |
| Side chat      | A native fork opened beside another session                                                                                                            |
| Unread         | A session's idle time past its viewed watermark, or a manual marker; a nested child has no unread state of its own; see [unread](data-model.md#unread) |
| Problem log    | The daemon's retained warning/error log, including plugin intake                                                                                       |

Use session and folder for the conversation and its directory. Use Agent for the selected
definition. A daemon WebSocket connection is a transport connection; qualify internal types
named `Session` so they cannot be confused with an OpenCode session.

Keep `HOORSE_*`, mobile package/bundle IDs and the repository's `@hoorse/*` scope unchanged
when referring to their installed identifiers.
