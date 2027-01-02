# Changelog

What each version changed, newest first.

## 0.1.15 (not released)

- **Update everything together:** the app and a computer connect only when both run the same version of Hoorse. If they differ, the app says which one to update.
- **Finished subagents stay listed** until you or an agent archives them. They are no longer archived after ten idle minutes.
- **Messages between chats** now go through OpenCode's own tools, so an agent can write to another of your chats or start a new one. They show as **Message from** with their full text. Messages sent the old way no longer show.
- **Commits in the Git tab** refresh while an agent is still running, also in a repository with no base branch.
- **Code on the Mac** is drawn in SF Mono. It was usually Menlo.
- **Project and host pickers** look the same everywhere: the line is above the search box, and Escape clears what you typed before it closes.
- **Menus above the message box** use the app's standard sheets on phones. In a narrow Mac window, attach opens as a small popup.
- **Subagents that need you** show the same mark as everywhere else in the app.
- **Folder suggestions** match text the way the app's pickers do, so their order can differ a little. Exact names still come first.
- **Images** are stored at up to 1568 px on the long side, the most Claude looks at. It was 2000 px.
- **Trustme: helpers no longer have a Browser setting.** The browser tool never worked on Trustme's host.
- **Trustme: Google is connected from Settings only.** The terminal command for it is gone. Update Trustme's apps and its server together.
- **The `hoorse` command always prints JSON.** `--format`, `--no-color`, `hoorse start`, `status` and `restart` without `daemon`, and the old launch flags are gone. `hoorse daemon set-password` reads the password from standard input.
- **Older daemon logs** are now named `daemon.log.1`, `daemon.log.2` and so on.

## 0.1.14 (2027-01-01)

- **Five more themes** in Settings › Appearance: OpenCode Dark, with the OpenCode app's colours, and Monokai Pro Machine, Octagon, Ristretto and Spectrum.
- **Chats open at the bottom after a restart:** where you had scrolled to is no longer saved on the device. Switching between chats and Refresh (Cmd+R) still bring you back to where you were.

## 0.1.13 (2027-01-01)

- **Corners:** Settings › Appearance has a choice of how round the app is: Default, Nested, Sharp, Round or Pills. Default looks as before, and each device keeps its own.
- **Resuming after the Claude limit:** a session that resumed by itself while the limit was still on could stay stopped. It now waits for the next reset and tries again.
- **Archive:** a chat unarchived on another device while this one was reconnecting no longer stays listed as archived.

## 0.1.12 (2027-01-01)

- **Work or the side panel, one at a time:** the side panel has no Work tab any more. On the Mac and the iPad, opening the side panel hides Work and the Work button hides the side panel; press the button of the one you see to hide it.
- **Work has its own sheet on a phone,** from the Work pill above the message box or the chat's menu. The count of what needs you is now on that pill, and the side panel button opens the side panel on the tab you last used.
- **A line under Work's title,** in the pane beside the chat, level with the one under the chat's title.

## 0.1.11 (2027-01-01)

- **Separate panes:** on the Mac and the iPad, the sidebar, the chat and the side panel are rounded panes with a small gap between them, in place of the lines that divided them. Settings has the same two panes. Phones look as before.
- **Work is a pane too:** the Work card beside the chat (what needs you, tasks, links, repositories) has the window's full height and a title in place of a small outlined box, so more of it fits without scrolling. The chat keeps its width.
- **Tasks on a phone are in Work,** after Attention, as on a wide window. The tasks pill above the message box is gone there, and a session with nothing but tasks now has the Work pill. A subagent's tasks stay in its pill.
- **New session is one box:** the title, then the host, the project and its MCP servers sit on rows at the top of the message box instead of in separate boxes above it. The empty message box is a line taller.
- **The background tasks count** above the message box counts only what is still running. Finished tasks stay in its list until you dismiss them, and once nothing runs it says "Background work" with no number.
- **Fainter lines:** the outlines of cards, menus and the message box, and the lines between areas, are about half as strong in every theme. Corners are the same.
- **Usage in the sidebar** has no box any more: each plan shows its icon and percentage over a thin bar, lined up with the icons below. A plan you haven't used is grey.
- **"Hoorse ran into a problem"** no longer appears when an agent starts thinking while one of its tools is still running, or as you scroll a chat that is being written.
- **Long chats open faster on the Mac and the iPad:** one with thousands of messages takes about a third of the work to open and less memory, and scrolling it is as light as in a short chat. The marks beside a chat with more than 100 prompts are one stop for the keyboard and VoiceOver: the arrow keys, Home and End move through the prompts, and Return jumps to one.
- **Less work while sessions run:** the sidebar and the chat update only what changed, which helps most with several hosts. The Mac app wakes less while idle, and the Machine page stops reading while Settings covers it.
- **Coming back after a short disconnect** no longer loads the whole session list again. After ten minutes the app reads everything once more, in the background. A session archived while the app reconnects no longer goes missing from the archive.
- **History with thousands of archived sessions** opens at once instead of freezing the app for a moment.
- **Writing a long message on a phone** takes less work per key and less memory, and a reply with a long code block uses less power while it is written.
- **Your computer does less for the apps:** the daemon needs less than half the work for a small request, and OpenCode about 80% less to load a chat's history. With the 0.1.11 plugin, opening a folder is lighter too, and OpenCode does less while nothing runs.
- **Changes:** the commit box, history and sync follow at once after "Stage all" on a phone and after Refresh. Choosing a file does one quick check and reads the rest again only when something changed.
- **Trustme looks calmer:** a simpler sidebar, Dashboard and chat, with a helper's chats and files in one place. Agents are called helpers, their steps read as sentences, and chats no longer show the task list, the model picker or the schedule chip. Model and thinking are in the helper's Settings and also apply to its open chats.
- **Trustme: every helper has a face** in its own colour that shows what it is doing: wide eyes when it needs you, a smile when there is something to review, behind a laptop while it works, asleep when it is idle. A picture you uploaded stays, and the picture settings now offer a colour or an upload.
- **Trustme: you see what you approve.** A request shows the actual email or event with its links, pictures, Google account and calendar, says what a yes does, and can show exactly what will be sent. "Needs you" opens the chat that asks. A request that couldn't be shown while the host was away loads by itself once it is back.
- **Trustme: safer helpers.** Turning Web or Images off also covers web search and subagents, and a step that is running while Trustme restarts can't send mail, create events or run commands on the host. Nor can an agent send mail or create events on an OpenCode older than the tested one, and a server update keeps the OpenCode the host runs. A helper can now check on, wait for, stop and archive the subagents it starts, and never anyone else's.
- **Trustme: what you change stays.** Checklist ticks are saved, a deleted memory stays deleted, and editing a schedule keeps its history, time zone and end date.

## 0.1.10 (2026-12-30)

- **Spelling on the Mac:** misspelled words are underlined while you write a message, a session's title, an answer or a commit message. Nothing is corrected for you.
- **Downloads on the Mac ask where to save,** starting in Downloads. Cancel, and nothing is downloaded.
- **Paste image on Android:** the composer's "+" menu attaches the image you copied, as on iPhone and iPad.
- **"No matches" on a phone** shows in the Command Center when the keyboard is closed too. It used to sit below the edge of the screen.

## 0.1.9 (2026-12-30)

- **NSH 0.12.0,** the new release of the toolkit the apps are built with, on the Mac, iPad and Android.
- **Bigger downloads:** a file or an image up to 64 MB can be saved. The limit was 8 MB. A download over a slow connection has 15 minutes instead of one.
- **JSON is easier to read:** keys have their own colour, apart from the values, in Files, in code blocks and in changes.
- **A full disk no longer cuts you off:** a host still connects and a phone still registers for notifications when the device can't save. Adding, renaming or removing a host now says so when it couldn't be saved, instead of looking done and being lost at the next start.
- **On the Mac,** an open menu closes when you switch to another app, and a diagonal swipe over a code block or a table scrolls the chat too.
- **On Android,** the system's "Bold text" setting applies, and large text grows less at a raised system font size, as in other apps.
- **Android and private certificates:** a host whose certificate comes from an authority you installed on the phone yourself is now refused. Public certificates, Tailscale's included, and `ws://` routes work as before.
- **New Claude models:** one that is newer than the installed Claude Code is treated like Opus 5.6, Sonnet 5.6 or Fable 5.2, limits included, instead of like the releases before them.
- **Every library is current,** GitHub's checks included.

## 0.1.8 (2026-12-29)

- **One coloured icon per issue and pull request:** in the Work card and the composer's `#` list, an item's own icon now shows its state in GitHub's colours: green while open, purple once a pull request is merged or an issue is closed, red for a closed pull request and grey for a draft. The second icon before "Merged" is gone.
- **Issues in the Work card say their state by colour alone:** the row no longer writes "Closed" or a board status after an issue's title, only how many of its pull requests are merged. Unfold the issue for its board status and project.
- **More in a link's details:** an issue's board status and project, a pull request's branch and the number of failing checks were read from GitHub but never reached the card. They now show.
- **OpenCode 2.7.0** is the version Hoorse is built for and tested with; update OpenCode before Hoorse. Agents now read web pages from a script instead of with a separate web page tool. A permission request to use OpenCode's own API has a title of its own, and side threads you start with `/btw` in OpenCode's terminal app stay out of the sidebar and send no notifications.
- **Claude chats start right after OpenCode restarts:** Hoorse no longer refreshes Claude's model list by reconnecting it at startup, which hid every Claude model for a moment and made a chat resumed just then fail with "Model unavailable".
- **Every library is current,** among them ArkType, the Rust crates under the encrypted connection and, on Android, Google's push library. Nothing looks or works differently.
- **NSH 0.11.1,** a release of fixes: unusual images and deeply nested Markdown no longer crash an app, and lists keep their place better when the phone's keyboard closes or the phone turns.
- **Less CPU for git:** on a Mac, the reads behind the Work card, the Git tab and the composer's line counts take about half the CPU in a repository with several worktrees and far less in a very large one.
- **Side panel tabs scroll into view:** a tab you open or pick now shows whole, its close button included, instead of starting partly under "+", and stays whole when its name arrives, as a new side chat's does. If you scroll the strip yourself, it stays where you left it until you pick another tab.
- **Messages in sheets:** on a phone, the short messages that confirm or refuse something ("Committed", "Couldn't watch…") show in the Git, Files and Work sheets, on a Board item and over an open image. They used to appear behind them.
- **Android Back goes one step back** inside Add project, the model settings and a side chat's fullscreen message box, instead of closing the whole panel. On a tablet it also closes the panels it used to ignore.
- **Sheets and the keyboard:** a sheet's buttons no longer end partly behind the keyboard, a form takes the first tap on a control while the keyboard is up, and the side chat's message box sits as low as a chat's.
- **Taps outside a floating panel** on a tablet only close it; they no longer also press what is underneath.
- **Pickers stay put:** a list that updates while it's open (models loading, hosts connecting) keeps the highlighted row and your place, and shows the new text.
- **Git tab:** picking another file never shows the previous file's changes under its name, and starts at the top. In a commit, changed lines that start with `--` or `++` have their red or green, and a long branch name ends in "…".
- **Chat:** an open tool call stays as it is while others open or update, a long answer to an Attention item wraps instead of running off the screen, a reply with an image streams with less work, and line numbers in a file an agent read line up at large text sizes.
- **Keyboard:** Tab goes straight from field to field and from chat to chat, and the Board's table shows the row the arrow keys are on.
- **Less work for your computer:** a reply streams with a third less work, and switching chats, scrolling and long runs of tool calls take less too. With a chat on screen, Hoorse checks the folder's Git changes when an agent finishes a step or you come back to the window, and otherwise every ten seconds instead of every two, so an idle chat no longer keeps Git running. An edit made in another app can take up to ten seconds to show in the +/− count.
- **Less memory:** on the Mac and iPad, Hoorse keeps the last chat you left ready instead of the last two, which saves 14 to 29 MB after a round of long chats. The chat before that opens a moment slower, with its opened tool groups closed.
- **Finished subagents archive up to two minutes later:** the check for them runs every two minutes instead of every 30 seconds.
- **Small fixes:** a project icon that can't load shows its letter, a size field in Appearance drops a character it doesn't take, and on Android showing the password in Add host keeps the keyboard up.
- **Trustme: agents keep the files you attach.** Every file attached to a chat is saved in the agent's folder under `files/uploads`, in a folder for the day and with its own name, and the agent is told where. Since Trustme moved to OpenCode, attachments reached the agent as content only, and no file was kept.
- **Trustme: agents manage their files.** New tools let an agent list, move, rename, copy and delete files in all of its own folder. Nothing is overwritten, and a deleted file can be brought back for 30 days.
- **Trustme: agents have all their tools again.** Memories, Gmail, Calendar, the browser, Dashboard cards and messages to other agents were out of an agent's reach on recent OpenCode versions.
- **Trustme: more folders an agent's commands can write.** An agent's settings on the host can name folders of its own beside `files` and `images`. Its instructions, settings and memories stay protected, now also against another spelling of their names or a link that leads to them.
- **Trustme:** a widget an agent writes live says it is being drawn and then shows its content, instead of staying blank. Sliders in its cards are visible, a card keeps its open tab and typed text while the agent goes on, Return in a card's input sends it, number inputs take decimals and minus signs, and a picture shown live has its caption.

## 0.1.7 (2026-12-23)

- **NSH 0.11.0,** the finished release in place of the 2026-12-23 nightly. On the Mac, option lists grow to fit their longest entry, selected text stays selected when you press a button, and tooltips along a toolbar share one panel. On Android, photos show upright and sharp.
- **Work card:** a command an agent writes between ``` marks on one line shows in the Attention row, and a command that asks for permission is listed exactly as it will run.
- **Android keyboard follows your finger:** on Android 11 and later, drag the chat down into the keyboard and it moves with your finger, as on iPad: let go low to close it, or drag back up to keep typing. A quick flick still closes it, and a drag that stays above it leaves it open.
- **Side chat no longer floats:** on a phone, or wherever the side chat opens as a sheet, its message box now sits on the keyboard instead of a keyboard's height above it.
- **Trustme: every message carries its send time.** Each message an agent reads (a person's, another agent's, a schedule's prompt, a background note) starts with when it was sent, in the host's time zone with its weekday, and who sent it when a person did. Agents can now tell how long ago the earlier messages came, not only who sent the latest one. A compaction's summary carries none.
- **Trustme: new agents start on Claude Sonnet 5.6,** and the model list an app shows before it has the host's own offers Opus 5.6 and Sonnet 5.6 in place of 5.5.
- **Trustme: agents keep their older memories.** Entries written as `- <day> (<source>): text`, or as a bullet with no date, are read again.
- **Trustme: an agent can update a card from an older chat.** Calls stored under the old `mcp__trustme__` names count as the card's earlier versions again.

## 0.1.6 (2026-12-23)

- **Copy from an Attention block:** its text can be selected, a Copy button takes the whole item, and a command an agent puts in a code block has its own Copy. Links and formatting in it work as in a reply.
- **Discard and Unstage do what they say:** a file name with brackets or `*` means only that file, Discard under Changes keeps staged edits, and staged new or renamed files can be discarded. Discard leaves conflicted files alone, Stage all no longer stages files that still hold conflict markers, and both say when they couldn't do the job.
- **Push and pull:** Push works for a branch made from origin/main and when the only remote isn't called origin, and a refused push shows why. Pull no longer holds up other Git actions while it fetches, and a stuck hook or ssh times out. A commit refused by a hook shows the hook's last lines, and results stay with the repository they belong to.
- **Restore after "Stash & switch":** the Git tab offers the changes it stashed back when you return to the branch.
- **Unusual names in Git:** file names with `~` or `\` and branches that share a tag's name work. Hoorse's Git reads no longer run a repository's `core.fsmonitor` command.
- **Files:** Delete no longer removes a same-named neighbour when a name starts or ends with a space, and works on a link whose target is gone. A chat link to a folder outside the session's folder opens that folder, open files keep updating after a parent folder is removed, and a folder that can't be read closes with a message instead of replacing the tree. Add project's search recovers when a folder stops responding.
- **Large Markdown previews open faster:** past 200 KB, a preview no longer turns plain file paths into links.
- **Stop always stops,** also when the check for a scheduled automatic resume fails. A message caught by Stop is listed as "Not sent yet", with Send now and Remove; after Deny or Dismiss it is sent.
- **Remove worktree** says how many commits you would lose, offers to keep them as a branch and names the sessions still running there.
- **Archive and delete:** archiving a chat cancels its background jobs, so they no longer wake it. History's Delete asks again when a session started running or was restored while the question was open, bulk Unarchive reports the child sessions it couldn't restore, and a subagent's Archive shows progress.
- **Trustme: a household member reaches only their own agents.** A signed-in person can no longer read or change files on the host outside the agents they see, and the host's Git, configuration and MCP servers are closed to them. A `/word` command they send is refused, and so are file links and reply images that point outside the agent's folder. The daemon password keeps full access.
- **Rewind keeps your images and files:** they go back in the composer with the text, and Send and Queue wait while a rewind runs.
- **Chats after a gap:** a chat re-read after you were away no longer skips messages, older messages still load after a rewind on another device, and a chat opened at launch shows its saved copy at once. Archived and deleted chats no longer come back after a restart, a turn cut by a crash reads as ended, and Create after a lost reply opens the chat it made instead of a second one.
- **Subagents and side chats:** a parent woken by a subagent's question shows that it is working, a subagent counts what still works or asks below it, another agent's queued message waits in the queue until it is delivered, and a notification for a nested side chat opens it beside its parent. Command Center dates chats and folders by their last run.
- **Attachments:** Send waits for files still being read, files stay attached when the connection drops, and a folder dropped with files no longer rejects them. On a chat on the same machine the folder is attached too. HEIC, TIFF, AVIF and BMP images reach the model as PNG, or the app says why they can't. Pasting a copied file on the Mac no longer types its name.
- **Chats with screenshots open much faster on slow links,** on hosts where OpenCode's `experimental.media_blob` is turned on (it is off by default): the messages arrive first and each image loads when it comes into view. While the host is offline, images you haven't viewed since starting the app show a placeholder.
- **Drafts:** drafts with many images keep saving, and a draft that can't be saved says so.
- **Composer:** a message sent right after you pick a model uses that model, slow slash commands run, and the `@`, `/`, `$` and model lists recover after a reconnect or a config change. Keyboard shortcuts no longer act while you type in any field. A slow New session no longer forgets your Agent and model.
- **Questions:** a refused answer says why, and an answer over a question's limits says so before you send it.
- **Command Center** no longer jumps while agents work, and the prompt outline opens in chats with many attachments.
- **Git tab:** it updates while an agent works, history loads much faster, and large commits open without dropping the connection. Renames read as `old → new` and are staged and unstaged as one, merge commits list their files, and accented file names show as written. More than 5,000 changed files lists the first 5,000 with a notice. "Commits ahead" counts each changed line once, from the default branch. Conflicted files show their markers, a new link shows its path instead of the file behind it, and a commit or sync that fails after you switch repository says so.
- **Pull request watches:** a check that finishes under an earlier result, every new commit's result, other people's reviews and edited comments are reported. Replaced check runs no longer count, checks past 100 are read, and a closed draft reads as closed. An old login elsewhere or a lost network no longer reads as signed out of GitHub, and a spent rate limit waits for its reset.
- **Notifications:** a finished turn that leaves only shell commands running notifies after five minutes and reads Ready to review. A device keeps its notifications for 30 days after it last connected.
- **NSH nightly 2026-12-23 (`58f2f64`).** Searchable pickers on the Mac also match a row's description, a web link in a reply no longer offers file actions, Add project › Browse opens as a sheet on Hoorse's window, and the Hoorse Beta and Trustme icons on iPhone and iPad have a faint glass edge. A diff of a rewritten file keeps its unchanged lines lined up instead of showing one block removed and one added, and code after a comment keeps its colours. Numbers past 9 in an ordered list are no longer cut at their left edge.
- **Long messages stay inside the chat:** pasted logs and JSON wrap in the right-aligned message bubble instead of running off the left edge.
- **OpenCode 2.6.7:** the tested OpenCode is 2.6.7. Claude agents can call a tool by its short name (`render_spec` as well as `mcp__opencode__render_spec`), so a chat that restarts its Claude session from earlier history no longer loses its tools. OpenCode 2.6.5 changed how idle sessions wake, so the plugin now admits and wakes in one write: `peer_send`, Work card watch updates and their wake-ups reach idle sessions again on 2.6.5 and later.
- **Trustme: Gemini 4 Hydrogen.** Agents can run Gemini 4 Hydrogen beside Gemini 4 Neon and Gemini Helium, on the same Gemini AI key, at half Neon's price per token. It is in each agent's model picker.
- **Trustme: Clear chat.** The trash at the end of an agent's chat tabs (the foot of the Chats sheet on a phone) deletes every message of the chat on screen, for everyone who uses the agent, after you confirm. The chat stays, so its schedules and the agents that message it still reach it, and the agent's memories stay. It waits while a reply is running.
- **The tasks pill after a rewind:** rewinding or clearing a chat could leave "Tasks unavailable" above the composer, when the list's read ran into the rewind's own change. The read now runs again.
- **Trustme: a card sent as text draws.** When a model sent a `render_spec` spec (or its patches, or a widget's edits) as a JSON string, OpenCode ran the call with the parsed value but stored the string, so the card stayed on "This card is still being drawn." The app and the plugin now read the stored string the same way.

## 0.1.5 (2026-12-19)

- **Trustme: Gemini Helium.** Agents can run Gemini Helium beside Gemini 4 Neon, on the same Gemini AI key, at half Neon's price per token. It is in each agent's model picker and in Settings → Providers.
- **A session's issues and pull requests in the sidebar:** a session row whose Work card links issues or pull requests gets a third line with each link's kind glyph and #number, in the Work card's order, as many as fit the row's width (six at most) and then "+N" for the rest. A row with no links stays two lines. It reads the Work record the session list already carries, so it makes no request, and a link change redraws only that row. History's rows are unchanged.
- **Right-click a Work card link:** a right-click on an issue or pull request in the Work card's Links (a held finger on the phone) opens its actions, Open on the Board and Open on GitHub, without unfolding the row.
- **Automations is off in the sidebar by default:** the Automations row no longer shows until you turn it on in Settings › Appearance › Sidebar; the palette still opens it. A device where you already changed a sidebar switch keeps its saved choice.
- **OpenKodo in Usage:** the Usage panel and the sidebar's usage line show OpenKodo's 5-hour and weekly quota after OpenDesign, with its own pins, on a host whose plugin has an OpenKodo key (`~/.config/opencode-improved/openkodo-key`). The TUI's Usage section lists it too.
- **A pull request stays under its issue:** when an agent re-adds a linked pull request only to stop or change its watch, or the Board links it again, it keeps its place under its issue in the Work card instead of moving to the top level.
- **Plainer model picker headings:** a provider's heading in the Mac and iPad model picker is its name alone, without the provider's mark (each model row has it) or the model count.
- **Board Table rows:** a row is 40 pt tall instead of 36 and takes the Work card's link-row fill under the pointer. A right click (a long press on touch) opens the item menu on every item row, including an issue's pull requests, which had none. Status labels are a step larger: a column's or group's name and count and a Table row's Status.
- **Board Table headers:** the Table's column titles are readable again in dark mode.
- **Not assigned on the Board:** the Project view's switch reads Mine · Not assigned · Team. Not assigned keeps the cards whose issue has no assignee, with the plugin's count in the switch, the columns and the phone's chips. The choice is saved like Mine and Team.
- **No offline note in the sidebar:** the sidebar no longer shows "Offline · last updated …" or "Connecting" for an unreachable host. The chat's note above the composer stays.
- **Confirmations are the system's alert:** archive, delete, remove worktree, discard, rewind, restart and the other confirmations use the Mac's, iPhone's and Android's own alert instead of a themed card, and destructive ones take the system's destructive style. An alert stays up when you change pages and acts on what you picked. Remove host keeps its form.
- **Searchable pickers:** the pointer and the keys share one highlight, so two rows are never lit at once, and Page Up and Page Down page. Opening a picker of 300 hosts takes 2 ms instead of 15.
- **The branch sheet's keys:** Up and Down move a highlight past the current branch, Return switches to it and Escape closes the sheet.
- **Question forms:** Left, Right, Home and End move between a question's tabs, the tab row is one Tab stop, and a multi-select option is a checkbox.
- **HTML in a reply renders as markup:** `<kbd>` as keys, `<u>` underlined, `<mark>` highlighted (in Find's colour), `<sub>` and `<sup>`, `<small>`, headings, tables and lists as real ones, and `<details>` as a collapsed disclosure. Script and style still go, `javascript:` links are still refused and remote images still wait for Load. Parsing a 29 KB HTML reply takes 5 ms instead of 163.
- **Single tildes stay literal:** `~old~ new` shows its tildes in the timeline and the Files Markdown preview. `~~old~~` is still struck.
- **Edit counts match the diff:** an edit's +N −M and the permission card's counts come from the diff box's own diff, so an edit of more than 500 changed lines shows its real counts.
- **Key chips on the Mac:** Return shows ↩, Escape ⎋, Tab ⇥, Delete ⌦ and Space "Space".
- **Turn stats:** speed and duration come from OpenCode's own functions. A step with hidden thinking or a burst-delivered tool call is timed from the request, so its speed reads lower, as in OpenCode.
- **Board details:** the item page's kind glyph matches the cards (a merged pull request shows git-merge, a closed one is red, a closed issue purple), and the Table's people cell shows three avatars and "+N".
- **Folder search:** the Command Center finds a folder by words from different places, such as its name and one of its sessions' titles.
- **Error text:** Git, Files, Automations and Host settings › Logs and Projects show the daemon's own sentence for a refused request, without `requestType=… code=…`.
- **Reveal in Finder** goes through NSH, which reveals paths under your home folder and /Applications; a worktree in /tmp, /Volumes or /opt no longer reveals from Files.
- **TUI:** the Attention dialog is OpenCode's own confirm dialog, with Dismiss and Close (the `d` key is gone), and the Context section is OpenCode's own. If your `cli.json` lists `-opencode.sidebar.context`, remove that entry, or the TUI shows no Context.
- **ALL_PROXY for the daemon:** with no `HTTP_PROXY` or `HTTPS_PROXY` set, the daemon sends its outside requests through an HTTP(S) proxy named in `ALL_PROXY` or `all_proxy`, as curl does. `NO_PROXY`, local and Tailscale addresses still go direct, and a SOCKS `ALL_PROXY` is still not used.
- **Internal: stable Bun 1.5.0.** The repo, CI and every Mac use the stable Bun 1.5.0 named in `scripts/bun-version.txt` instead of the latest canary, and the canary install, resolver and updater are gone. The daemon, CLI and scripts type against `@types/bun` 1.5.0; the plugin stays on 1.4.4, the Bun OpenCode 2.6.4 runs it on.
- **Internal: type-aware lint.** `bun lint` checks types in every package: the daemon, client, protocol, CLI, scripts and Trustme (1,679 findings fixed, including an unhandled rejection when the client's hello send failed after admission, a binary frame that could read as `[object Blob]`, and dropped stdin writes in the SSH runner) and oc-plugin (1,282, including `dispose()` promises the send-hide and Work releases dropped, an unawaited account event stop, and a log that printed `[object Request]`).
- **Internal: fewer dependencies and less test code.** `taze`, `ws` and `tsx` are gone (with `tsx`, esbuild and its platform packages), the daemon's Node-run test fixtures run on Bun, and about 4,500 lines of tests that repeated others or could not fail are deleted.
- **Internal: the shims for hosts and saved data from before 0.1.4 are gone.** Every host and device runs 0.1.4, so the app's minimum daemon is now 0.1.4 and the app, daemon and plugin go out as one matched set. A request the daemon no longer takes fails as an unknown request (a version mismatch) instead of a named "update the app" refusal, and the log list and a log delete carry no client logs. The wire keeps what 0.1.4 peers require (`kind` on folder creation, `size` and `modifiedAt` on file-list entries), so a 0.1.4 app and a 0.1.4 daemon still work with the 0.1.5 one.
- **A host that lacks a feature says so once, in plain words:** the Board's "outdated host" lines, the composer's "Update … to search issues" and the hidden-projects fallback are replaced by one message, "Update Hoorse on this host to use this feature.", and the Board no longer filters on the device for a host without `facets`.
- **The context meter reads only OpenCode's own usage:** where OpenCode can't answer, the meter shows no data instead of summing the transcript.
- **Saved values from older builds stay as they are:** a Work column width saved as a name (`narrow`, `plus10`, `custom60`…) reads as Standard, text sizes saved at an earlier build's defaults stay the sizes you have, a hidden "Schedules" sidebar row stays visible as Automations, project colours and images picked before stamping no longer apply, a 320 or 288 pt sidebar width is kept, and host passwords or Cloudflare Access headers saved in plain Storage are not moved into the Keychain (re-enter them if a host asks).
- **Old transcripts:** a tool call from before the current tool names shows its humanized name, and an automation prompt recorded as `schedule` carries no Automation label.

## 0.1.4 (2026-12-18)

- **New session no longer makes worktrees:** the New worktree choice and its name field are gone from New session, and the daemon no longer forwards OpenCode's `worktree.create`. Agents create a worktree through OpenCode when a task needs one. Remove worktree… stays in a session's row menu.
- **Work card sections collapse:** press a section's title (Attention, Tasks, Automations, Links, Repository) to collapse or expand it, as the sidebar's status groups do. A chevron shows after the title while you hover it and while it is collapsed, and a collapsed section keeps its count. The choice is kept on the device for every session's card, across relaunches. On touch the titles are 44 pt tall.
- **A repository's worktrees fold in the Work card:** several worktrees now sit behind one "N worktrees" row, folded until you press it, and unfold as list rows, each with a branch glyph. A single worktree still shows its row. A worktree's branch is left out when it only repeats the folder's name (`fix/token-xyz` under `token-xyz`, `chat-width` under `hoorse-chat-width`).
- **Link statuses in colour:** in the Work card's Links and Repository PR rows, a pull request's state reads green when Ready or Approved, red for Changes requested, failing checks or Closed, orange for Review required, purple when Merged and muted as a Draft. An issue's project Status takes its option's colour from GitHub ("Ready for review" green when the option is green).
- **No "Show in chat" in the Work card:** an unfolded link's actions are Open on the Board and GitHub.
- **The phone's Work pill is always there:** the Work pill, first in the composer's pill row on a phone, now shows for every session with a Work card (links, a repository, tasks or automations), not only while something needs you. Tapping it opens the Work tab. A subagent and a session with an empty card still show none.
- **The Board's To Do column:** the Status options a project lists before its first one that says work has begun (Triage, Backlog, Next Sprint Planning, Todo…) are now one column named To Do, so the board fits the window. Its count is their sum, its cards are theirs newest first, and Show more reads every one of them. The phone's chips and the Table fold the same way; a Table row still shows its own Status. The item page's Status picker keeps the project's real options.

## 0.1.3 (2026-12-18)

- **Tested against OpenCode 2.6.4:** Hoorse requires and tests OpenCode 2.6.4 (`@opencode/client` and `@opencode/plugin` 2.6.4; the test binary is the official 2.6.4 release). A host on 2.6.4 shows no version warning in Settings or the problem log; a host on 2.6.3 or older now reads as older than the tested version, so Hoorse can read it but refuses changes until OpenCode is updated, and a newer one still shows the warning. OpenCode 2.6.4 cuts a long tool output in the middle, keeping its start and end with a note of the cut and the file that holds the whole output (it kept only the start before).
- **The Board's item page uses the chat's width:** the title, details, description and comments were a narrow column (about 640 pt of text) at the left of the page. They are now one centred column as wide as the chat, so Settings › Appearance › Layout › Chat width (Standard 900 pt, Wide, Wider or Full window) sets both; a narrow window or the phone's sheet still fills its width.
- **The Work card lists what is scheduled for a session:** a new Automations section, after Attention and Tasks, shows the session's timers, wake-ups and crons ("wake me in 5 minutes", "every 5 min", a Claude quota resume), the ones its subagents set and the ones aimed at it from other sessions, soonest first with their state and next run. A finished one-off timer drops off. Press a row to open it on the Automations screen. It shows in the column, the popover, the tab and the phone sheet, and a session with nothing else but a wake-up now has a card.
- **`#` works in New session:** with a project picked, `#` lists the open issues and pull requests of its GitHub repositories on the picked host, as it does in a session, and the one you pick joins the first prompt as a link. With no project picked it stays text. The host's plugin needs this version.
- **Internal: dependencies are at their latest:** every npm package and Rust crate moved to its latest release the
  OpenCode 2.6.3, cc-proxy, NSH and Bun pins allow (ArkType and `@ark/aot` 3.0.10, `@noble/*` 2.5, `@lezer/markdown`
  1.8.3, Knip, `ws`, `tsx`, TypeScript 7.1 with the native `tsc`; x25519-dalek 3 and chacha20poly1305 0.11 in
  `hoorse-crypto`, with fixtures from other implementations that pin the wire bytes). Nothing a person sees or does
  changed: Lucide 1.94 stays out because it redraws the Send icon.
- **An empty Status column on the Board keeps its width:** under Mine, or on a board with nothing in it, a column with no items folded to a thin strip with no name. It is now as wide as the others, with its name and count, and says "No items".
- **The Board's text follows the Work card size setting:** the Board drew its titles and details at sizes of its own. Its rows, cards, session titles and details are now on the same steps as the Work card, so Settings › Appearance › Work card size moves both together; on a Mac at the default size the titles go from 13 to 14 pt and the details from 12.5 to 13.5 pt.
- **Board:** an issue page shows the opening of its pull request's description under "From the PR".
- **Board:** a Project column's … menu has "Show all" and "Open on GitHub".
- **Board:** starting a session from an item says the item is in the composer as a link.
- **Board:** one host reads GitHub for the Board, and a device has no choice of it: a host that keeps the Board fresh in the background when one is connected, else the local host, else the first connected one. Sources shows it as one line, "Read on <host> · keeps the Board fresh every 5 minutes".
- **Board alerts:** the daemon can push when checks fail on your pull request, changes are requested, or a review is requested from you. On by default per device; it works only from the host that device reads the Board from.
- **Board alerts on your devices:** failed checks, requested changes and review requests on your pull requests notify the phone or Mac that reads the Board, and a tap or `hoorse://board?item=…` link opens the item. Turn it off in Board sources › This device.
- **Board:** Search, Label and Assignee filters narrow the Board; the host filters, so a filter costs no GitHub call.
- **Project:** a Table layout beside the columns on wide windows. Rows are grouped by Status, with each issue's pull requests as rows under it (checks, review, size and session), your rows tinted, and Done folded. Switch with the two icons at the end of the toolbar.
- **Board:** people now show their GitHub photo in a rounded square. Your host fetches it, the app never calls GitHub, and the initial stays while it loads or when there is none.
- **A Work column width you type:** Settings › Appearance › Layout › Work column width is now a percent field, per device, instead of a menu of fixed choices. Type the extra width over Standard's 240 pt as a whole number from −17 to 100 (199 to 480 pt); 0 is Standard, and the column follows each number as you type it. It still shows beside the chat only where it leaves the chat 720 pt and otherwise falls back to the popover. A width saved by an earlier Beta keeps its size, and an older app reads the new value as Standard.
- **New session can start a session in a new worktree:** in a git project it can start a session in a new worktree (OpenCode's `worktree.create`, with an optional name and the project's start command), and the row menu of a session in one of a project's worktrees offers Remove worktree…, which asks first, asks again if git refuses a changed checkout, and leaves the session in the sidebar and History without its folder.
- **The Usage modal and the sidebar's Usage card draw their text one weight step lighter.**
- **The Board is the Project view:** the other views and the view switch are gone, and a pull request linked to an issue shows inside that issue's card.
- **The sidebar's Board row draws no number:** how many items need you is in its tooltip and its VoiceOver label ("Board · 3 need you"), as on the icon strip's Board button.
- **Built with NSH v0.10.1:** the app moved from an NSH nightly of the 0.10.0 line to the 0.10.1 release.

## 0.1.2 (2026-12-18)

- **A turn starts smoother:** the thinking row, its icons and its shimmer were built again by every frame of the reasoning text and by every reply delta below it, so the first second of each turn did about ten times the work it needed. They stay in place now (on the 200-message test chat, a word of reasoning costs 6 mount items instead of 400).
- **A chat stops working when its turn is cut short:** when OpenCode ended a turn with a shutdown (it also does after a denied permission or a dismissed question), the chat kept its "working" indicator and showed no footer under the turn until the next turn ended. The indicator goes now and the footer shows; a run that starts again brings the indicator back.
- **The daemon no longer reads four log environment variables:** `HOORSE_LOG`, `HOORSE_LOG_CONSOLE_LEVEL`, `HOORSE_LOG_ROTATE_SIZE` and `HOORSE_LOG_ROTATE_COUNT` are gone; none was documented. `HOORSE_LOG_LEVEL` still sets the log level, and `log.console.level` and `log.file.rotate` in `config.json` set the console level and the log file's rotation size and count (defaults 10m and 3 files). A daemon started with one of the four set now uses its `config.json` value or the default.
- **A pull that cannot fast-forward says so:** a failed Pull in a diverged branch showed git's first line of output, the fetch's "From /path/to/remote", instead of the refusal. It now shows "Not possible to fast-forward, aborting." Every Git action that fails (stage, commit, switch, stash, fetch, pull, push) shows git's `fatal:` or `error:` line the same way, skipping what git prints before it; a failure with neither reads as its first line that is not a hint, as before.
- **OpenCode no longer leaves a temporary folder behind at every start:** each OpenCode process made a `oc-cc-proxy-…` folder in the temporary directory for its Claude launch script and nothing removed it (187 piled up on one Mac). The plugin now removes the folder when the process exits, and a start removes the ones left by processes that were killed. Folders from earlier versions stay until the system clears the temporary directory. The plugin carries it; the app and the daemon are unchanged.
- **A local MCP server that exits is back on the next call, without mcp-supervise:** Hoorse no longer ships `mcp-supervise`, the helper that sat in front of a local MCP server such as `cua-driver mcp`. OpenCode 2.6 reconnects such a server by itself and the next call reaches the new process, which was the helper's job. The one call a server's exit interrupts now fails with OpenCode's "Connection closed: MCP server process exited…" and the server's own error, where it used to say "mcp-supervise is restarting it, retry the request". A config that still starts the server through `mcp-supervise` keeps working with no edit: the plugin starts the server directly. The plugin carries it; the app and the daemon are unchanged, and the app bundle has one less program.
- **The Board opens with data after a restart:** the host keeps the last reading of the Project view and of My work, and answers with it until a fresh read lands, which the app fetches within seconds. Reading My work also reads the saved project, so switching to the Project view no longer waits on GitHub.
- **Dialog and sheet action buttons draw one weight lighter:** the 44 pt buttons of a dialog or a sheet now draw their label one weight step lighter, so Send reads 500 instead of 550 and Cancel 400 instead of 450 at Font weight 0. The smaller buttons keep their weights, and the Font weight step still applies on top.
- **The Board's Project header names the project and its owner:** it read the raw source of the Board's project; it now reads "<title> · <owner>" from the Project view's last answer ("<title> · Team" or "Mine" on a phone), and the owner alone until the first answer arrives.
- **The "Board" title keeps its room in a narrow window:** at about 1000 pt wide the title shrank before the subtitle. The subtitle is cut first now.
- **A Done card names only the pull requests that merged:** a closing pull request that was closed without merging read as merged. The line now counts only merged closers and says Done when none merged, and a closed pull request's card says Closed. An open issue's linked-PR line prefers an open closing pull request, as the item page does.
- **The sidebar's Board row has no needs dot:** the Needs you count is plain text, and in the icon strip the Board button draws no badge; its tooltip and label say "Board · 2 need you" while anything needs you.
- **Board cards leave out marks that say nothing:** a card draws only other people's initials, since Mine/Team already says which cards are yours, and a session's folder tile shows only when the linked sessions span two or more folders, on the cards and on the item page.
- **A Claude parent waits out its subagents' usage limit:** when a subagent stopped on the Claude usage limit, its report woke the parent at once, and the parent's turn failed on the same limit. The report now reaches the parent when the limit resets, together with the reports of other subagents that stopped meanwhile, in the order they arrived, in one turn. Sending the parent a message delivers them at once.
- **The Board can read GitHub with your own token:** put `HOORSE_BOARD_GITHUB_TOKEN` in `~/.config/hoorse/.env` on a host and the plugin reads the Board's GraphQL over HTTP with it, ahead of `gh`'s own token and the `gh` command. Only the plugin reads the file, and the token stays in its memory: never in a process environment, a log, an error or an answer.
- **The Board can be limited to some owners:** `HOORSE_BOARD_OWNERS` in the same file lists the GitHub users or organizations whose items the Board shows. My work and the project suggestion search only them, cards from other owners' repositories drop out of a project, and the empty state of My work and the Sources sheet name the owners. Unset changes nothing, and every device gets it from the host.
- **A host can refresh the Board in the background:** with `"boardRefresh": true` in the plugin's options (off unless set), the host reads again, every 5 minutes, the readings a device asked for in the last 7 days (My work and the saved project), even when OpenCode has unloaded every folder, and waits out a GitHub rate limit until the reset GitHub names.

## 0.1.1 (2026-12-18)

- **Unchanged lists are not sent again:** when the app reconnects or opens again, it asks for the folder list (and in
  Trustme the agents, people and cards) with a tag of the copy it kept, and a host on this version answers "unchanged"
  instead of sending the list again. An older host answers as before.
- **Font weight has −100 and +100 steps:** Settings › Appearance › Fonts › Font weight now offers −100 / −50 / 0 / +50 / +100 (default 0), per device. At −100 text draws 250/200/300/350/400/450 and at +100 450/400/500/550/600/650 (regular, normal, book, medium, semibold, bold), so every weight stays different from the others at every step; text now spans 200 to 650 instead of 250 to 600. Code, diffs, command output and the file Editor still never take the step and top out at 600. An older Hoorse that reads a saved −100 or +100 treats it as −50 or +50.
- **Archived chats no longer stay running:** a subagent whose turn a service restart cut short, and that OpenCode never resumed, kept reading busy after you archived it. Archiving now settles it first, without a model call.
- **Long Claude sessions compact again:** a compaction summary over 32,000 tokens failed with "Claude's response exceeded the 32000 output token maximum", so the session kept growing toward its window. Compaction and other one-shot Claude calls now let Claude Code use the model's full output limit.
- **Tested against OpenCode 2.6.3:** Hoorse requires and tests OpenCode 2.6.3 (`@opencode/client` and `@opencode/plugin` 2.6.3; the test binary is the official 2.6.3 release). A host on 2.6.3 shows no version warning in Settings or the problem log; a host on 2.6.0 to 2.6.2 now reads as older than the tested version, so Hoorse can read it but refuses changes until OpenCode is updated, and a newer one still shows the warning.
- **A stuck login shell no longer costs a 30 s launch or a bare PATH:** the Mac app asks the login shell for its environment before it starts the local daemon. When that shell did not answer (a dotfile waiting on a macOS privacy prompt, say), the app waited 30 s and then started the daemon with only the system directories, which cannot find `gh`, `bun` or a Homebrew `git`. It now waits at most 10 s and falls back to the inherited PATH with `~/.local/bin`, `~/.bun/bin`, `/opt/homebrew/bin`, `/opt/homebrew/sbin` and `/usr/local/bin` put in front of it when it lacks them. A shell that answers is used as before.
- **A deleted project folder can stay in the list for up to two hours:** OpenCode now removes a project whose folder and worktrees are all gone, hourly and only after the project has been idle for an hour, and Hoorse no longer checks the folders itself, so such a project stays listed until then (it used to leave at once). Hidden projects, the hidden list and project icons are unchanged.
- **Question tabs wrap instead of scrolling sideways:** a question card with more titles than fit on one line now wraps them onto as many lines as they need on the Mac, iPad and phone instead of sitting in one horizontal strip that scrolled sideways. Every tab keeps its full title, ending in "…" only when a single title is wider than the card. The active fill, answered check, focus ring, 28 pt desktop and 44 pt phone press areas, 6 pt gaps (16 pt between touch rows so press areas do not overlap), tablist roles and keyboard order are unchanged, and a card whose tabs fit on one line looks as before.
- **The Work card's branch total has its own line in the narrow column:** in the Narrow and Standard Mac columns and the popover, a repository's branch total (`+5.2k −816`) sat on the branch's line beside the ahead and behind and the uncommitted figures, so the branch name shrank to an ellipsis, and on a worktree's row the two pairs of figures drew over each other. The total now goes on a line of its own under the uncommitted figures, right-aligned, on the work tree's rows, each nested repository and each worktree with a full row. The Wide column, the side-panel tab and the phone sheet are wider and look exactly as they did.
- **"Resolved by you" shows on every device:** when you resolve or answer an Attention item, the plugin now records in the Work record that the user did it, so the transcript block on your other devices says "Resolved by you" too, not only on the one you pressed. An item the agent clears itself still says "Resolved", and the text of your answer ("Answered: <text>") stays on the device that sent it. The agent's note that you resolved an item is unchanged. Update the plugin, the daemon and the app together: an older plugin writes no such field, so its items say "Resolved" on the other devices, and an older app ignores it.
- **The Work card lists nested repositories before the wrapper that contains them:** in a folder that is a GitHub repository and holds the repositories you work in (a wrapper around a nested clone), the Repository section lists the nested ones first and the wrapper last. It listed the wrapper first when it had its own GitHub remote. The nested ones keep their order (most uncommitted files first, then by name), and a wrapper with no GitHub remote was already last. The composer's `#` list is unchanged. An older plugin lists the wrapper first.
- **A file link in a session started in the home folder no longer logs a daemon error:** pressing `file:///<home>/…/chart.html` (or any path link) asked the daemon to list the home folder to see whether the name was a folder, and the daemon refused with an error and a stack in its problem log. The app now skips that question in the home folder and at the disk root, and the link opens as a file as before
- **Another session's turn, rename or usage no longer rebuilds the tool call rows of the chat you are reading:** every change to the host's session list made the open chat build its tool call rows (their badges, icons and text) again. A rename of another session in a chat with tool call groups took 4 commits, 462 mount items and 338 layouts and now takes none of the three
- **The Board:** a new Board row in the sidebar, after Machine, opens your GitHub work beside your sessions. The host's `gh` reads everything, through the plugin, so nothing is set up on the device.
  - **My work** (the default) groups your issues, pull requests and reviews by what they need: Needs you, Waiting on others, You approved and Shipped today. Each row shows its checks, reviewers and age. An item a session links moves to Needs you while that session has an open Attention item, and the row shows that item. The sidebar row shows the Needs you count, read every 5 minutes while the row is visible; a hidden row reads nothing. A wide window adds a Today rail.
  - **Project** shows one GitHub project's Status columns, with a Mine/Team filter and Show more. On a phone it shows one column at a time, with status chips to switch. With no project saved, the Board uses the project your open items are on most often.
  - **The item page** (a sheet on a phone) shows an issue or pull request with its text and comments, its checks with the failing ones first, its reviews, and the sessions that link it.
  - **Start session** from an item: Hoorse picks the folder that holds the repository, creates the session, links the item in its Work card and fills in the composer without sending, then opens the session.
  - **From the item menu and page** you can also set the project Status, assign yourself or watch the item on GitHub. A control you can't use stays visible but disabled, with the reason.
  - **The Work card goes the other way:** an unfolded link has a Board action that opens the item page, and its project row now reads Project.
  - **Sources** live on the host, so every device sees the same Board: one project, which you can change or clear, and three Your items switches, on by default. Each device picks which connected host's `gh` reads the Board.
  - The Board reads every 60 s only while it shows. After the first read of My work or a project, each poll answers at once with the last reading while the next one is read behind it. A host whose Hoorse predates the Board says "Update Hoorse on this host to use the Board", and a host whose `gh` is missing or signed out says that instead. The Board is not in Trustme builds.
- **The Work card's Attention rows keep their text clear of the hover actions without changing at rest:** hovering or focusing a need row shows Answer and the resolve ✓ over the row's right end on a masked fade plate—about 24 pt from transparent to the row's hover background, then solid behind the buttons—so the text fades out under them instead of being cut mid-word beside a button. The resting row keeps Beta 33's full width and pixels, nothing moves on hover, the full text stays in the tooltip, and the phone sheet's always-visible actions are unchanged.
- **The Files tree is NSH's tree:** the arrow keys and Home and End move through the rows, Left and Right collapse and expand a folder, typing a letter jumps to the next name that starts with it, and Return opens the selected file. A click still opens a file or opens and closes a folder, and the right-click menu and dragging a file onto the session work as before.
- **The Git tab's file diff is drawn by the native diff view:** a changed file's lines now have syntax colours, the changed words marked inside each line and +/- signs, and the phone shows old and new line numbers. The `@@` hunk lines are gone. Split, Unified, Wrap, Hide whitespace and Collapse work as before; Hide whitespace waits for the host's re-read instead of filtering the loaded patch at once.
- **Lists sort accented letters with their base letter:** names with `ø`, `ß`, `æ`, `đ`, `ł`, `ð` or `þ` now sort among the letters they derive from (an `ø` after the o's) instead of after `z`, in the project, model, file and Git lists. Marks such as `$ + ~` sort by character code among the other punctuation.
- **Host colour, sidebar badge, Logs source and History filter menus are NSH selects:** the lists have taller rows, show the current value highlighted and cast a shadow, and the colour list shows 10 colours before it scrolls instead of 14. On iPhone, iPad and Android the colour, badge and source pickers open as sheets instead of popovers.
- **The question line in question cards reads at 400:** the question text now draws at the chat body's weight (400 at Font weight 0, following the setting) inside the stream instead of lifting one step to 450. Option labels, descriptions, tabs and buttons keep their weights.
- **Markdown bold is 500 instead of 550:** strong text (`**…**` and `__…__`, and HTML `<b>`, `<strong>` and `<summary>`) in chat, cards, tools, side questions and the Files preview draws at semibold: 500 at Font weight 0, 450 at −50 and 550 at +50, on the Mac, iPad and phone. Headings and table headers stay 550, body text stays 400, and code inside bold keeps its 600. The weight is set explicitly so the native engines do not fall back to their own bold face.
- **The Work card's rows read at the chat's weight:** row text in the Work card now draws at book (400), the same as chat paragraphs and the composer, instead of normal (300), and at Font weight +50 draws 450; section headings keep medium (450 at 0), mono branch names keep code's 400, and desktop tooltips stay normal (300). Sizes are unchanged. This covers the Mac column, popover, side-panel tab and phone sheet.
- **A setting for the Work column's width:** Settings › Appearance › Layout has a Work column width menu with five choices, Narrow (200 pt), Standard, +10% (264 pt), +25% (300 pt) and +40% (336 pt), per device, to give branch names, titles and tasks more room or the chat more. The width covers the Tasks section too, which is part of the column. Standard is the column as it was (240 pt, 264 pt on a wide window) and the default; the percentages are over its 240 pt. The column shows beside the chat only where it leaves the chat 720 pt, so +10% needs 1016 pt beside the sidebar, +25% 1052 pt and +40% 1088 pt (a window of about 1392 pt with the open sidebar), and a column that does not fit falls back to the popover under the Work button, as Standard does below 992 pt; Narrow needs 952 pt. The change applies to the open chat at once, without reloading it. A width saved as Wide in Beta 34 or 35 reads as +40%, the same 336 pt. The popover, the side-panel tab and the phone sheet keep their widths. An older app ignores the setting.
- **Sessions start with about 2,300 fewer tokens of Hoorse's own text:** the plugin's part of the first request is shorter, with every feature and rule kept. Only `subagent_wait` and `subagent_status` are listed in the Code Mode catalog now; an agent finds `subagent_list`, `subagent_cancel`, `subagent_archive` and `peer_status` with `search({ namespace: "delegation" })` and calls the path it returns, which costs one extra `execute` turn the first time. The Work card guidance is 970 characters instead of 2,090 (every rule is still there: what `needs_user` is for, that it notifies no one, that you may answer or resolve an item and the agent is told, which pull requests and issues to link and under what, when to watch, no URLs in replies). A subagent that cannot launch subagents no longer carries `subagent_send`; it keeps `peer_send` and the question tool. The descriptions of `subagent`, `subagent_wait`, `subagent_status`, `peer_send` and `edit_work_items` are shorter, and the wait-and-status instruction is said once. Measured on an isolated OpenCode 2.6.1 with the Hoorse plugin: a root session's first request went from 42,164 to 35,689 characters (about 15.1k to 12.8k tokens) and a subagent's from 32,791 to 26,762 (about 11.7k to 9.6k). OpenCode's own agent docs point to `tools.opencode.models`, which the plugin had moved to `tools.delegation.models`; it stays where the docs say. Each (model, root or subagent) prompt cache pays one cold write after this update.
- **Starting a turn no longer rebuilds the footers of the turns above it:** a new prompt made every earlier reply's footer a new row, so each one built its buttons again. In a chat of 80 turns the reasoning step that follows takes 321 bridge operations instead of 731
- **Renaming a session or finishing a step no longer rebuilds the footers under the replies on screen:** the Copy turn, Fork and Turn stats buttons of every visible reply were built again whenever the session's info changed. A rename in a chat of 80 turns took 485 mount items and two commits and now takes 5 and one; a turn ending takes 814 bridge operations instead of 1,686
- **Font weight is back, and phones match Mac and iPad:** Settings › Appearance › Fonts has its Font weight row again with three steps, −50 / 0 / +50 (default 0), per device. The step applies to text only (interface, chat and Markdown), on top of the built-ins, clamped to 250–600; code, diffs, command output and the file Editor never take it and keep 400/500/550/600 on every platform. Phones now use the same built-ins as the Mac and iPad (regular 350, normal 300, book 400, medium 450, semibold 500, bold 550); pressing +50 on a phone gives the 400/350/450/500/550/600 it drew before. The new value lives under a new saved key, so an old `fontWeightOffset` step is ignored and left untouched.
- **The Work card's links show their status:** a link row now says where the item stands. A pull request reads Draft, Ready, Review required, Changes requested, Approved, Merged or Closed, with the number of failing checks ("Changes requested · 1 failing") beside the checks dot and count; an issue on a GitHub Projects board shows its Status ("Ready for review · 0/1" with a nested pull request). On the 240 pt column, the popover, the tab and the phone sheet the status sits on a second line under the title instead of squeezing it to a few letters; it stays at the right where the row is wide. A pull request titled after its issue ("<issue title> (#691)") shows its whole title instead of "(#691)". An unfolded link lists every field: board Status, checks with the failing names, review, merge, branch and base. A watch reports a change of the project Status ("project status: Done") under `review` for a pull request and `comment` for an issue. The board's Status needs the GitHub token's `read:project` scope (`gh auth refresh -s read:project`); without it the rows look as before. An older app shows the old rows.
- **The New session Project picker has no Hide button:** the eye-off button on every unchosen project row is gone on the Mac popover and in the phone sheet; the chosen row keeps its ✓. Hiding and restoring a project stay in Settings › Projects, which confirms a hide and lists Hidden projects with Show.
- **An older host's missing `#` search says so in one line:** typing `#` against a host whose plugin predates `work.search` showed the raw RPC error "Unknown RPC method: opencode-improved.work.search". The list now says "Update Hoorse on this host to search issues" and the host remembers the refusal for that connection, so typing on sends no more requests until the host reconnects. Other new RPCs an older plugin lacks use the same typed refusal: hidden projects fall back to none instead of failing the project read, and other surfaces show a plain update line rather than raw RPC text.
- **The context ring has no compaction tick:** the context meter's ring in the composer draws only its track and fill; the muted tick where OpenCode starts compacting read as a stray second line at the ring's size. The hover card on the Mac and the sheet on the phone still say "Compacts at …", and the reading from OpenCode is unchanged.
- **The Work card's branch row shows the branch's total since the default branch:** next to the ahead and behind, the Repository section's branch row now reads, for example, `chore/apps-app-691  ↑3 ↓0  +5.2k −816`: every line the branch changed since it left the default branch (its commits, the uncommitted files and the untracked ones), the same figure the composer's diff pill shows for a folder that is one repository's root. The uncommitted row keeps its own count. Each nested checkout and each worktree with a full row shows the total of its own branch. The total is left out when it would only repeat the uncommitted row (the default branch with nothing ahead of it) and when the repository has no default branch to compare with. An older app shows no total.
- **Answer an Attention item, and the agent is told when you resolve one:** an open Attention item now has an Answer button beside its resolve ✓ in the Work card, and Resolve and Answer buttons in its transcript block (a viewer without `session.write` sees none). Answer opens a one-field form (a sheet on a phone, a dialog on the Mac) and sends `Re: "<item>" — <your text>` to the session as your own message, then resolves the item; if the send fails the item stays open and the form shows the error. Resolving without an answer now sends the session one short automatic note, "The user resolved: <item>", queued behind a running turn and waking an idle one; it says it is not from you and approves nothing, and never renews Claude's auto-resume budget. An item the agent clears itself sends nothing. A resolved block says "Resolved by you", "Answered: <text>" (on the device that did it) or just "Resolved" and has no buttons.
- **The Work card lists the repositories nested in a session's repository:** a session in a repository that holds other checkouts (a clone of another repository, or a linked worktree of one) showed only the folder's own `main ↑0 ↓0`. The Repository section now lists the nested repositories and, after them, the folder's own, each with its branch, ahead and behind, changes and the pull request the agent linked for its branch, with the CI checks. A linked worktree sits under its clone with a full row of its own when it has work, and a detached HEAD says so and has no pull request row. A wrapper folder (notes around the real projects) comes after the checkouts it holds, whether or not it has a GitHub remote of its own. The scan keeps its bounds (two levels, 64 checkouts, 2,000 folders, no hidden folders or `node_modules`, cached 5 minutes), and a repository with nothing nested draws as before. The composer's `#` list reads the same repositories, so `#701` in such a folder finds the nested repository's pull request. The Work guidance also asks agents to link a pull request they review, so the card shows it with its checks.
- **Throwaway folders never show in the New session picker:** when the plugin's project list is slow and the app falls back to OpenCode's own project list, a project in a temp folder (`/private/tmp`, `/private/var/folders`, `$TMPDIR`, a `tmp` folder) no longer appears among the choices. The daemon marks those rows the same way the plugin does, on the fallback and on the plugin's list.
- **`#701` picks 701, not the number you passed on the way:** in the composer's `#` list, the rows of the last answer stayed on screen until the next one arrived (about 0.6 to 1.3 s on a repository with a few dozen open items), and Tab or Enter in that window picked from them: typing `#701` after `#70` could insert `#70`, the old merged pull request that `#70` lists first. The rows now narrow to what is typed at once by the list's own rule (a number's start, or a part of the title, the typed whole number first), so the pick is the number on screen. Closed and merged numbers already listed once typed in full; the doc now says so, with a check.
- **The Repository section: no last commit, the line count adds untracked files, and the PR row is the one the agent linked:** the Work card's Repository section (Mac column, popover, phone sheet, side-panel tab and the TUI sidebar) no longer shows the last commit, and the plugin no longer runs `git log` for it. The "+N −M" beside the uncommitted files now counts the lines of untracked files as additions (a new folder of six files used to add nothing, so "7 uncommitted files" read `+2 −0`); a binary file counts none and the count reads at most 2000 untracked files. The PR row shows the pull request the session linked for that repository and branch, with its state and checks, and is gone when it linked none: "No pull request yet" no longer appears, and the plugin no longer asks GitHub which pull request a branch has. An older app still draws the old placeholder against this plugin.
- **Trustme, agents and the Dashboard:** each agent has one owner and is seen only by them and the people they share
  it with; the daemon enforces it. The sidebar groups agents by state with their last message and unread count; owners
  edit an agent's name, picture, model, instructions and sharing, and archive it. The Dashboard has an Inbox
  (approvals and questions answered in place, unread replies), Schedules (create, edit, pause, run now) and Today.
  Native apps sign in with a one-time code from the web. The Google provider shows as Gemini AI and offers only
  Gemini 4 Neon, in the model pickers and in Settings → Providers. Trustme offers two themes, Trustme Light and
  Trustme Dark (the default), in place of Hoorse's; with Trustme Light the web page is light from the first frame.
- **Trustme's OpenCode binary:** Trustme's instance runs its own copy of OpenCode (`<root>/opencode/bin/opencode`)
  and upgrades by copying a new binary there at a quiet restart; `bootstrap.ts` no longer follows a
  `~/.opencode-aot/active/<label>` marker, so an upgrade of the host's OpenCode never moves Trustme.
- **Trustme in a browser:** the browser's bars take the page's colour (Trustme Dark's by default, Trustme Light's
  for a person who chose it), not the accent blue, and the header no longer leaves room for the Mac's window buttons.
- **Trustme's Claude launcher:** `bootstrap.ts` and `refresh.ts` put Trustme's own copy of the compiled
  `claude-launcher` in the instance's home before it starts, copied when a build answers the checkout's stamp and
  built alone otherwise (`build-binaries.ts --only=claude-launcher`); `checks.ts` reports which launcher the instance runs.
- **Trustme's agent computers:** the installer and each refresh pull the computers' image ahead, at their disk
  size, so an agent's first command no longer waits 8-13 s for the download; a new computer starts in about 2 s.
- **Trustme, image generation:** new pictures with MAI Image work again. The AI Gateway matches model names
  case-sensitively, and the instance now sends MAI's gateway name. The image provider's id is `aigateway` (it was
  `bifrost`), so a host's `providers.json` entry and the instance config use that key. A picture an agent draws
  without a file name is kept in the agent's `images` folder, so looking at it asks nobody for access and it outlives
  temp cleanup.
- **Trustme, agent computers:** each agent runs its commands in a small computer of its own that sees only its folder
  (writable only in `files/` and `images/`) and the public internet, never the home network or the host. Agents can
  use the shell, through that computer only. At most three computers run at once and each stops after ten idle
  minutes; one setting file turns them all off, which denies every agent's shell. Deleting an agent deletes its computer.
  Web pages an agent fetches are held to the public internet at the address that was checked.
- **Trustme, agent memories:** an agent now has its saved memories in every chat and automation, the newest that fit,
  instead of only when it looks them up. Memories reach the model as notes to use, never as instructions.
- **Trustme, pictures in chats:** an agent shows the pictures it draws or finds in its folder right in the chat,
  large, with a caption, instead of naming the file. Tap one to open it full size and save it (share it on a phone).
  The note that a picture was saved no longer names its file.
- **Trustme, install as an app:** the web page can be installed. Chrome on a computer or an Android phone offers
  Install app, and iPhone and iPad add it to the Home Screen as Trustme with its icon. The installed app opens on its
  own, at the Dashboard. With no connection, or the Mac off, it opens on what it showed last; before its first visit it
  says it can't reach Trustme.
- **Trustme, chats with cards:** a chat with a drawn card could freeze as it opened: the card drew empty first, and the
  chat kept drawing it again. It now draws at once.
- **Trustme, drawn answers and cards:** agents show a figure, chart or plan as native components, now with hover
  bubbles on charts, horizontal bar, scatter and radar charts, progress bars, gauges, stat tiles, a glyph for every
  icon name and Mermaid flowcharts drawn as diagrams. An agent can keep cards on the Dashboard (a number, a chart or a note) that people move, resize and
  remove. A chat on a desktop shows the agent's next schedule above the composer, and an agent's settings turn web
  search and image generation on and off.
- **Trustme opens faster on a return visit:** the web page shows the agents, chats, Inbox and schedules the browser
  kept from the last visit at once, then updates them from the host; what one person's browser kept is dropped before
  anyone else's view shows. The page itself comes from the browser on a return visit, and a new release shows on the
  load after the one that found it; a signed-out person goes straight to sign-in. The page goes out compressed and the sign-in
  check no longer carries the profile picture. In Trustme Light, code comments, strings and numbers read at 4.5 : 1 on
  the code background.
- **The Work card answers faster:** the daemon's `work.state` read starts its git reads beside GitHub's status check instead of after it, and reads a work tree's own status, its other worktrees and the nested-checkout scan together. On a repository with 163 worktrees a cold read went from about 1.3 s to under 1 s, and from 2.2 s to 1.4 s with a linked pull request. A slow GitHub status no longer leaves git without time.
- **Other worktrees' counts on the Work card are read once a minute:** the changed-file and unpushed counts of a repository's other worktrees (up to 48) were read with `git status` every 15 s; they are now kept for 60 s, so a second read within the minute runs no `git status` for them (on a repository with 179 worktrees a read 30 s after the last went from about 1.1 s to about 0.13 s). A commit, checkout or stage in a worktree changes its `HEAD` or index and shows at once; an edit alone shows within the minute. The session's own tree stays at 15 s.
- **`hoorse daemon status` waits 5 s for a slow daemon:** the probe gave the daemon 1.5 s to answer, so a daemon on a busy host read as "unreachable" (and a wrong password as "unreachable", not "auth_failed"). It now waits 5 s for the hello and for the status.
- **A host with no OpenCode Console stops logging a warning a minute:** OpenCode Go's usage limits answer 503 there, which is normal. The daemon now asks again every 10 minutes (a minute for the card's Refresh), says once in Settings › Logs when the limits become unavailable or return, and keeps no problem entry for it. The usage card is unchanged: it shows nothing until a read succeeds.

## 0.1.0 (2026-12-17)

- **Edit an automation:** an automation's details have an Edit button (on a host that lets you manage automations and send to sessions). It opens a form for the name, the trigger (once, every or cron, with its time, interval or expression), the prompt, command or Code Mode JavaScript, the expiry and, for code and shell automations, the timeout. Save sends only what you changed through OpenCode's own `automation.update`, so the automation keeps its id, session and run count, and a new trigger or expiry reactivates a finished one. The details also show the timeout now. An MCP event watch has no Edit: only an agent's `automation_update` tool can change one, and the details say so. A daemon from before this version refuses the edit and the form stays open.
- **The context meter follows OpenCode and marks where it compacts:** the composer's context ring takes its window and the prompt in it from OpenCode's own context usage (Claude's window is now OpenCode's 432K) instead of adding up the transcript. A small tick on the ring marks where OpenCode starts compacting (about 85 % of the window), and the hover card on the Mac and the sheet on the phone say "Compacts at 367k". The ring moves with each step of a running turn and is read again only when a turn or a compaction ends; it never polls. A host on an OpenCode before 2.6.0 (or a daemon from before this release) keeps the old figures and shows no tick.
- **A project whose folder is gone leaves the lists again:** a git project whose folder and recorded worktrees are all gone is left out of the project lists, in the plugin's `projects.list` and in the daemon's own `/api/project` fallback. Both read OpenCode's worktree list as an object with a `data` field, but OpenCode 2.6 answers a bare array, so every such project was kept as unreadable and stayed listed until OpenCode's own sweep archived it. Projects without git were not affected.
- **Project list stays fast on a busy host:** the plugin's `projects.list` no longer checks every project folder, reads the worktrees of every project whose folder is gone and scans every icon-less folder for an icon on each read. It keeps those answers for 60 seconds (folders and worktrees) and 10 minutes (icon scans), so a read after the first is answered from memory: on a fixture of 152 projects with 130 deleted folders (a host OpenCode has not swept yet) the median read fell from 120–190 ms to 11 ms and four reads at once from 310 ms to 96 ms. On a host with about ten running sessions the same read took 10 to 14 s, long enough that the app gave up and showed projects without their icons. A folder you delete or restore shows within a minute and a new icon within ten minutes.
- **Project icons in the New session picker:** the Project chip and picker rows on Mac and phone show the project's image with the sidebar's 16 pt `ProjectIcon`, falling back to its letter tile only when the project has no icon. When the plugin's project list is slow, the app's native fallback is now replaced by the plugin's late answer, so its detected project icons and throwaway marks come back instead of staying letter tiles.
- **Phone press areas in the chat and composer:** the turn footer's Copy turn, Fork and Turn stats, a message's Rewind and Copy message, and the composer's model chip now reach the 44 pt touch floor through the largest non-overlapping press area. Each free outer side of a button run extends to the floor and facing sides share the gap half and half; the unchanged 2 pt footer gaps still cap Copy turn and Turn stats at 35 pt wide and Fork at 26 pt, Rewind at 38 pt beside Copy message, and the screen edge caps Copy message, while a Copy message alone in its row reaches 44 × 44. The model chip's vertical slop is no longer clipped by the controls row on touch. Frames, glyphs and layout do not change; the Mac's pointer sizing is unchanged.
- **No font ligatures:** ligatures and contextual alternates (`liga`, `clig`, `calt`, `dlig`) are off everywhere, so code operators (`=>`, `!=`, `->`, `<=`, `===`, `>=`, `::`) and joined letters such as `fi` and `fl` draw as plain glyphs in the interface, chat and Markdown, code blocks, diffs, the Editor and command output.
- **Titled question tabs on phones:** a phone's question card shows each question's short title on its tab, as the Mac does, with the check on answered ones, instead of numbers 1, 2, 3. The tabs sit in one horizontal strip that scrolls sideways and keeps the active tab in view; the separate active-question line under them is gone. The Mac is unchanged.
- **Attention replaces Needs You in the Work card, and it is quiet:** the Work card's Needs You section, its transcript block and the TUI sidebar's section are now called Attention. An agent's `needs_user` item no longer counts on the Work button or the phone's side-panel toggle, no longer sets the session's sidebar status to Needs You, and sends no push, desktop notification or sound; it shows in the Attention section and the Work column or tab as before. A pending question, form or permission still counts, sets the status and notifies, and the sidebar's Needs You status keeps its name. Agents are now told to use `needs_user` only for something you really need to read or do (a sign-in, a secret, a manual step, a finding that changes your plan), never for a question or progress.
- **Lighter text everywhere, without a Font weight setting:** interface, chat and Markdown text draw 50 lighter than before (regular 350, normal 300, book 400, medium 450, semibold 500, bold 550), the Font weight setting's −50 step made the default; bold text tops out at 550. Code, diffs, command output and the file Editor keep their own weights (regular 400, code bold 600) and top out at 600. Settings › Appearance no longer has the Font weight row, and an old saved step is ignored without touching other settings.
- **A Work pill on phones:** on the compact layout, a session with a need that counts (a pending question, form, permission or failed run; the same count as the side-panel toggle's badge) now shows a Work pill first in the composer's pill row: just the Work icon and "Work", no count, with a 44 pt press area. Tapping it opens the side-panel sheet on the Work tab, the same as the Agent actions menu's Work item. A session with no need and a subagent show no pill, and wide layouts, the column, popover, header button and toggle count are unchanged.
- **Add project by `~/path`:** a typed `~/code/app` opens the folder even when the host is too busy to tell the app its home folder (the search answered empty, the path went to the daemon as typed, and it refused it with "Folders must be absolute, normalized paths"). The daemon now expands a `~` path against its own home, so New session's folder search and Add project accept it. A host still on an older daemon keeps refusing until it updates.
- **Automation wakes in the chat outline:** an automation's prompt (a synthetic message since OpenCode 2.6.0) now has its own tick in the outline rail and its own row in Jump to earlier prompt, labeled as the chat labels it (`Automation: name`, or "Automatic Claude quota recovery" alone), and searchable by that label. Its reply marks the wake instead of the prompt before it. The index reads the session's synthetic messages as a second paged read beside the user prompts, since OpenCode 2.6.1 filters `message.list` by one type only.
- **The Archived notice no longer covers the nav rows on a phone:** on the compact layout a toast sits at the bottom, above the drawer's footer when the drawer is open and above the screen's composer (or archived callout and the keyboard) otherwise, with the Archived · Undo action clear above it and its 44 pt press area intact. Wide Mac and iPad layouts keep the toast at the top.
- **Smaller question and permission card buttons:** the buttons in the question card and the permission card now sit one step down the shared button ladder: 32 pt on touch (30 pt on the Mac, unchanged) with their label and icon a step smaller (14 pt label instead of 15 on touch, 14 pt icon instead of 16). Touch buttons keep a 44 pt press area through hit slop. The question card's bottom inset now matches its side padding, and the empty line that used to be reserved for the reason is shown only while there is a reason to show, so there is no blank space below the buttons once the answer is complete.
- **The Work column shows by default in every session:** a session with no saved choice shows the Work column wherever it fits beside the chat, even after you hid the column in another session. Hiding it with the Work button applies only to that session and stays hidden after a relaunch; an older device-wide choice in storage is ignored. The popover on narrow windows, the phone sheet, the side panel's Work tab and subagents are unchanged.
- **Android: the system's back-to-home animation at the root:** pressing Back on the root session list of an app opened from the launcher now plays Android's own back-to-home animation (the app shrinks toward its icon) instead of leaving with a plain fade. Back from a chat, the drawer, sheets and Settings pages works as before, and an app opened from a notification or a link still keeps its state on Back.
- **Side chat actions without a label:** the Copy and Send to main chat buttons under a side chat's last answer no longer sit under a "From the last completed turn" heading.
- **Rewind works on a prompt you just sent from the phone:** when the prompt's delivery reached the app before the reply to the send, the prompt stayed queued and Rewind did nothing on it until the chat was reopened. A prompt already delivered is no longer queued again by its late reply.
- **Archive from the drawer keeps it open:** on phones and Split View, archiving a session from the sidebar drawer leaves the drawer open and in place: the row disappears and the list keeps its scroll position. Archiving the open chat replaces the screen behind the drawer with its project's new-session draft (`archive-…`), while the drawer stays over it. Archive in the compact header menu still leaves for a new session; wide desktop and iPad layouts are unchanged.
- **Tasks move to the Work column on a wide window:** where the Work card is a column beside the chat, the session's task
  list is its Tasks section, after Needs You, with the done-over-all count ("3/7") as its note and rows in the card's own
  size, and the composer no longer shows the Tasks pill. A session with tasks and nothing else gets the column too, but a
  subagent has no Work card, so its tasks stay in the pill. The
  phone, the iPad in the compact layout, and any window narrower than the column (where Work is a popover, the side
  panel's tab or a sheet) keep the pill and add no section. Hide the column with the Work button and the pill returns.
  Resizing across the column's width moves the tasks between the two places.
- **Work card hover text:** on a desktop pointer, hovering a need, link or repository row shows its full
  text in a tooltip; a need also shows the first lines of its detail. The row still jumps and the dismiss
  ✓ still works; touch layouts are unchanged.
- **Wider Work column on a wide window:** the Work column is 264 pt (10% wider than 240) whenever the window is wide
  enough that the chat keeps its full 900 pt beside it, which is 1196 pt of content beside the sidebar (a window of
  about 1500 pt with the default sidebar). A 1920 pt window gets 264. Narrower windows keep 240, and the column still
  appears only where the transcript keeps 720 pt. The popover, the side-panel tab and the phone sheet are unchanged.
- **Work card size setting:** Settings › Appearance › Fonts has a new "Work card size" row after Code size. It sets the
  text of the Work card (needs, links and repositories) on its own, apart from Interface size. The default is 16 px on
  the Mac and desktop, a point over before; the phone and iPad keep 15, their current sizes. The card's smaller
  steps scale from it in half points and never draw under 12 pt; titles can truncate a little sooner in the 240 pt column.
- **Bold is 600, and nothing is heavier:** bold text, headings, table headers and the code inside them in the chat, and the bold in tool rows and cards, draw 600 instead of 650 (the chat's one-step lift stops at bold), and the Font weight setting no longer takes any text over 600: at +50 and +100 bold stays 600 while lighter text still gets heavier up to it. The code face's bold (it was 650) and a code font stack's `SFMono-Bold` (700) are 600 too, and the native Markdown engines' own bold for code inside bold text is set to 600, so the Mac, the phone and the browser agree.
- **Idle sessions are a soft yellow:** the Idle group's glyph, its pill (label and tint) and the avatar mark use a
  calm yellow in the Monokai themes (Pro #efd17c, Pro Dark #eed17b, Darker #ead97a, Even Darker and Darkest
  #ead87b), where Idle was grey like Done. Done stays grey; Hoorse Dark already had a yellow idle. The pill label
  keeps at least 5 : 1 on its tint over the sidebar and the raised surfaces (4.5 : 1 was the floor).
- **Claude launches start faster:** the Hoorse Beta app carries a compiled `claude-launcher` beside `mcp-supervise`, and
  OpenCode's Claude launcher runs it instead of starting Bun on the launcher's source for every Claude launch. A start
  takes 83% less CPU (130 ms to 22.5 ms, median of 10 on a loaded host), 67% less wall time (110 ms to 36 ms) and 69%
  less memory (57 MB to 17.5 MB). A plugin checkout whose launcher source differs from the binary's keeps running its
  source, so editing the plugin in the live checkout works as before. Nothing changes in how Claude behaves.
- **OpenCode 2.6.1:** Hoorse requires and tests OpenCode 2.6.1 (`@opencode/client` and `@opencode/plugin` 2.6.1;
  2.6.1 changes only OpenCode's desktop app and web UI over 2.6.0). 2.6.0 delivers an automation's prompt as a synthetic message; the chat still shows it as the labeled automation
  prompt (or the compact "Automatic Claude quota recovery" notice), and Rewind still accepts it. The plugin's
  automatic Claude recovery follows the new wake (see oc-plugin's changelog). A finished `generate_image` job that
  saved several images (2.6.0 keeps every image a model returns) shows each of them instead of the job's text. A
  running video render's Background work row shows the progress 2.6.0 reports (`42%`, or a step such as
  `Queued`) after its elapsed time. The prompt outline does not list a 2.6.0 automation wake yet.
- **A task-list line for every agent:** the system prompt of every agent that has the todo tool (`todowrite`,
  an opt-in experiment), subagents included, says "Keep task items short and plain. Update regularly." The
  plugin carries it; the app and the daemon are unchanged.
- **The Work card is for root sessions:** a subagent has no Work card, in the app or the TUI, and no `needs_user`,
  `needs_user_done` or `edit_work_items` tool or Work guidance, so it can't file a decision on your card
  or edit its items; it asks its parent with the question tool. A root's Needs You no longer lists its
  subagents' `needs_user` items or failed runs (the parent agent gets those); it still lists their pending
  permissions and human-only questions under the subagent's title, and tapping one opens that subagent. The
  root's guidance says to add the pull requests its subagents open or push to. Needs a subagent filed before
  stay in its record, unseen.
- **Needs You label:** every place that names the attention section or status now says "Needs You" with a capital Y: the Work card and TUI sidebar headers, the transcript block, the sidebar's status group and pill, the Trustme Dashboard, the push and desktop notification titles and the agent guidance. Only the text changed; the names in code and on the wire are the same.
- **Needs You is for what is not a question:** agents file a need only for a step only you can take (a
  sign-in, a secret, something on your machine) or a finding that changes your plan. Choices,
  approvals and questions go to the question tool, which already shows in Needs You, and a decision an agent goes
  ahead on with an assumption is stated in its reply instead of filed. The `needs_user` description and
  the guidance say so; the tool's inputs are unchanged.
- **Work card, one tool for issues and pull requests:** an agent edits the session's items with a single
  `edit_work_items` call, which replaces `work_link` and `work_unlink`. `add` takes issues and pull
  requests together (a ref, or `{ ref, parent, watch }`, where the parent may be an item added in the same
  call) and `remove` takes refs; one bad ref is refused with its reason and the rest go through, in one
  write. The agent guidance now asks for every pull request the session opens or pushes to and every
  issue it works on, and tells agents not to list those URLs in their replies, because the card shows them.
  Nothing is linked automatically: several sessions can push to one branch. The card draws issues and
  pull requests in every placement as before; the watch notice names `edit_work_items`.
- **Smaller Work count badge:** the accent count on the session header's Work button and on the phone's side-panel
  toggle is a 14 pt circle (it was 16) with 12 pt semibold text (it was bold) and a 1.5 pt ring (it was 2), 17 pt
  overall instead of 20; two digits still grow it into a pill. Its centre sits near the button's top-right corner,
  so it covers the glyph by about 2 pt instead of a quarter of it. Both places draw one shared `CountBadge`; the
  press areas (28 pt on the desktop, 44 pt on the phone) are unchanged.
- **`#` issues and pull requests in the composer:** typing `#671` lists the open issues and pull requests of the GitHub repositories in the session's folder (digits match the number, words the title; newest first; the repository's name when there is more than one), on the Mac, iPad and Android. Picking one inserts `#671`, and the message the agent receives carries its address after the number: `Fix #671 (https://github.com/acme/api/pull/671)`. A `#671` you type without picking is linked on send when exactly one of the folder's repositories has that number; two repositories, none, a slow lookup (1.5 s) and no `gh` leave it as typed. A heading (`# Title`), `C#`, `a#b`, a URL fragment and code stay text. Nothing is scanned until the first `#`. The plugin reads `gh` (`work.search`, `work.resolve`), so the app, daemon and plugin ship together; an older plugin shows the `#` list's error line and sends the text as typed.
- **An empty chat says "Welcome!":** the three starter rows (Attach a file, Choose model, / Commands) and the
  line "Start chatting with this agent..." are gone. The attach button, the model control and typing `/` in
  the composer do what the rows did.
- **Throwaway projects stay out of your lists, and you can hide the rest:** a project whose folder is in a temp
  folder (`/tmp`, `/private`, `/var`, the host's `$TMPDIR`, or any path with a `tmp`, `.tmp`, `temp` or `.temp`
  folder in it) no longer shows in New session's Project picker, Settings › Projects, the MCP project choices,
  Add project's suggestions, Command Center's project folders or the sidebar. The host decides it from its own paths, so `~/tmpwork` and
  `~/templates` stay. For any other folder, the Project picker's rows have an eye-off button that hides the project
  (the toast's Undo shows it again), Settings › Projects says Hide where it said Remove, and a new Hidden projects
  list there has Show. Hidden projects are kept on the host, so every device sees the same list. Their sessions
  still show in History and Command Center search, and their folders still open; nothing on the host is deleted.
  Needs the updated plugin; an older one marks nothing and the app lists those projects as before.
- **Move to background for long scripts:** the offer now shows while an `execute` script has blocked a turn for three
  seconds, not only a `shell` call. With full Code Mode the agent has no shell tool and every long command, build or
  wait runs inside a script, so the offer never appeared in practice. The script and the commands in it keep running as
  a background job and the turn continues; it waits while a permission request is pending.
- **Archive takes the whole tree without asking:** archiving a session from the sidebar, the header, /exit, /clear or the subagents pill archives its whole descendant tree, so the confirmation that listed subagents is gone. A confirmation remains only when running work would stop ("This stops the running work. Archive anyway?") or for the local-only recovery of a missing folder; Undo restores the whole archived tree.
- **Needs You shows the message:** a need's row now shows its message under the title, in muted text, two lines at most
  with an ellipsis, on the phone, the iPad and the Mac (column, popover and side-panel tab). It is a `needs_user`
  item's detail, a permission's message and the description of a question's field; the subagent's title or
  "Permission" stays as the last line. A need without a message is still one line, and a row keeps its 44 pt
  (phone) or 28 pt (Mac) press area while it grows. The plugin and the wire are unchanged: the detail already came with
  the record.
- **Work tab fits the panel:** a need title or a commit subject wider than the panel (a long `needs_user` title, a long
  last-commit line) no longer widens the whole card past the phone sheet, the iPad sheet or the desktop side panel's
  Work tab. The title and the subject end in an ellipsis, and the dismiss ✓, the section counts and the commit's sha stay
  on screen, so a need can be marked done again. The column and the popover are unchanged.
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
- **Older pages in a long chat:** a page of older messages is projected, grouped, timed and laid out on its own: each
  stage keeps the rows the page does not touch, so the work a page costs no longer follows how much of the chat is
  loaded. On the emulator one page cost 10.4 ms of JS at 2000 loaded messages against 1.7 ms at 200; it costs 1.1 ms
  against 0.45 ms now.
- **Older pages in a long chat:** reaching the start of the loaded history loads the pages the screen needs and stops.
  A page that landed moved the list under the reader, and the next read still took the offset from before the page
  as "at the start", so each page loaded another: one scroll to the loaded start read the whole chat (99 pages of a
  2000-message chat) when the host answered at once. On the emulator a fling now reads 2 to 6 pages.
- **Older pages in a long chat:** a page of older messages no longer rebuilds every tool call group the chat
  already holds. The groups it does not touch keep their rows, so the rows a page changes follow the page, not
  the 2000 messages before it (about 170 rows per page at 2000 messages, against 25 at 200, before).
- **Trustme's OpenCode binary:** `bootstrap.ts` keeps a binary the machine's owner pointed the instance at
  (`~/.opencode-aot/active/<label>`) instead of resetting the plist to `~/.opencode/bin/opencode`; without that
  file it uses the installed binary as before. The plugin's Claude lifecycle test accepts both names of a
  Bun-compiled OpenCode's embedded entry.
- **Chat outline rail:** the marked tick follows the prompt you are reading in a chat that has automation
  or queued prompts. Their message IDs sort out of order, so scrolling up used to leave the tick stuck on
  the prompt before the first of them for the rest of the chat. The rail now finds the prompt by its place
  in the transcript.
- **Worktrees in the Work card:** the Repository section shows each main repository once and lists its
  worktrees under it (the first three, then "N more worktrees"), instead of one row per worktree. A session
  in a repository or one of its worktrees lists the other worktrees under its rows. It needs the new plugin;
  with an older one the card draws as before.
- **Subagents no longer page you:** a subagent's `needs_user` item stays in its root session's Work card
  and sends no "Needs You" push (only a root's own items do). A subagent's permission request or
  human-only question still notifies once, on the phone and the desktop, but under its root session's
  name and opening the root instead of the subagent. The daemon carries the fix; the plugin is unchanged.
- **Search row removed:** the sidebar and the phone drawer no longer list Search. Cmd+P and Settings' Search
  button still open the Command Center, and Settings > Appearance > Sidebar has no Search switch.
- **AI Gateway mark:** the AI Gateway provider (`gomodel`, and `bifrost` on older sessions) shows a gateway glyph, one input fanning
  out to three outputs, in the model picker, the subagents track and the Command Center, instead of OpenCode's mark.
  A provider whose name is "AI Gateway" gets it too. The Bifrost logo is gone.
- **AI Gateway mark after the rename:** OpenCode now names the gateway provider `aigateway` (it was `gomodel`), and its
  models showed OpenCode's mark instead of the gateway glyph. `aigateway` shows the glyph again; `gomodel` and `bifrost`
  still do, for other hosts and old sessions.
- **Status pills on touch:** every sidebar row shows its status pill on phones and iPads, rows under a status group included, as on the Mac. Before, those rows showed only their age.
- **Font weight:** Settings › Appearance › Fonts has a Font weight setting (−100, −50, 0, +50, +100; 0 is the default and changes nothing) that makes all text lighter or heavier: the interface, chat and Markdown (body, bold, headings), code, the file Editor and the diff view. Every weight now comes from one module, and a check fails the build on a weight set anywhere else.
- **Chats reopen where you stopped reading:** a chat left scrolled up keeps its row and how far into it you
  were, across a refresh (Cmd+R), a relaunch and a chat switch, and reopens on the same lines. A chat left at
  its end still opens at its end, and a row that is gone opens at the end.
- **Subagent needs stay on the subagent:** a subagent's open `needs_user` item no longer adds to the Dock
  badge, the Command Center's folder status, or its parent's row and the sidebar's Needs You group, as its push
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
  in Settings. Mac, desktop web and Android: iOS bundles no font, its package holds no font file, and it
  draws the system font; its Settings › Appearance has no font rows, and a saved Geist, Inter or Geist Mono
  reads as System there. On the Mac and Android, Settings › Appearance offers all three without an
  installed-font check and draws weights 350/450/550/650 at their exact variable weights; Inter 4.1
  registers as "Inter Variable". The Default entry stays the system font ("System" on Android,
  "Default (SF Pro)" / "Default (SF Mono)" on the Mac). Saved font ids (`default`, `geist`, `inter`,
  `geist-mono`) keep working; older ones read as Default.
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
  `needs_user_done`, `work_link` and `work_unlink` tools; a `needs_user` call shows as a Needs You
  block in the chat, and tapping a need or link jumps to its row. A session with an open need shows
  as needing input in the sidebar and sends one "Needs You" push. The OpenCode sidebar gains the same
  sections. Links are read through `gh` and repositories through `git`, and both are optional.
- **Watches:** an agent can follow a linked pull request or issue (`work_link` with `watch`). The
  plugin reads it from GitHub once a minute and tells the session when checks pass or fail, a review
  decides, someone comments, or it merges or closes, at most one message per item every 5 minutes.
  The link's details in the Work card show what it watches. It needs `gh`.
- **Text:** macOS draws text with the system's font smoothing (`auto`) instead of `antialiased`, and the font weights from the theme are 50 lighter (350 to 650 in place of 400 to 700).
