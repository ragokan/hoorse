# Trustme install scripts

Scripts that install, update and operate the Trustme host: the Hoorse checkout at `~/.trustme/hoorse`, the OpenCode
instance, the Hoorse daemon and its launchd agent, and the acceptance checks. The Bun ones run from Trustme's Hoorse
checkout and take `--dry-run`. All share exit codes:

| code | meaning                                                          |
| ---- | ---------------------------------------------------------------- |
| 0    | success (or nothing to do)                                       |
| 1    | failed                                                           |
| 2    | usage error                                                      |
| 3    | refused: services running, dirty checkout, unexpected live state |
| 4    | tunnel only: no tunnel-edit API token; dashboard steps follow    |

Every Bun script accepts `--json` and prints `{ ok, code, lines }` instead of lines. `--dry-run` prints the
plan and changes nothing (read-only probes such as `launchctl print` still run).

## update.sh

```
zsh update.sh check|rehearse|go --commit SHA --web DIR --daemon FILE [--bundle FILE] [--hostname HOST] [--root DIR]
zsh update.sh rollback --commit SHA [--root DIR]
```

Moves a running host to another commit: the checkout with both plugins, the instance's config, the compiled daemon and
the web shell. Copy it to the host beside the built files and run it from there, because `go` moves the checkout it
comes from. `--daemon` is a `trustme` program signed by the same identity as the installed one
([Compiled daemon](../../docs/trustme.md#compiled-daemon)), `--web` is the built web shell, and `--bundle` is a git
bundle with the commit for a host that can't fetch it.

- `check` reads only. `rehearse` also moves a throwaway copy of the checkout, installs its dependencies and loads both
  plugins. Run both before `go`.
- `go` waits until Trustme is idle (`precheck.ts`), copies what it replaces to `<root>/backups/<commit>`, moves the
  checkout and puts the new Claude launcher in place. Then it stops OpenCode, runs `bootstrap.ts`, which writes the
  config and starts it, and replaces the daemon and the web shell. It prints what changed in `opencode.json` and, with
  `--hostname`, runs `checks.ts`.
- When OpenCode or the daemon doesn't come up, `go` goes back by itself. `rollback` does the same later.

**The config and the plugin move together, in both directions.** Never write one release's config beside another's
plugin: from 0.1.11 the plugin asks before an agent sends mail, and the config no longer does. By hand, that is
`launchctl bootout gui/$(id -u)/com.ragokan.trustme-opencode`, then the checkout, then `bootstrap.ts`. To go back, stop
it, put back `opencode.json`, `service.json`, `cc-proxy/config.json` and both copies of the launchd plist, move the
checkout, and `launchctl bootstrap` the plist.

The backup's `daemon-home` holds the daemon's data as it was. Going back leaves the current data in place, so nothing
members did since is lost; copy a file back by hand if a release damaged it. A second `go` to a commit refuses while its
backup exists: move that away first.

## bootstrap.ts

```
bun trustme/install/bootstrap.ts [--root DIR] [--checkout DIR] [--oc-plugin DIR] [--opencode BIN]
     [--cc-proxy-path BIN] [--claude-path BIN] [--browser-person ID] [--pool-key-source FILE]
     [--restart] [--dry-run] [--json]
```

First it puts a current Claude launcher for `--oc-plugin` in the instance's `.local/bin`, by copy or a build of the
launcher alone ([Claude launcher](../../docs/trustme.md#claude-launcher)); a running instance takes it at its next start.
Then it generates the instance files with the checkout's `trustme/instance/config.ts` (`writeInstance`), copies
the host's pool key once to `<root>/cc-proxy/secrets/pool-key` (0600, byte-for-byte; default source
`~/.cc-proxy/secrets/remote-key`), installs the plist into `~/Library/LaunchAgents/` and bootstraps
`com.ragokan.trustme-opencode`. Defaults mirror the host: checkout `<root>/hoorse`, live
opencode-improved `<checkout>/packages/oc-plugin`, OpenCode `<root>/opencode/bin/opencode` (Trustme's own copy of the host's binary, which
it refuses to run without),
`cc-proxy`/`claude` under `~/.local/bin` when present. It compares the generated files against the
installed ones: a second run with the same inputs is a no-op (no writes, no launchctl change), and a
difference while the instance is loaded is refused unless `--restart`. The browser settings (`--browser-person` and the
Ardia paths) stay as installed when a run doesn't name them; `--browser-person ""` removes the person. Last, it pulls the computers' image
([computers.ts](#computersts) `--pull`), also on an up-to-date run.

## daemon.ts

```
bun trustme/install/daemon.ts --hostname <tunnel host> [--root DIR] [--checkout DIR] [--entry FILE]
     [--bun BIN | --binary FILE] [--port 3739] [--network] [--password-file FILE] [--reset-password] [--restart] [--dry-run] [--json]
```

Writes `~/.trustme/daemon/config.json` per `INTERFACES.md` §9 (listen `127.0.0.1:3739`, or with `--network`
Hoorse's `auto:3739`: loopback, the LAN and Tailscale, behind the password, for apps that connect directly; the host in
`hostnames` and `encryptedHostnames`, bcrypt cost-12 password hash, external OpenCode service with
`passwordSource: "native"`), keeps `~/.trustme/daemon/password` (0600) as the plain source the checks
read, and installs/bootstraps the `com.ragokan.trustme-daemon` launchd agent with a reviewed
environment (login `HOME`, `HOORSE_HOME=~/.trustme/daemon`,
`XDG_STATE_HOME=~/.trustme/opencode/state`, reviewed `PATH`, `LANG=en_US.UTF-8`,
`NODE_ENV=production`, `BUN_CONFIG_CONNECT_ATTEMPT_DELAY_MS=0`, `Umask 63`, `RunAtLoad`, `KeepAlive`,
logs in `~/.trustme/daemon/`). `--binary FILE` runs a compiled Trustme daemon binary directly
(without Bun or the checkout entry); the plist's `ProgramArguments` is then only that binary. The
conventional file is `<root>/bin/trustme-daemon`, the one `update.sh` keeps current.
A matching install is a no-op; a changed config while loaded is refused unless `--restart`. If the
config has a hash but the plain password file is gone it refuses unless `--reset-password`. Bun defaults to `~/.bun/bin/bun`, not the CI Bun under `~/.cache`, which may sit on an external volume
that launchd jobs can't open. The
daemon entry defaults to `<checkout>/trustme/daemon/main.ts`; until that file exists, dry-run warns
and a real run fails with a clear message.

## checks.ts

```
bun trustme/install/checks.ts --hostname <tunnel host> [--root DIR] [--checkout DIR] [--oc-plugin DIR]
     [--daemon-port 3739] [--daemon-password-file FILE] [--expected-coding-pid N]
     [--coding-registration FILE] [--web-root DIR] [--model claude-haiku-5-5]
     [--jwt TOKEN | --jwt-file FILE | --tunnel-url URL] [--turn-timeout-ms N] [--keep-session] [--dry-run] [--json]
```

Prints PASS/FAIL for each cutover check and exits 0 only when all pass (1 otherwise):

- `instance-registered`: `~/.trustme/opencode/state/opencode/service.json` is 0600, the pid is alive,
  the URL is `http://127.0.0.1:49375`, and `/api/info` with Basic auth matches pid and version.
- `plugins-active`: `/api/plugin?location[directory]=<root>/home` lists active local
  `opencode-improved` (from `--oc-plugin`) and `trustme` (from `<checkout>/trustme/opencode-plugin`).
- `no-own-cc-proxy-listener`: the instance pid listens on 49375 and at most opencode-improved's
  in-process loopback relay (an extra loopback port that answers 401 from cc-proxy); never 7474/7476,
  never a non-loopback address. The instance plist sets `OPENCODE_IMPROVED_CC_PROXY_OWNER=0` and
  `cc-proxy/config.json` names a remote pool.
- `claude-turn`: creates a scratch session in `<root>/home` (the instance's project folder; other
  folders list no models), switches to `claude-agent/<model>`, prompts "Reply with exactly:
  TRUSTME-OK", waits and reads the assistant text; passes only when `claude-agent` answered without a
  failed/interrupted outcome. The session is deleted unless `--keep-session`.
- `claude-launcher`: the newest Claude wrapper script in TMPDIR that names the root (the running instance's) says
  oc-plugin chose the compiled launcher; passes without asking when the plugin has none.
- `coding-pid-unchanged`: the coding service registration's PID is alive, matches
  `--expected-coding-pid` when given, did not change during the run, and `/api/info` answers as it.
- `daemon-answers-locally`: loopback `/api/health` is ok and `/api/status` accepts
  `Authorization: Bearer <~/.trustme/daemon/password>` and reports the daemon port.
- `tunnel-host-no-jwt-403`: requests on the tunnel `Host` header without a JWT to
  `/trustme/bootstrap.json` and `/` get 403.
- `tunnel-plain-routes-refused`: on the tunnel host, `/api/health`, `/api/status`,
  `/api/files/download`, plain `WS /ws`, and (when a JWT is supplied) those routes with
  `CF-Access-Jwt-Assertion` all get 403; only GET/HEAD `/` and bootstrap are opened by Access.
- `bootstrap-and-shell-with-jwt`: with an Access JWT, `/trustme/bootstrap.json` returns
  `{ serverId, e2eePublicKey, daemonVersion, me: { id, name } }` and `/` returns the web shell
  (text/html, byte-identical to `<root>/web/index.html`).

For the last check: pass `--jwt` / `--jwt-file` to send the JWT to the daemon on loopback, or
`--tunnel-url https://<host>` together with `CF_ACCESS_CLIENT_ID` and `CF_ACCESS_CLIENT_SECRET` (an Access
service token) to send the requests through Access itself, which adds the JWT on the way in. Without either
the last check fails with that explanation while the tunnel probes still run.

## precheck.ts

```
bun trustme/install/precheck.ts [--root DIR] [--wait SECONDS]
```

Run it before restarting the instance or the daemon. It prints `{ pid, active, permissions, forms, daemon }`:
the instance's running turns, pending permission requests and forms, and the daemon's calls in flight
(`<root>/daemon/busy.json`, which the daemon keeps while a call that changes something runs). It waits up
to `--wait` seconds (default 30) for those calls to end; turns it only counts. Exit 0 when every count is
0, 3 when something runs. Read-only: no `--dry-run` or `--json`.

## sign-android.sh

```
zsh trustme/install/sign-android.sh <unsigned.apk> <out.apk> <keystore> <key-alias> <password-file> <build-tools-dir>
```

Aligns and signs a Trustme APK (v2 and v3), verifies it and prints the signer's certificate. The APK builds unsigned on
a build host, and this runs where the key is.

## computers.ts

```
bun trustme/install/computers.ts [--root DIR] [--json] [--pull [--dry-run]]
```

Prints the agents' computers' status ([docs/trustme.md](../../docs/trustme.md#agent-computers)); read-only. With
`--pull` it pulls the image new computers start from into `<root>/computers` instead: a throwaway machine of the
computers' size from `computers.json`, since smolvm prepares the image per disk size. bootstrap.ts runs
it last; there a failed pull is a `warning:` line and the script still exits 0, while `--pull` alone exits 1. With
computers off it pulls nothing and says why.

## tunnel.ts

```
bun trustme/install/tunnel.ts (--to-daemon | --rollback) --hostname HOST [--old-url URL] [--new-url URL]
     [--account-id ID] [--tunnel-id ID] [--token-file FILE] [--api-base URL]
     [--skip-reachability] [--dry-run] [--json]
```

Repoints the one ingress rule whose hostname matches `--hostname` from `--old-url`
(default `http://127.0.0.1:8787`) to `--new-url` (default `http://127.0.0.1:3739`) or back
(`--rollback`). It reads the remote-managed tunnel configuration with
`GET /accounts/{account_id}/cfd_tunnel/{tunnel_id}/configurations`, changes only that rule's
`service` and PUTs the whole config back unchanged otherwise (other rules, Access `originRequest`,
other top-level keys), then reads back and verifies the target and that other rules are intact.
It refuses when the rule is missing/duplicated or currently points at neither URL; it refuses when
either local URL is not reachable unless `--skip-reachability`. The old daemon is never stopped.

The API token comes from `CLOUDFLARE_API_TOKEN` or a private (0600) file `--token-file` (default
`~/.trustme/cloudflare-api-token`); it is never printed. Without a token, or on a 401/403, it prints
the exact dashboard steps (Networks → Tunnels → tunnel → Public Hostnames → host → Edit → set the
Service URL) and exits 4 (no token) or 3 (token rejected). Account and tunnel ids come from
`--account-id` / `--tunnel-id` (or `CLOUDFLARE_ACCOUNT_ID` / `CLOUDFLARE_TUNNEL_ID`).

## Tests

Fakes live in `trustme/install/test/fakes/`: a `launchctl` and CI `bun` executable (state under
`FAKE_LAUNCHCTL_DIR`), a fake Cloudflare configurations API, a fake Trustme daemon, a fake OpenCode
instance, a fake coding service and a fake `smolvm` (`smolvm.ts`). Each script's `*.test.ts` runs against those fakes; run only
these files (not the full suite):

```
bun test --isolate ./trustme/install
```

Tests using the fake `launchctl` put it first on `PATH`; tests that spawn the fake Bun replace its
shebang with the current Bun so the fake never calls itself.
