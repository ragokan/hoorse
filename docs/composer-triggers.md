# Composer triggers

Three characters open three lists in the composer, on the Mac, iPad and Android.

| Trigger | Lists                                                                                                 | On selection                                                       | Opens                            |
| ------- | ----------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------ | -------------------------------- |
| `@`     | Files and folders of the session's directory                                                          | The path                                                           | Unless a word character precedes |
| `$`     | Skills (`skill.list`)                                                                                 | `$<skill-id>`                                                      | At a word start, outside code    |
| `/`     | OpenCode's registered commands and Hoorse's own: `btw`, `side`, `account`, `exit`, `clear`, `compact` | Inserts `/name` for a registered command; invokes a client command | Only at the start of the message |

A skill does not run, it attaches to the prompt, so it has its own trigger and `/` lists only what
runs.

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

## Regression checks

See `packages/app/src/features/composer/dev/completions.test.tsx` for `@` and `$` completions.
When testing `/compact` with a fake model, check both idle and mid-turn behavior.
