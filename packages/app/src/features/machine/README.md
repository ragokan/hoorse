# Machine

The `machine` route shows live snapshots of online hosts' own Macs and the Macs they reach over SSH. It uses `MachineMonitor`, `mergeMachines` and `listHostMachines` from `src/core/ext` (`machine/store.ts`, `machine/machines.ts`) and registers no Command Center entries.

The header shows `Live · every 3 s`; for an SSH snapshot, `· via <host>` names the host that answered. Resource rings warn from 75% and show danger from 90%. The apps list supports Memory (default) and CPU snapshot sort, expandable groups, and Show more / fewer. Show more is available even when only Other is hidden.

## Which Macs show

Only hosts whose `link.status()` is `"online"` count, in saved order (`core.hosts()`). Each is asked for its Macs (`machine.list`) when Machine shows to the user (the app actively visible) and when the online hosts change; a host that isn't connected keeps its last list. A host whose list is pending or failed (a `null` listing) contributes only its own Mac under its saved name, synthesized by `mergeMachines` as `{ id: null, name: label, remote: null }`: the chooser and the spinner show at once and the snapshot read starts in parallel with the list.

`mergeMachines` lists each Mac once, however many hosts read it (by machine ID; by name only where an ID is missing): hosts' own Macs first in saved order, then the Macs only SSH reaches. A Mac's key is `host:<id>` for a host's own (pending or listed, so the selection survives the list landing; its `keys` gain `id:<machine id>`) and `id:<machine id>` for one read over SSH. The `keys` keep a selection across a merge. The screen starts on the first Mac. "Connect a host to see Machine" shows only with no online host.

On wide layouts (`!isCompact()`) the chooser is a SegmentedControl for up to three Macs whose names have 12 characters or fewer; otherwise it uses `Select`. The Select is titled “Machines,” has the accessible name and placeholder “Machine,” and shows “No machines” when empty. An SSH Mac’s row shows `via <hosts>`, naming every host that reads it. Chooser test IDs: `machine-selector` and `machine-option-<key>`.

## Reads and polling

Each Mac gets its own `MachineHost` (keyed by the Mac's key), so switching Mac starts a fresh monitor.

- A read goes to the first of the Mac's routes that answers (`machine.snapshot` on its own host, `machine.remote.snapshot` on a host that reads it over SSH), and the next read starts with that route.
- The Mac is offline only when every connected route says why. The `<Mac> is offline` warning (`machine-offline`) lists each host's reason, one per line, in the order asked.
- A failed read shows "Could not read Machine data. Retrying…" and keeps the last snapshot.
- "Machine is available on macOS hosts" stops polling, only when no route gave a reason.
- New routes (a host lists the Mac, or goes offline) read again at once, from the first.
- Icons are read from the host that answered; a Mac read over SSH has none (its groups carry no `iconKey`).

The screen drives the monitor's polling: `cleanup(monitor.start({ poll: (read, ms) => pollWhileAppDataActive(read, ms, { actively: true }) }))`. It reads every 3 s only while the screen shows and the user works in the app; in the background, or with another app or window focused, it stops. On each return the screen also calls `monitor.resume()` (`whileAppDataActive(…, { actively: true })`): a read at once, even within the 3 s or after a host without Machine stopped it. It joins the poll's own first read, so mounting reads once.

## iPad and Android

Below 600 pt (`isCompact()`), the machine controls sit below `CompactHeader` and always use `Select`. On iOS and Android, `Select` opens a sheet titled “Machines.” Resource rings form a 2×2 grid on compact layouts and a single row of four on wide layouts.

## Testing

- Storage settings for `dev/Entry.tsx`: `@hoorse:dev/machine-hosts` = `long` keeps Build box online as “Build box (staging)” to force the chooser list; `remote` and `remote-offline` add `devbox` via both hosts. `@hoorse:dev/machine-list` = `delayed` adds 3 s to each host’s listing, or `error` fails it. `@hoorse:dev/machine-mode` = `slow` delays the first host's snapshot by 2 s.
- In `dev/machine.test.tsx`, Storage `@hoorse:dev/machine-reads` counts snapshot requests and `@hoorse:dev/machine-remote-reads` counts SSH snapshot requests per host. Merge and route unit tests are in `src/core/ext/machine/`.
- `dev/machine.test.tsx` also covers Android (412×915), iPad Split View (375×1194), portrait (834×1194) and landscape (1194×834). Use `dev/mobile.device.test.tsx` for iPad simulator and Android emulator checks.

## Gaps

- The `hoorse-logo` icon is a single-color template icon.
- The recorded checks did not verify polling pause on real macOS window blur (AppKit) or SSH reads against a real daemon. The SSH checks used fixtures.
