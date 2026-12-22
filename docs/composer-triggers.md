# Composer triggers

Four characters open four lists in the composer, on the Mac, iPad and Android.

| Trigger | Lists                                                                                                                    | On selection                                                       | Opens                                        |
| ------- | ------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------ | -------------------------------------------- |
| `@`     | Files and folders of the session's directory                                                                             | The path                                                           | Unless a word character precedes             |
| `$`     | Skills (`skill.list`)                                                                                                    | `$<skill-id>`                                                      | At a word start, outside code                |
| `#`     | Open issues and pull requests of the GitHub repositories in the session's folder or the picked project's (`work.search`) | `#<number>`, and its address joins the message on send             | At a word start, outside code, not a heading |
| `/`     | OpenCode's registered commands and Hoorse's own: `btw`, `side`, `account`, `exit`, `clear`, `compact`                    | Inserts `/name` for a registered command; invokes a client command | Only at the start of the message             |

A skill does not run, it attaches to the prompt, so it has its own trigger and `/` lists only what
runs. A `#` mention is neither: it stays in the text and the agent gets its address beside it.

## `$` skills

- A `$word` is text until you send. On send, each `$id` that names a skill becomes an entry in the
  prompt's `skills`; the text goes out unchanged. A word that names no skill (`$5`, `$HOME`,
  `echo $PATH`) stays plain text with no attachment, and the list shows nothing for it.
- Word start means the start of the text, whitespace, or an opening bracket. `.,;:!?` after an id
  are prose: `use $review.` attaches `review`.
- Code never triggers and never attaches: fenced blocks (an unclosed fence runs to the end of the
  text), inline code, and the rest of a line after an unmatched backtick.
- A send reads the skill and command catalog only when the text has a `$word` candidate, and reads
  it again when one is unknown, so a skill installed since the last read still attaches. A message
  with a stray `$5` therefore pays one catalog read.
- At the start of a message, `/skill-name` is treated as a command, not a skill. If no command has
  that name, OpenCode rejects it as unknown.
- In an assistant reply, choosing a `/command` or `$skill` hint inserts that text into the composer.
  A skill hint must name a skill available in the folder and appear at a word start outside code
  (`skillMentionPattern`) or fill a whole inline code span. `/` hints look up commands, not skills;
  `$` hints look up skills, not commands.

## `#` issues and pull requests

`#671` lists the open issues and pull requests of the GitHub repositories in the session's folder and
gives the agent the address of the one you pick.

- **Trigger.** A `#` opens the list at a word start outside code, with the rules `$` has, when the
  caret is right after it or after a letter, digit, `_` or `-`; the first character after it is a
  letter or digit. A Markdown heading (`# Title`, up to `######`: the `#`s at a line's start, up to three
  spaces in, then a space), `C#`, `a#b`, a URL fragment and code stay text. A New session draft reads the
  folder of the picked project on the picked host, the list a session of that project shows; with no project
  picked its `#` is text. Another project or host closes an open list's old rows and reads the new folder.
- **Rows.** The list shows each item's kind glyph, number, title, a draft, merged or closed state, and
  the repository's name when the folder holds more than one repository. Digits match the start of a
  number and a typed whole number comes first (`#67` lists 671 and 672); words match the title.
  Newest first, at most 30 rows. A number that is not among the open ones (a closed issue, a merged
  pull request, one older than the 50 newest) is read on its own when you type all of it, so `#673` finds a
  closed issue; the open ones that start with it follow. While the answer for the next keystroke is
  awaited, the rows of the last answer stay, narrowed to what is typed now by the same rule, so Tab and
  Enter never pick a row the text no longer names (`#70`'s merged pull request while `#701` is typed).
- **Where it runs.** The plugin reads `gh` for `work.state`, so it answers `work.search` (the list) and
  `work.resolve` (a send's lookup), both `session.read` RPCs on the control folder. The daemon only
  tunnels them. A New session draft has no session yet, so its `work.search` carries the project's absolute
  `folder` instead of a `sessionID` (a relative one reads nothing); the send's lookup is the session's, made
  after Create, and the draft's picks move to that session so their addresses go out with the first prompt.
  The app asks 180 ms after the last keystroke and cancels the read when you type on. Nothing scans until
  the first `#`.
- **Unknown method.** A plugin that refuses `work.search` as an unknown method gets the generic
  [unsupported-method](protocol-compatibility.md#unsupported-plugin-methods) reply: the list says "Update Hoorse on
  this host to use this feature." and the app remembers the refusal for that host connection, so typing on
  makes no more calls until it reconnects. A typed `#N` on send is left as text.
- **Repositories.** A folder inside a work tree is that repository, then the checkouts nested below the
  folder (a wrapper folder around the real projects searches those). Any other folder holds only its
  checkouts. The scan is the one `work.state` runs (`REPO_SCAN`: two levels, 64 checkouts, hidden folders
  and `node_modules` skipped), keeping the checkouts with a GitHub remote, `origin` first, and each repository once. The
  folder's list is kept 5 minutes; a stale one answers at once and refreshes in the background. One
  search reads at most 24 repositories, six at a time, in 12 seconds, and says when it left some out.
- **Reads.** One `gh api graphql` call per repository returns its 50 newest open issues and 50 newest
  open pull requests, cached 30 seconds for every session of the process. A number read on its own is
  cached 60 seconds, a missing one too. A number above a repository's newest is not read there.
- **Without `gh`** (missing or signed out, as on Trustme) the list opens with one line saying so, and
  the `#` stays text on send. A folder with no GitHub repository and a number nobody has say so too.
- **On selection** the draft gets `#671` and a space, and the app remembers the address of the pick.
  If the draft already holds a `#671` picked from another repository, the second reads
  `owner/repo#671`, so each keeps its own address.
- **On send** the text goes out as typed with each resolved mention followed by its address in
  parentheses: `Fix #671 (https://github.com/acme/api/pull/671)`. The sentence stays what you wrote,
  and the parentheses end the address where a bare URL would take the punctuation after it. A typed
  `#N` that was not picked is looked up by `work.resolve`, waiting at most 1.5 seconds, and is linked
  only when exactly one repository has it and every repository was read. Two repositories with the
  number, none, a failed or slow read, and no `gh` leave it as typed. A mention in code, one already
  followed by its address, one inside a Markdown link, and one followed by a word character
  (`#12abc`) are left alone; a number has at most 7 digits and no leading zero. Only `https://github.com/`
  addresses are inserted.
- The links go in before skills are routed, so a skill's mention offsets are those of the text that is
  sent.

## `/` commands

- The list shows only at the start of the message (leading whitespace allowed, as send trims it).
  A `/` later in the text is text.
- `/compact` is a Hoorse command, not a registered one. It claims the name: a provider command named
  `compact` is hidden. It runs `session.compact`, after applying the model, level and mode the
  composer shows, as OpenCode's own `/compact` does.
- Picking `/compact` from the list submits it immediately. Typing it in full submits it on Send. `/compact` with arguments or attachments is not the command and goes down
  the native path. A draft with no session has no `/compact` row.
- Mid-turn, OpenCode accepts the compaction into the session's inbox and runs it when the turn ends,
  as it does a steered prompt; the composer says so in a toast. When compaction runs, the timeline marker shows it in
  progress and then confirms manual compaction.
- A refused compaction keeps the draft so you can retry.
- A registered command's request stays open while OpenCode prepares it (the shell lines in its template run
  first), so `session.command` has the 10-minute deadline `session.generate` has, not the daemon's 30 s. The draft
  stays in its sending state for that long, and a dropped connection cancels the command. A daemon from before this
  still cuts it at 30 s: the send fails with "OpenCode did not answer in time" and the command does not run.

## Lists and the connection

The `@`, `/` and `$` lists are kept per folder and per connection of the host (`connectionEpoch`), and a failed
read is not kept: a list that failed while the host was away, a phone that just woke, is asked again once it is
back, with nothing typed.

## Regression checks

See `packages/app/src/features/composer/dev/composer.completions.test.tsx` for the `@`, `$` and `#` completions and
`composer-logic.test.ts` for the `#` trigger, the New session draft's list and send-time links, and
`packages/app/src/features/new-session/new-session.test.tsx` for the draft's `#` end to end; the plugin's side is `src/work/search.test.ts` and
`search.e2e.test.ts`.
When testing `/compact` with a fake model, check both idle and mid-turn behavior.
