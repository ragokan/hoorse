# Connected hosts

The app is the only part of Hoorse that knows more than one host. Each saved host is one daemon
the app reaches directly, including a daemon on this device. TCP routes can use a LAN address or
a Tailscale name, optionally with TLS. A host can have backup routes (see [Routes](#routes)). A daemon knows only itself, its OpenCode
service and its [clients](permissions.md#connected-clients); it never connects to another daemon.

OpenCode services do not reach each other: a subagent runs on its parent's host.

An unavailable host must not gate another host's connection, catalog or local daemon requests.
Startup starts saved hosts independently; a saved offline selection stays selectable while the
sidebar offers hosts that answered.

## Routes

A host has an ordered list of routes: its primary address, then any backups you add on this
device. Every attempt, from the saved-host check or the live client's reconnect, starts the
primary at once and each backup one second later, or as soon as the route before it fails
(`ROUTE_STAGGER_MS` in `packages/client/src/route-dialer.ts`). A LAN address, a private IP or
`.local` name, starts 300 ms after the route before it, and the next route 300 ms after it
(`LAN_ROUTE_STAGGER_MS`). Only the first route to open is used for hello; the other sockets
close. The dial fails if no route opens. The one-second stagger gives a
cold Tailscale open (0.6–1.1 s on the phone) time to win before the next backup starts; tune it
from recorded per-route open times. A new backup goes after the backups of its kind: LAN
addresses, then Tailscale, then the rest (`backupRank`), so a tunnel that may take a second to
answer comes last.

Open **Settings → Saved hosts → a host → Addresses** to manage routes. **Connected** marks the
route carrying the session; the host list shows **via backup** when it isn't the primary. To
remove a backup and its token, choose **Actions → Remove** for that address and confirm.

A backup must be end-to-end encrypted to the daemon's pinned key, or an address on the tailnet or
this device (`backupRouteIssue`). An encrypted address may skip TLS: the host's address on your
home network, typed as `192.168.0.20:3737`, dials plain `ws://`, and the channel keeps everything
but its metadata private. A Cloudflare Access service token needs `wss://` (`routeHeadersIssue`) and a WebSocket transport
that can attach request headers. The default WebSocket transport cannot, so token-protected
routes are unusable with it. The app never sends or loads route headers without TLS. What each one exposes is in [encrypted routes](security.md#encrypted-routes).

Add backup address checks the address before it saves it. It reads the daemon key from
`server_info` over the route carrying the session, connects through the new address alone with
that key and a one-off client id, so the daemon doesn't move the live session to the check, and
requires the same server id. It is on while the host is online through a route that can vouch for
the key (Tailscale, this device, TLS or an encrypted address, never plain LAN:
`pinningRouteIssue`) and while the daemon reports its key in `server_info` (`e2eePublicKey`). A
plain primary's own address is refused before the check. Adding an address again pins a changed
key in place, the first address included, and keeps its access token.

Move up reorders the routes, so a backup can become the primary; a route moves only past one that
can be a backup, so a plain LAN primary stays first. For a phone that is usually home, put the
encrypted LAN address first: the handshake runs on the phone's own crypto, so it opens as fast as
a healthy Tailscale and never waits on Tailscale's 15–20 s post-idle stalls. Away from home it
usually gets no answer, and the next route starts 300 ms after it began. With Wi-Fi gone, the
session moves to whichever backup answers first, Tailscale or a tunnel, once the app notices the
dead socket.

A phone has no other crypto: if its native module is missing or fails its self-check, it dials no
encrypted address ([security](security.md#encrypted-routes)). Settings shows the refusal on each
affected address. Unencrypted addresses keep working, and a host with only encrypted addresses
reports the refusal instead of Offline. A client's routes are fixed when it is built, so changing them reconnects the host once
and it shows Connecting briefly.

The app does not switch between routes, with one exception: a session admitted on a backup
checks the primary after 30 s, 1, 2 and 5 minutes, then every 5 minutes, only while the app is in
front, and moves to it when the client is idle (`returnToPrimary` in
`packages/client/src/daemon-client.ts`). A LAN primary is retried this way on whatever network the
device is on. The move uses one hello on the already-open primary socket rather than a new dial. It counts as
a new connection for data refresh, even without a visible Connecting phase.

A failure on one route is evidence. On every connect through a route that can vouch for the key
(Tailscale, this device, TLS or an encrypted route: `pinningRouteIssue`), whichever route won, the
app compares each encrypted route's pin with that session's `e2eePublicKey`. An encrypted LAN
primary is checked this way from the Tailscale backup that wins when its handshake fails; a plain
LAN session checks nothing. A different key is the only source of "key changed": the route's row
shows it once, as its error, while it can still be fixed by adding the address again. A route
whose handshake fails with `e2ee_handshake_failed` shows a muted "Couldn't verify" instead,
because anything on its path can fake that failure. The note clears when that route wins, a
later attempt ends another way, or a trusted session confirms the pin.

Hosts, their routes, names and colours are stored on this device only, so they sit under This
device, apart from the host's own pages (the app's settings scope). On Android, saved hosts are
excluded from device backups ([security](security.md#network-and-admission)).

Add host's Direct connection refuses a Host holding `://` and points to Advanced → URI, which reads
a connection URI's SSL and password; trimming the URI to its host and port would drop them
(`directConnectionHostIssues`).

**One connection per host.** A host is identified by its daemon's `serverId`, not its address.
An address you enter in Add host that answers with a saved host's `serverId` becomes that host's
primary, keeping its label, appearance and backups. An address you didn't enter never moves a
saved host (`HostIdentityClaimRefusedError`): any daemon can report any `serverId`.

Passwords and access tokens are stored separately from saved-host rows, by `serverId` and route.
**Move up** keeps credentials with their route; replacing the primary address in Add host drops
the old primary password. A password saved for TLS is never sent to a plaintext primary.

Phones and tablets do not automatically probe their own loopback address.

On the desktop, the local host is the saved host whose `serverId` matches the running local
daemon's. The saved address does not decide it: a host moved to its Tailscale name stays local,
and an SSH tunnel saved at `localhost` does not become local.

Unreadable saved rows are hidden and written back unchanged with their passwords. This includes
legacy Remote SSH rows, malformed entries and a second row for a loaded `serverId`. Saving a host
again under a hidden row's `serverId` keeps its label, appearance and age and retires the old row
and its passwords in the same save. Removing a host also retires its matching hidden rows. If the registry fails to load, host saves are off until the app
restarts, so the empty list in memory never replaces it (`readHostRegistry`).

## Reconnecting

Once a client holds it, the client reconnects by itself (`nextReconnectDelay`). Most drops are a
daemon restart or a short network gap, so for the first two minutes of an outage it redials after
250 ms, 500 ms, 1 s and then every 1.5 s, each multiplied by 0.75–1.0 for jitter. After two
minutes the wait doubles from 1.5 s up to the applicable cap. The host keeps reading Offline, or its error, through these redials; only their
outcome changes it, so the status doesn't flicker through Connecting at that pace. A host that
doesn't answer reads Offline, not an error. Rejections such as a refused password or incompatible
protocol show an error. A refused password stops checks until you enter a new one.

A host's client is bound to its `serverId`. When another daemon answers at the address, on a check
or a reconnect, the client never reads Connected and sends it no queued work; the host shows the
mismatch as an error and keeps checking until its own daemon answers. A reported ID is a
consistency check, not authentication.

The app keeps a host's client through a reconnect, but that client refuses a request at once while
it is disconnected, so having a client does not mean a read can go out. A read keyed by `serverId`
waits for the host's current connection (`useHostReadState`), never on a captured client: edits
and recovery can replace it. A reader with only a client waits for that client to be connected.
Reads run again once ready and show no error or Retry while waiting. Use `connectionEpoch` for
results that must not outlive the connection; reconnects and route switches both advance it.

A disconnect, even during a removal check, isn't evidence that a folder is gone. Keep its last
known identity while waiting and retry initial or interrupted lookups when the host returns. A
catalog refresh, replayed event or later successful check can confirm a removal.

Files reads on open and **Refresh**; it doesn't watch for changes. A reconnect or route switch
triggers the same reread even if no read failed. A hidden tab rereads when shown, joining any
refresh or search already in flight.

A successful hello alone does not reset reconnect backoff or the ladder's two minutes. Received
traffic must prove 30 seconds of recovery; time spent on a silent, half-open socket or asleep does
not count. Foreground, notification taps, Hosts or Connections, selecting a saved session,
desktop focus and reported network recovery can bypass an offline host's backoff. Later signals
in the same wake share an in-flight replacement or its quick retry. Desktop focus and opening a
host can interrupt ordinary backoff at most once a second per host. Those interrupts preserve
passive failure history and don't earn another quick retry in the same wake. Both limits survive
a brief hello and the handoff from a saved-host probe to the live client.

Selecting even the current saved session checks its offline host. Focused session and draft
routes adopt that intent or check the host for a direct link. Opening a different target during
cooldown queues one check at its end; an earlier dial covers it. A new visibility, OS-wake or
network epoch can supersede an attempt; manual **Retry** can do so at most once a second.

Prolonged-offline age uses the monotonic clock; the displayed retry timestamp uses wall time.
Desktop caps passive delays at one minute because a peer's restart may produce no local network
or visibility event. On iOS and Android the caps are five minutes for an existing client and six
minutes 15 seconds including jitter for a saved-host probe.

Each TCP route gets four seconds from its own start to open its WebSocket, and the route that
opens a separate four seconds for authenticated hello. The app cannot infer relay latency from a
saved address. A foreground handshake that fails before admission gets one retry with 0–250 ms of
jitter, then returns to the normal ladder. Terminal rejections and hidden windows skip that fast
retry. Network availability prompts a check but never gates one.

## Offline: the last data

A host that cannot be reached shows what the device kept of it, in the same screens, instead of empty states.
A cold start with no connection and a connection lost in the middle of use look alike: the session list (titles
and times; every status reads Unknown, [design](design.md#states)), the open chat's newest page, a Trustme
Dashboard's agents, Coming up and Today ([Trustme](trustme.md#offline)), and a Work card's last answer. A warm
start with the network renders the same data at once and replaces it when the host answers.

Where the data shows, one muted line says it is old: "Offline · last updated 18:46" (`HostOfflineNote`). It reads
"Connecting" after a moment, so a healthy launch does not flash it, and `HostStore.updatedAt()` is its time: the
replica's save time at a cold start, then the moment the host went away. The sidebar shows it above the list (with
the host's name when there are several hosts), the chat above the composer and the Dashboard under the greeting.
The note is not an error: an offline host comes back by itself.

What needs the host stays off. Send is disabled with the note's "Send is off" (the draft stays in the input;
drafts are device storage); there is no outgoing queue. A session row's menu drops Rename and Pin,
disables Archive and keeps Copy session ID, and the Archive and Rename shortcuts wait. History's archive is not persisted
([history](history.md)). An agent opens its known conversation read-only, and one with no known conversation
stays off.

The data is the device's own cache ([persisted cache](timeline-sync.md#persisted-cache)): OpenCode's shapes
as the host answered them, never a mirror the app maintains. Removing a host, or changing its address, password
or `serverId`, deletes all of it; so does a different person on the same host ([security](security.md#cached-data)).

## App wake

OS wake is separate from window focus and visibility. Only visible windows bypass offline backoff
on OS wake. A visibility transition can arrive first and still count toward the same wake, but
isn't reused for a later suspend/resume. Focus does not verify an online socket; hidden windows
keep their normal lease and retry policy. Native foreground uses the same resume
check for admitted sockets. Moving the native app to the background cancels pending saved-host
probes without changing the admitted client's lease.

The daemon's application lease is **45 seconds, checked every 10 seconds**. An app socket with at
least 60 seconds of received silence is replaced at once: its daemon lease has already expired
even if the OS has not delivered the close. This uses the `suspended` transition reason and starts
a new attempt without waiting for reconnect backoff.

For shorter silences, foreground can precede network recovery. The saved socket gets one
ten-second session check; duplicate wake signals share it, and another background interval
invalidates it. A reply or other parsed non-envelope-pong traffic keeps its pending requests. A
transport close during that foreground check starts a new attempt immediately. A check that
expires without traffic replaces the stream with `liveness_timeout` and starts a new attempt
immediately under the same foreground retry policy. This does not wait indefinitely for a
network-ready signal.

App-owned timer-lateness detection uses the same age-gated policy if it observes wake first. Other
explicit verification still uses its three-second check.
