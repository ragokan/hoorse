# Changelog

What each version changed, newest first.

## 0.1.0 (unreleased)

- **A task-list line for every agent:** the system prompt of every agent that has the todo tool (`todowrite`,
  an opt-in experiment), subagents included, says "Keep task items short and plain. Update regularly." The
  plugin carries it; the app and the daemon are unchanged.
- **The Work card is for root sessions:** a subagent no longer has `needs_user`, `needs_user_done`,
  `work_link` or `work_unlink`, and gets no Work card guidance, so it can't file a decision on your card or
  link an item; it asks its parent with the question tool. The root's guidance says to link the pull
  requests its subagents open or push to. Needs a subagent filed before stay where they are. The plugin
  carries it; the app and the daemon are unchanged.
- **Needs you is for what is not a question:** agents file a need only for a step only you can take (a
  sign-in, a secret, something on your machine) or a finding that changes your plan. Choices, approvals
  and questions go to the question tool, which already shows in Needs you, and a decision an agent goes
  ahead on with an assumption is stated in its reply instead of filed. The `needs_user` description and
  the guidance say so; the tool's inputs are unchanged.
- **First reads once on connect:** the app waits for the event stream's first `reset` or `resumed` before it
  reads the catalog, the marks and the watched folders' commands, then reads them once. It used to read
  them as the connection came online and again when the stream answered a round trip later, which threw
  the first answers away. A fresh connect to a scratch daemon sends 10 reads instead of 15 (the session
  list, the running sessions, info, the hidden projects and the projects were each read twice); the list
  shows as soon as before (about 0.51 s at a 100 ms round trip). A stream that is live, refused or reports
  OpenCode down sends no frame to wait for, and the app reads at once.
- **Faster first host-wide reads after connecting:** the daemon starts the control folder's plugin
  activation when a socket opens, so it runs beside the encrypted handshake instead of after the app's
  first read, and it checks the inventory every 50 ms (it was every 250 ms) for the first two seconds.
  On a scratch daemon with a cold control folder, the first host-wide read after connecting answers in
  0.6 s instead of 1.2 s at a 115 ms round trip, and in 0.56 s instead of 0.78 s with no network delay.
  The daemon and the plugin carry it; the app is unchanged.
- **Phone side panel is compact and opens on Work:** the sheet has no title row (the tab row names the panel and
  carries the close X), opens at 65 % of the window and expands to 92 % by dragging its top, instead of always
  covering 92 %. The Git tab's toolbar buttons are 32 pt (press area still 44), a clean tree is one line, the
  commit message starts at two lines and the secondary commit buttons are 32 pt on one row; Files puts its filter
  and buttons on one row. The header's side-panel button on the phone now opens the sheet on Work, whichever tab
  you used last; a file link or the Git pill still opens its own tab, and the desktop and iPad column are
  unchanged.
- **Chat outline rail:** the marked tick follows the prompt you are reading in a chat that has automation
  or queued prompts. Their message IDs sort out of order, so scrolling up used to leave the tick stuck on
  the prompt before the first of them for the rest of the chat. The rail now finds the prompt by its place
  in the transcript.
- **Worktrees in the Work card:** the Repository section shows each main repository once and lists its
  worktrees under it (the first three, then "N more worktrees"), instead of one row per worktree. A session
  in a repository or one of its worktrees lists the other worktrees under its rows. It needs the new plugin;
  with an older one the card draws as before.
- **Subagents no longer page you:** a subagent's `needs_user` item stays in its root session's Work card
  and sends no "Needs you" push (only a root's own items do). A subagent's permission request or
  human-only question still notifies once, on the phone and the desktop, but under its root session's
  name and opening the root instead of the subagent. The daemon carries the fix; the plugin is unchanged.
- **Search row removed:** the sidebar and the phone drawer no longer list Search. Cmd+P and Settings' Search
  button still open the Command Center, and Settings > Appearance > Sidebar has no Search switch.
- **AI Gateway mark:** the AI Gateway provider (`gomodel`, and `bifrost` on older sessions) shows a gateway glyph, one input fanning
  out to three outputs, in the model picker, the subagents track and the Command Center, instead of OpenCode's mark.
  A provider whose name is "AI Gateway" gets it too. The Bifrost logo is gone.
- **Status pills on touch:** every sidebar row shows its status pill on phones and iPads, rows under a status group included, as on the Mac. Before, those rows showed only their age.
- **Font weight:** Settings › Appearance › Fonts has a Font weight setting (−100, −50, 0, +50, +100; 0 is the default and changes nothing) that makes all text lighter or heavier: the interface, chat and Markdown (body, bold, headings), code, the file Editor and the diff view. Every weight now comes from one module, and a check fails the build on a weight set anywhere else.
- **Chats reopen where you stopped reading:** a chat left scrolled up keeps its row and how far into it you
  were, across a refresh (Cmd+R), a relaunch and a chat switch, and reopens on the same lines. A chat left at
  its end still opens at its end, and a row that is gone opens at the end.
- **Subagent needs stay on the subagent:** a subagent's open `needs_user` item no longer adds to the Dock
  badge, the Command Center's folder status, or its parent's row and the sidebar's Needs input group, as its push
  already does not. It still shows on the subagent's own row and in its Work card. A root's needs, and a
  subagent's permission or question, count as before.
- **Pill row aligned with the composer:** on phones, the pill row above the composer starts on the composer's
  left edge and its trailing pill ends on the right one, instead of sitting a few points inside both.
- **Chat background matches the sidebar:** the chat page now uses the sidebar's darker colour in every theme, and
  the composer, cards, popovers and text tones follow it. Code blocks, diffs and command output keep a step
  below the page. The sidebar's colour is unchanged and keeps its right border.
- **Works offline with the last data:** with no connection, a cold start and a connection lost in the middle of
  use show what the device kept instead of empty states: the session list (every status Unknown), the open
  chat's newest page, Trustme's Dashboard (agents, Coming up, Today and who you are) and the Work card's last
  answer, with one muted line, "Offline · last updated 18:46". Send is off with that reason and your draft stays;
  rename, pin and archive wait for the host, and an agent opens its known conversation. A warm start shows the
  same data at once and updates when the host answers. All hosts share a 100 MiB cache (least recently opened
  chats go first), kept in a folder only you can enter, and it is deleted with the host. What was kept for
  another person on the same device is deleted before it shows. Not included: sending while offline (no
  queue), History's archive and the Automations screen offline.

- **Git tab:** the side panel has a fixed Git tab directly after Files on desktop and phone, always
  available: changes, commit box, history and branches for the session's folder, or "Not a Git
  repository" outside a repository. It cannot be closed and reads Git only while selected. The
  composer's diff pill and Repository rows focus it, and saved panels holding the old closable
  Changes tab migrate to it.
- **Neutral idle and selection colors on the Monokai Pro themes:** on Monokai Pro Dark, Monokai Pro Darker (the
  default), Monokai Pro, Monokai Pro Even Darker and Monokai Pro Darkest, the idle status dot and pill and the
  selected option and chosen setting rows use greys tinted from each theme's own text, not the accent yellow.
  Yellow stays the accent: primary buttons, active toggles, focus, links and the brand tick. Backgrounds, surfaces
  and text colors are unchanged.
- **Read and Write tool details on phones:** the code draws in the same read-only code view as on the Mac,
  with a read's own line numbers beside it and long lines scrolling sideways, instead of a wrapped block
  with a Copy button. A long press selects and copies. NSH 0.10 no longer raises the keyboard on a tap.
- **Bundled fonts:** Geist, Inter and Geist Mono ship as WOFF2 variable fonts (SIL OFL 1.1; sources,
  versions and SHA-256 in `packages/app/assets/fonts/SOURCES.md`). At launch only the saved bundled
  choice(s) register before the root mounts; System registers none, and other choices register on demand
  in Settings. Mac only (and the desktop web app): the iOS and Android apps bundle no font, their packages
  hold no font file, and they draw the system font; their Settings › Appearance has no font rows, and a saved
  Geist, Inter or Geist Mono reads as System there. On the Mac, Settings › Appearance offers all three without
  an installed-font check and draws weights 350/450/550/650 at their exact variable weights; Inter 4.1
  registers as "Inter Variable". The Default entry stays the system font ("Default (SF Pro)" / "Default (SF Mono)").
  Saved font ids (`default`, `geist`, `inter`, `geist-mono`) keep working; older ones read as Default.
- **Azure usage costs removed:** the Azure card in Usage, the Azure figure in the sidebar's Usage line and
  the Azure provider mark are gone, along with the daemon's read of the Azure usage proxy
  (`azure.costs.get.request`) and the Azure line of the OpenCode TUI's Usage sidebar. An older app that
  still sends the request gets an unsupported refusal and keeps working; a usage pin saved for Azure is
  dropped when the preferences load. Azure image models are reached through the AI Gateway, which has its own mark.
  dropped when the preferences load. Azure image models are reached through Bifrost, which has its own mark.
- **Dragging a file from Files** uses NSH's own drag and drop. The "Drop files here" backdrop now shows only
  while the pointer is over the session (it showed from the start of the drag), the drag preview follows
  the pointer over the Files pane as well as the chat, a drag starts after 4 points (6 before), and holding
  a drag at the tree's edge scrolls it. Closing Files with the keyboard mid-drag ends the drag and attaches
  nothing.
- **Architect provider mark removed:** the Architect Inference mark and its provider mapping are gone, as the
  `architect` provider no longer exists on a host (it is one of the AI Gateway's upstreams). A model that still reports
  that provider, like any provider the app has no mark for, shows OpenCode's mark.

First release. Hoorse monitors and controls [OpenCode](https://opencode.ai) sessions from your
phone, tablet and desktop. Your code stays on your machines.

- **One app** (NSH) for macOS, iPad and Android phones, with a compact layout on phones and Split
  View.
- **Sessions:** a sidebar grouped by status, a live timeline with Markdown, reasoning and tool calls, a
  composer with `@` files, `$` skills and `/` commands, permission and question cards, subagents,
  side chats, history with bulk archive and delete, and automations.
- **Subagents:** every finished subagent archives automatically after ten idle minutes; a follow-up
  revives an automatically archived child. The old permanent label and flag are gone, and an older
  plugin's permanent value is ignored.
- **Git in the daemon:** additive `git.*` RPCs for the Changes panel: status with staged/unstaged
  split, bounded per-file diffs (512 KiB / 4000 lines), branches, commit history and commit diffs,
  staging, discard (explicit paths only), commit, branch switch/create, stash push/pop and
  fetch/pull (fast-forward only)/push. Reads require `files.read`, mutations `files.write`.
- **Delete in Files:** the file actions menu ends with a destructive Delete for files and folders
  (never the project root). It asks first through the daemon's `fs.entry.delete`, which refuses the root,
  paths outside the folder and symlink escapes, and moves entries to the Trash with `/usr/bin/trash` on macOS
  or `gio trash` on Linux when available (otherwise deletes permanently). `server_info.deleteMovesToTrash`
  picks the Trash or permanent dialog wording before asking; a failing Trash command reports its error without
  falling back. The tree drops the row, an open tab shows its deleted state and a toast confirms or shows the
  refusal.
- **Git view:** the Git tab shows the changed files
  (list or tree, grouped Changes / Staged / Untracked), a virtualized unified or split diff, stage,
  unstage and discard (with confirmation), and a repository switcher for a folder that holds several
  checkouts or is a subfolder of one. `git.repos` discovers them within a bounded scan.
- **Several hosts:** connect straight to each machine's daemon, with encrypted backup routes, a
  Machine view of CPU, memory and disk, and Usage for Claude, Azure, OpenDesign and OpenCode Go limits.
- **Machine on a loaded Mac:** reading a Mac over SSH no longer times out when `top` is slow there. The
  daemon gives `top` four seconds, else reads each process's resident size, and the apps list's note
  says "resident size" instead of "footprint". A read that never answers ends as the error row after
  20 s instead of showing the spinner.
- **Notifications:** native on desktop, and push for Android through the Expo push service.
- **Reading weight:** Choose host, Add project, Usage, Hosts, Settings (including per-host pages),
  Machine, Automations, History, the composer's model and agent labels, the side panel's tab labels
  (Files, Git, Work) and the Files panel draw their regular text at the chat's reading weight (500);
  heavier labels, headings and buttons are unchanged, and text you type stays 400 on the Mac.
  The sidebar's Settings tooltip now ends at
  its gear button instead of crossing the sidebar's edge.
- **A daemon and a CLI** (`hoorse`): the Bun daemon bridges OpenCode to the apps over an
  authenticated WebSocket, and the CLI administers it.
- **oc-plugin** (hoorse-oc-plugin), the OpenCode plugin for subagents, the Claude pool and accounts,
  ships in this repository as `packages/oc-plugin`; each host's OpenCode loads it from its own
  Hoorse checkout. Subagents no longer take a `permanent` option: every finished child can be
  archived automatically after ten idle minutes, and a follow-up revives it.
- **Hoorse Beta** installs beside Hoorse with its own identity, data folder and daemon.
- **Trustme:** a household build of the app with its own identity, web shell behind Access (bootstrap,
  same-origin encrypted route, PWA manifest and service worker), `--trustme` packaging for macOS, Android and iOS,
  and its own Android notification icon and colour. Browser Web Push subscriptions and the beta-train wiring wait on
  pending contract and rollout work.
- **Appearance:** on the Mac, text sizes default to Interface 15, Content 15.5 and Code 15, and line
  heights follow the Interface size. Six dark themes, including Monokai Pro Dark. Error and
  diff text meet AA contrast. Settings → Appearance → Sidebar hides any nav item, and so does a nav
  row's menu.
- **Sidebar and chat:** a 304-point sidebar with roomier rows, and drawer rows whose title gets the
  whole first line. The Done group starts collapsed, with its count at the right, and keeps the selected
  chat's row under it. Tool rows read like group summaries. A composer starts two lines tall, under a
  fading pill rail. Question tabs wrap on wide layouts, and permission cards show their saved scope
  on one line. Reloading with Cmd+R in a chat that shows a tool-call group no longer crashes the app.
  Sending a message from a chat scrolled up now always ends at the very bottom, under the reply.
  Archive and Mark as done update the sidebar immediately from a session's menu while the host
  request runs; a refusal restores the row and shows the existing error. The messages rail marks the
  prompt being read, at a reading line a quarter down the chat and the newest prompt at the bottom,
  and no longer repeats prompts as new ones stream in. Generated project icons
  show a semibold initial sized from the tile (`size × 0.5 + 2.5` pt, never under 12: 13.5 pt
  on the Mac sidebar, 15.5 pt on phones) on every surface.
- **Background commands:** a shell that has blocked a turn for three seconds offers **Move to
  background** at the right of the composer's pill row, or with Cmd+B on the Mac. The command
  keeps running as a background job and the turn continues.
- **Cards, picker and speed:** question and permission cards use two weights (550 for titles and
  buttons). The Mac's model picker grows to show every provider, and scrolls once it fills the room
  above its chip. Architect Inference and the AI Gateway show their own marks beside Claude Agent, OpenAI and OpenDesign.
  A running tool group does about half the work per call. Streaming code blocks wrap
  as settled ones do, so a reply no longer jumps when it ends. Switching sessions on a phone runs
  less script.
- **Subagents:** each row names the provider with the model (`architect/deepseek-v4.1-flash-1214-cheapest`)
  and shows that provider's mark. On a narrow row only the model ID truncates; the provider prefix stays.
- **Work card:** a session shows what needs you, the GitHub issues and pull requests it works on, and
  its folder's repositories, in a column beside the chat, a popover from the header's Work button, a
  Work tab in the side panel, or a phone sheet. Agents add to it with the new `needs_user`,
  `needs_user_done`, `work_link` and `work_unlink` tools; a `needs_user` call shows as a Needs you
  block in the chat, and tapping a need or link jumps to its row. A session with an open need shows
  as needing input in the sidebar and sends one "Needs you" push. The OpenCode sidebar gains the same
  sections. Links are read through `gh` and repositories through `git`, and both are optional.
- **Watches:** an agent can follow a linked pull request or issue (`work_link` with `watch`). The
  plugin reads it from GitHub once a minute and tells the session when checks pass or fail, a review
  decides, someone comments, or it merges or closes, at most one message per item every 5 minutes.
  The link's details in the Work card show what it watches. It needs `gh`.
- **Text:** macOS draws text with the system's font smoothing (`auto`) instead of `antialiased`, and the font weights from the theme are 50 lighter (350 to 650 in place of 400 to 700).
