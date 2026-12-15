# QA

Show that the requested behavior works, adjacent behavior still works, and the evidence covers
the platforms and runtime boundaries the change affects.

## Evidence

Record the app, daemon and plugin revisions, the native OpenCode version, commands, exit codes
and relevant output. For UI checks, identify the export or installed artifact you ran.
Save screenshots or video of loading, failure and recovery states, and inspect them yourself.
Keep raw logs beside an agent's summary. Redact credentials and private code.

A bug fix needs a check that fails on the old code for the reported reason. A feature needs a
check through its public interface. Mocking the boundary under repair does not verify it.
See [testing.md](testing.md) for runners, isolation and the [CI gate](testing.md#ci).

## Runtime boundaries

| Change                                     | Evidence needed                                                                                            |
| ------------------------------------------ | ---------------------------------------------------------------------------------------------------------- |
| Store, subscriptions, routing or reconnect | Real daemon plus isolated OpenCode, event/read counts, gap/reset/disconnect behavior                       |
| Plugin policy, delegation or native data   | Composed plugin on the harness service; fake model for a scripted turn                                     |
| Account integration                        | Isolated broker/API tests, then authorized native integration QA; state what real sign-in remains untested |
| UI                                         | App fixture with real transport, visible success/error/retry states and inspected screenshots              |
| Native view, permissions or lifecycle      | Rebuilt native app on the affected device; browser evidence is insufficient                                |
| Packaging or service launch                | Built artifact on its target OS, installed service environment and post-start checks                       |

Check [service mode/version behavior](opencode.md), [host identity and connections](connected-hosts.md),
[admission](security.md) and
[wire compatibility](protocol-compatibility.md) when the change crosses them. A fake model verifies
the runtime path without authenticating a user's account; it does not prove a real model integration.

## UI and performance

Use [design.md](design.md) as the visual reference. Exercise first load, slow responses and nearby
surfaces, not only a warm successful flow. Session-list work also affects children, archive and
navigation. For Git-related changes, check worktrees and the diff-stat pill where present.

For a hot path, include before/after measurements at the same viewport and workload. Distinguish
transport latency, app-side work and native layout/paint. [development.md](development.md#logs-and-profiling)
owns profiling setup. Native text, iPad rotation, keyboard and background/resume need device checks.

## Platform coverage

Record what you ran:

| Target                  | Covered | Build / device / limits |
| ----------------------- | ------- | ----------------------- |
| macOS daemon + OpenCode |         |                         |
| Packaged macOS app      |         |                         |
| iPad                    |         |                         |
| Android phone           |         |                         |

Record any browser-harness runs separately as development/test evidence, not as coverage
of a shipped browser app.

A simulator install does not prove an unlocked physical device's interaction. Use [android.md](android.md) and the NSH app's device tests
(`packages/app/scripts/device-test.sh`), then list remaining native/packaged/deployed checks explicitly.
