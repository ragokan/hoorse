# Notifications

The daemon decides which events notify and who receives them. Desktop notifications use the local
OS sender; Android remote push uses the Expo Push Service and FCM. Keep senders independent of
app tap routing. Tap data carries only `{ serverId, sessionID }`, or `{ serverId, board }` for a
[Board alert](#board-alerts). Trim IDs and open `/h/:serverId/s/:sessionID` directly, without a folder
lookup; host-only data opens the host root.

## Desktop delivery

The daemon owns completion retention, settlement and recipient choice. A desktop with an
OS sender (see [Presence](#presence)) displays `notifications.completion`,
a bounded, built notification with native turn identity. It ignores native
`session.execution.succeeded` events and does no settlement reads. Failure, permission and form
delivery reads the native events directly. Each connected host keeps its notification listener while
the window is hidden. Deduplicate desktop completions by native turn identity across listener
remounts, in memory only. Browser Notification APIs are not a product sender. A browser without
an OS sender heartbeats without one and does not suppress push as a desktop sender.

Check titled completions and previews, focused-session silence, hidden-window delivery and click
routing where supported. Verify actual macOS presentation with a test notification and check
System Settings: sender availability or acceptance does not establish authorization.

## Native delivery

Remote push and its tap path are Android-only. Push-enabled Android builds need the Firebase
configuration for the beta and production variants; see [Android setup](android.md).

Android re-creates the launch Activity with the intent that first created the task: from Recents,
from the launcher, and when a new tap brings the task back. When a notification tap started the
task, that intent is the old notification for as long as the task lives, so a tap handler must not
treat it as a new tap. Only the native side can distinguish a replay. Do not persist handled IDs:
the task can replay its intent for days, so a bounded list wears off.

Keep valid taps pending until the route shell and saved hosts are ready, the startup gate clears
and startup redirects have left `/`. If native supplies both callbacks and a retained response,
subscribe before reading that response on each mount. Deduplicate across remounts within the
process: claim the notification ID, not the session ID, before awaiting readiness, and acknowledge
the retained response only after dispatch. The latest waiting plain tap wins; if action responses
are queued, deliver them in order before the waiting plain tap.

Foreground pushes stay in the notification list without banner or sound, covering stale presence
without interrupting visible work. Keep the default channel aligned with registration; the sender
omits a channel ID so it cannot target a channel that has not been created.

After changing Android notification delivery or tap handling, check warm, cold and foreground taps,
duplicate callbacks, distinct taps for the same session, malformed data, host removal and UI
remounts. After `am kill` in the background, check a restore from Recents and from the
launcher, a new tap, and a restore again after later taps. After a crash in the foreground, check a
restore from Recents: the task has no Activity left, and Recents restarts it with the intent that
started the task. For a finished Activity in a live process, turn on Don't keep activities in
Android's developer options, leave the app, then come back from Recents and tap.

## Daemon sending

OpenCodePush owns native successful completions. A successful parent turn notifies after the plugin
proves its live subtree settled, including its native children; archived or closed branches retire.
A native child's completion or failure does not push or notify on desktop unless a native not-found
identifies its exact parent as missing. Timeouts, aborts and invalid replies do not establish
deletion. An invalidation that aborts an ancestry read does not make the session an independent
root; the next completion attempt reads the parent again. Settlement and delivery share the ancestry
result. The matching plugin's
[notification-settlement policy](../packages/oc-plugin/README.md#notification-settlement)
owns missing-folder retirement and proof diagnostics.

A shell command that never ends, such as a dev server, holds a finished turn for five minutes. Once
the root has been idle that long and only shell commands still run in its tree, the plugin's answer
counts them, and the turn's one finished notification goes out with "1 command still running" as its
body, on phone and desktop. A running turn, a subagent, a Code Mode script or any other job still
holds it, as does waiting input. The plugin measures the idle time from the native session, so a
restart of the daemon or OpenCode neither resets nor repeats it. When the command later ends and
wakes the session, that new turn notifies as any turn does.

A parent-routable question on a native child (one with `parentID`) goes to its parent agent, so the
daemon and desktop never notify for it, even when the plugin is unavailable; they read `parentID`
from the `session.get` they already make. A root's question notifies. Such a question never
displaces a queued or in-flight permission or human-only form: notification queues hold only the
latest event per session. A child's permission or human-only form still pages the human, once, but
under its root session's name: the daemon walks `parentID` to the top of the ancestry (an ancestor
that cannot be read ends the walk where it is, so a child whose parent is gone is its own root), and
the desktop does the same over its catalog. The push and the desktop notification name that root,
pressing it opens the root, and a client focused on the root or the child silences it. The root's
[Work card](work-card.md) lists the request under the child's title with a jump to the child, and the
sidebar rolls it up into the root's row. A root's own requests are unchanged. An escalation creates a
parent form and notifies there. Global forms do not notify.
[Presentation state](agent-lifecycle.md#presentation-state) uses the same rule without changing
native pending forms.

On failure, both senders read the target session's native schedule list. OpenCode publishes failure
after the plugin's recovery-creation attempt settles, so no schedule-change event or polling is
needed. An active plugin-owned Claude recovery with a valid native deadline suppresses the failure
notification without changing the native failed outcome. Unavailable, disabled, unsupported or
malformed reads keep the usage-limit or generic failure notification. A row owned only for
cancellation, without a safe deadline, cannot promise recovery or suppress delivery. Permission,
form and successful-completion notifications keep their normal rules.

The app's attention counts wait for the same settlement. The dock badge, Command Center folder
activity and a Side chat tab's unread dot leave out a session's unread completion while it or an
unarchived catalog descendant is busy or retrying, or owns a running job of any kind: shell, Code
Mode, subagent launch or media. OpenCode wakes the session when that work reports, so the completion
counts once, after its last turn; the sidebar shows Waiting meanwhile. Shell commands alone stop
counting five minutes after the tree's last turn, as the notification does: the session reads Ready
to review until it is opened, then Waiting while the command runs. The dock does not count a
nested child's unread, but still counts its human input and usage limit. A `needs_user` item counts
nowhere, in a root or a subagent: not its own row, its parent's row, the sidebar's status groups or the
dock. Needs input, failure and usage limit count at once. The phone app icon carries no badge, and the app shows no in-app
completion banner. See [`readSettledActivities`](../packages/app/src/core/model/status.ts).

Pending completions survive desktop arrival and departure and daemon restart. The private
`pending-completions.json` under `HOORSE_HOME` stores only session/turn identity and creation time:
up to 128 waiting records plus active work, with a logged expiry after 24 hours. Admission writes
the native event identity before any read or queue wait; its projected idle marker must still
match before binding native timestamps.

Reconcile native state on startup and re-read it before delivery: an acknowledged viewed watermark,
archive, deletion or a different native turn cancels the record. Local events invalidate or coalesce
proofs. Authorization failures, unavailable reads, timeouts and malformed proofs leave settlement
unknown and retry with bounded backoff. Shutdown aborts uncertain proofs and retains the outbox.
Slow proofs do not block input or failure delivery. Native/plugin jobs own model wakes;
notification observation never prompts a model.

Choose desktop and phone recipients at delivery using current presence, not presence at success.
After a desktop sender or Expo accepts a successful completion, later finishes of that session stay
quiet until the native viewed watermark reaches the notified turn's idle time. Opening the session
on another client can rearm delivery; submitting a prompt through the native API without viewing it
does not. A finish suppressed by presence or not accepted by either sender does not count. Failure,
permission and form rules are unchanged. The daemon keeps the most recent 2,048 notified session IDs and
idle times in memory, separate from the durable pending outbox. After a daemon restart, the next
finish can notify again even if the earlier finish is still unread.

OpenCode's event stream has no resume cursor, so what happens while the daemon is stopped or its
stream is down never arrives as an event. Each new stream, the first after daemon start included,
catches up and passes what it reads through the live path, so audience, presence, archive and
device rules apply unchanged:

- A session's last turn that succeeded or failed within 15 minutes before the reconnect and is
  still unread. The native idle marker's identity is the event identity, so a live event for the
  same turn is a duplicate. An older turn is passed over for good.
- Every permission request and form still pending in an unarchived session, whatever its age.
  Creating a request does not touch its session's update time. The daemon lists unarchived
  sessions and sends one folder-ordered inventory to the plugin's `sessions.pending.list`, which
  reads each running Location once. Deduplicate live events and repeat reads by native request
  and session identity. Keep that identity until answered or cancelled, subject to the store bounds
  below. An omitted request stays tracked because a moved session may list a different folder.
  An answer or cancellation before the read lands drops the request.

`observed-completions.json` under `HOORSE_HOME` keeps the catch-up start (10 seconds before the
last event delivered by a caught-up stream), up to 256 turns observed since that start and within
the window, and up to 512 pending request identities (least recently read evicted first). Without
the file, start at daemon launch: skip older turns and record already-pending requests silently.
Each read, including plugin reads, times out after 10 seconds. Failures retry with backoff from
the same start; each retry measures the window from its own read.

Discovery learns only session identity when new input invalidates completion; queued prompt contents
stay with that session's viewers. Passive attention notices are not new parent input.

Phone and desktop titles name the event and session. Use OpenCode's native prompt-derived title,
falling back to the folder name if blank. Android push uses a bounded, redacted session name in
the title and only the event reason in the body (plus the tool name for a permission request).
Reply text, question text, error messages and tool inputs stay off the relay, even after redaction. Confirmed pool
exhaustion uses the generic usage-limit reason, never its raw diagnostic; see
[presentation state](agent-lifecycle.md#presentation-state).

Desktop and in-app notifications stay local. They can include a bounded, redacted assistant
snippet or question, without a reason prefix. Errors use the generic fallback. Exclude prompts,
tool inputs and outputs, attachments, reasoning, raw error response bodies and fenced code.
Normalize and redact credential patterns before truncation.

Keep content within both grapheme and serialized byte budgets, leaving room for the provider
envelope under the [APNs](https://developer.apple.com/documentation/usernotifications/generating-a-remote-notification)
and [FCM](https://firebase.google.com/docs/cloud-messaging/customize-messages/set-message-type)
4 KiB limits. Never truncate routing identities to make a notification fit. The daemon reads a
completion's snippet from the native timeline; an unavailable timeline leaves the description
without one. That optional preview has a separate 500 ms budget; the final native target/read-state check
follows that read. A release deadline retains the record rather than accepting an unsent completion.
Permission/form work takes priority in the bounded pending queue.

Tokens have a daemon-wide 30-day lease, counted from the last connection (a renewal is written at most once a day),
and each keeps whether its device asked for Board alerts. Removing a host saves removal, revokes the token while
the connection is usable, then stops the host. A host removed while it is offline can keep notifying the device until
the lease ends. An uninstalled app receives nothing; Expo's `DeviceNotRegistered` answer then drops its token.
See `packages/server/src/server/push/index.ts`.

`packages/server/src/server/push/push-service.ts` sends bounded Expo batches. Request-level
failures are logged without retry or project regrouping. `DeviceNotRegistered` and
`InvalidCredentials` ticket errors revoke the affected token. Receipt polling is absent,
so receipt-only failures do not revoke tokens.

Enhanced push security uses `daemon.push.expoAccessToken` or `HOORSE_EXPO_ACCESS_TOKEN`.
Configuration takes effect when the daemon starts; follow [release restart rules](../UPDATE.md#deployment-execution).

## Board alerts

`push/board-alerts.ts` tells a device when a pull request of the owner's newly needs them: checks
failing, changes requested, or a review requested from them (the `checks-failing`,
`changes-requested` and `review-requested` reasons of [`board.mine`](board.md#reads-and-the-nav-row)). "Ready to merge" and
assigned issues stay quiet. It reads the plugin's `board.mine`, not OpenCode's events, so it shares the
Board's read cache and needs no `gh` setup of its own.

- **Who asks.** A device opts in for its [reader host](board.md#data) only, so two hosts on one `gh`
  account never alert the same device. A phone sends `register_push_token` with `boardAlerts: true`; a
  desktop heartbeats `boardNotifications` with `completionNotifications`. A missing key is a no, which is
  also what an older app sends. A daemon with an audience serves several people and has no Board alerts: the
  Board is the owner's. Every connection of a single-owner daemon is the principal `owner`, so a principal
  check cannot tell one person from another there.
- **When it reads.** Only while a flagged phone token or a fresh desktop exists, every five minutes with
  each timer set after the previous read ends, and no sooner than five minutes after the last read when
  devices come and go. A heartbeat or a registration wakes it. It skips a read the plugin answers with `gh` not ready.
- **What is new.** `board-alerts.json` under `HOORSE_HOME` keeps the `ref|reason` pairs of the last
  reading, at most 500. A pair the file lacks alerts; a pair that leaves is forgotten, so the same reason
  alerts again when it returns. A missing file or another `gh` account records the reading without alerting,
  so a restart or an account switch does not flood. A reading with errors or a stale one forgets nothing:
  the pull request it left out may still be failing. At most three alerts go out per read; the rest are
  recorded and never sent. The file is written before anything is sent, so a crash loses an alert and never
  repeats one.
- **Who hears it.** The completion presence rules apply: the desktop in use shows `notifications.board`
  and a phone stays quiet; an idle desktop shows it alongside the phone; a desktop whose sender refuses is
  dropped and the phone hears it. The message `id` includes the read time, so a pull request that fails
  again shows again.
- **What leaves.** The reason as the title; the body is `#702 <title> · <repo name>`, with the repository's
  name alone. The pull request's title goes over Expo like a session's name, so it is redacted first and
  then cut to 80 graphemes. `data` is `{ serverId, board }`, where `board` is the canonical
  `owner/repo#702` ref the tap opens, so the owner and repository do cross the relay; nothing else about
  the pull request does. Keep the serialized notification inside the 4 KiB budget above.

## Attention

A `needs_user` item in a session's [Work card](work-card.md) is read in the card's Attention section and
nowhere else: no push, no desktop notification, no sound, no sidebar status and no count on the Work
button or the phone toggle. The daemon does not read a session's work record for notifications. An agent
that must stop for a person asks with the question tool or raises a permission request, and those
notify as above.

## Presence

Clients heartbeat to the daemon with `focusedSessionID` and, when they have a live OS sender,
`completionNotifications` (and `boardNotifications`, when the device asked for [Board alerts](#board-alerts)). `focusedSessionID` names the session route
shown while the app is visible; a different host, a non-session route, window blur or app
backgrounding clears it, and a change sends a heartbeat immediately. Presence expires after three
minutes. On iOS and Android, foreground visibility is the activity signal: visible heartbeats
refresh activity and hidden heartbeats keep the last foreground time. Touches and typing need no
separate presence listener.

A recently active visible client focused on the target session suppresses push. A fresh desktop
heartbeat with a live OS sender remains eligible even when the user is idle. Recent desktop activity
suppresses phone push, including while backgrounded; an idle desktop can receive alongside phone
push. Mobile clients on other sessions or in the background do not suppress push: they have no local
OS sender. Revoking `session.read` drops notification presence, and a refused wire send never
accepts the pending completion.
