# Machine

The Machine tab shows CPU, memory, disk, swap and the apps using them on each Mac the app can
read: every connected host's own Mac, and the Macs a host reads over SSH. It cannot stop
processes.

## Machines, not hosts

- A daemon reads its own Mac through native APIs ([darwin.ts](../packages/server/src/machine/darwin.ts))
  and each Mac in its config's `machines` over SSH ([remote.ts](../packages/server/src/machine/remote.ts)).
- `machine.list` names each Mac with an ID: a hash of its hardware UUID, the same on every daemon.
  The app lists each ID once ([machines.ts](../packages/app/src/core/ext/machine/machines.ts)) and reads it
  through the Mac's own daemon first, then through the hosts that read it over SSH, in saved order.
- A Mac its host could not reach when listing has no ID. The app then matches by name: the host
  label, the daemon's hostname or the SSH destination, without `user@` and `.local`. Two Macs that
  both have IDs never merge by name.
- A read goes to the first route that answers, and the next read starts with that route. The Mac
  shows as offline only when every connected route reports a reason; the alert names each host's.
- Machine reads only while its page shows (not under Settings) and the app is active and its window visible
  ([mobile panels](mobile-panels.md)). Its machine choice is local to the screen
  (the app's routes).

## Remote Macs

Set a daemon's SSH destinations (`machines` in `config.json`):

```bash
hoorse daemon config set machines '["build-mac"]'
```

- Each entry is an alias from the daemon user's `~/.ssh/config` or `user@host`, reached with that
  user's keys. No passwords: ssh runs with `BatchMode=yes` and `ConnectTimeout=5`.
- The daemon rereads `machines` whenever a client lists machines, so an edit needs no restart.
- A request names a configured destination; the daemon refuses any other. The destination is one
  argv element after `--`, validated against `MACHINE_DESTINATION` in
  [machine.ts](../packages/protocol/src/machine.ts).
- ssh shares a control master the user already has but never becomes one (`ControlMaster=no`):
  `ControlPersist` would outlive the read. It clears the alias's forwards and forwards no agent or
  X11.

### Sessions

- A session opens when a client lists or reads the Mac. One session serves every client of the
  daemon, one request at a time.
- It closes when the last socket that read it disconnects, or 10 s after the last read, never while
  a sample is in flight. Nothing polls in the background.
- A failed connection answers with its reason for 10 s without reconnecting, so an offline Mac
  costs one ssh attempt per 10 s while someone watches it.
- The remote side runs one fixed bash loop (`REMOTE_SCRIPT` in
  [ssh.ts](../packages/server/src/machine/ssh.ts)) that answers `identity` and `sample` with stock
  macOS commands. Nothing a client sends reaches a shell. The loop exits on end of input, on any
  other word, or after 60 s without a request, so a lost connection leaves nothing running there.

### Differences from a local read

| Reading        | Local                                          | Remote                                                   |
| -------------- | ---------------------------------------------- | -------------------------------------------------------- |
| Machine CPU    | Host CPU ticks                                 | Sum of process CPU-time deltas over elapsed time × cores |
| Process memory | `ri_phys_footprint`                            | `top`'s footprint, `ps` RSS for a process `top` missed   |
| App icons      | From the bundle                                | None: each would cost a file copy per bundle             |
| App extensions | Grouped under their app through LaunchServices | Grouped under their own name                             |

Remote reads use `top` for the footprint shown in Activity Monitor and fall back to `ps` RSS
for processes `top` misses.

`top` can be slow on a loaded Mac: with heavy swap and many memory regions it waited 10 s or more
on the kernel (about 1 s of CPU), and every sample timed out. The remote loop therefore runs it in
the background for at most 4 s. If it doesn't finish, the loop stops it, the sample goes out without
footprints, and the next 20 samples skip `top` (the loop retries after about a minute at the app's
pace). The daemon then reads every process's `ps` RSS and sets `residentMemory` on the snapshot; the
app's note under the apps list says "resident size" instead of "footprint". RSS is the resident
pages only, so it usually differs from the footprint (shared and compressed memory count differently).

In one measurement on a 12-core Mac at a 3 s read interval, each sample used about
0.14 s of CPU (~0.4% of total CPU capacity) and transferred about 100 KB before SSH compression.
`top` accounted for about three quarters of the CPU cost.

## Wire

`machine.snapshot.request` and `machine.icon.request` read the daemon's own Mac;
`machine.list.request` and `machine.remote.snapshot.request` list and read Macs over SSH. All
four need `daemon.read`. Compatibility rules are in
[protocol compatibility](protocol-compatibility.md#rpc-names).
