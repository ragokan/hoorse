# Hosts

Settings › Saved hosts (the host list plus the local daemon section from `../system`), one host's page on this device, the add host flow, and the shell's `hosts.open`: the host picker against the sidebar's Hosts button, and the Hosts sheet the Command Center opens.

`registerHostsFeature()` fills the default device page `hosts`: without a `hostId` it shows Saved hosts (including Local daemon on desktop); with one it shows that host's page (`{ kind: "settings", page: "hosts", hostId }`). It registers `hosts.open` (`registerAction`) and the surface that shows it (`registerOverlay`).

## Rules

- **Core owns the data.** The registry stores each host's color and badge settings and the local host's label in `core.hostAppearance.v1`. It also handles remote renames and removal of any host, including the local one. Backup route rules, parsing and failure copy live in core's `hosts/routes.ts`; the feature's `probe.ts` formats Direct connection errors.
- **Dialogs.** Remove host, Add host and Add backup address share the `FormDialog` footer. Rename selects the existing text on open.
- **Add host** opens Direct connection immediately. The form validates the host and port, supports a URI round trip in Advanced, and lets you retry with a password if the daemon requires one. The flow probes with core's `probeHost` and saves with `registry.probeAndUpsert`: a saved host answering with that serverId moves to the new address, the local host stays itself, anything else becomes a new remote named after the daemon's hostname (its serverId without one). A refused probe saves nothing; a failed save after a good probe is a `HostSaveError`. A new host opens its page.
- **Versions**: Saved hosts shows each host's version while online, "Password needed" or its status otherwise (`hostVersionStatus`, shared with Settings › About). The NSH app (`nsh.json`) and daemon are versioned separately; "Version differs from this device" is a comparison notice, not a requirement that their versions match. `setClientVersionForCompare` sets the comparison version (`null` hides the notice; `undefined` restores the default).
- **Order**: lists and pickers keep the saved order with the local host first (`orderHostsLocalFirst`). `hostsByAge` supplies oldest-first sidebar defaults such as Usage; it does not sort these lists.
- **Auth failures** of a saved host come from its link (`host.link.authFailure()`): the row says "Password needed", the page "Incorrect password" / "Password required" with a re-add hint.

## Addresses

- Addresses lists the primary first (it can be an encrypted route), then backups in dial order. Routes show their kind and status; Connected marks the route in use, and a key change is flagged on the affected route. Use the route's Actions menu to Move up or Remove (with confirmation). The Saved hosts row shows "· via backup" while a backup carries the session.
- Remove-host confirmation uses the primary's formatted address: an endpoint, or a `ws://` or `wss://` address for an encrypted route. The Saved hosts row says "Local" for this device; remote rows and their password re-add hints use the primary endpoint.
- Add backup address is off, with the reason beside it, until a trusted session (Tailscale, TLS or local) can vouch for the key. Use `link.addBackupRoute({ address, headers })` to connect through the address and verify the daemon's key before saving. `saveBackupRoute` alone does not check it.
- On iOS and Android the sheet also takes a Cloudflare Access client ID and secret (optional, a complete pair, `wss://` only). The Mac shows a note that it can't send one.

## Platforms

- iPad and phones leave the Local daemon section out of Saved hosts. On compact layouts the full-width Add host button sits below the list, and a host's page pushes over the list.
- On Android, call `revokePushNotifications` before removing the host from the registry: removal closes the connection needed to revoke this device's push token.

## Host picker and Hosts sheet

- `hosts.open` with an action context anchor opens src/ui's `ComboboxPopover` above the Hosts button, start-aligned with a 4 pt gap, a 240 pt minimum width, and height capped to the room above. On compact layouts it opens the "Host" sheet. The Hosts button toggles it; Escape and outside presses close it.
- Host rows show a status dot, the label, and the active connection when online: "Local" for a socket, or the TCP address without `:443` or `:80`. Add host follows the host rows. "Search hosts" appears only with more than 10 hosts. Options are shared with the settings sidebar's picker (`hostPickerOption` / `addHostPickerOption`). The settings button (`Open <label> settings`) is floated beside the row so pressing or hovering it leaves the row alone.
- Opening retries offline hosts (`retryOfflineHosts("hosts_view")`). A host or its settings button opens the host's page; Add host opens the add host dialog.
- `hosts.open` without an anchor (the Command Center's Hosts) opens the ui `Dialog` "Hosts". Rows show the status dot, label, and `serverId`; selecting a row opens that host's settings page. The sheet's Add host opens the add host dialog once the sheet has gone.
