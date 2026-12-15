# Markdown rendering

The [NSH timeline renderer](../packages/app/src/features/timeline/markdown/markdown.tsx) uses TextView.

## Block spacing

Use the shared block gap: 12 below `md`, 16 from `md` up. Do not add margins per block type. See [stream performance](agent-stream-performance.md) for transcript and list behavior.

## Native selection

Preserve selection across adjacent prose. Check it on a native device across block boundaries, during [streaming](agent-stream-performance.md#markdown-cost), and after preview layout changes or rotation. A renderer-only test does not prove the session route mounts it correctly.

## Code viewer

[Files](../packages/app/src/features/files/logic/format.ts) opens Markdown over 1 MiB on Source because Preview renders the whole document unpaged. Readers can still switch to Preview. Keep front-matter parsing bounded: leave malformed or oversized YAML in the document. Preserve line jumps when paging Source, and keep downloads available when a file is too large to display.

[Source highlighting](../packages/app/src/features/files/logic/code-fence.ts) maps file extensions to the app’s `codeHighlightLanguages`. Use a fence longer than any backtick run in the file. TextView provides **Copy code** for code blocks. Keep touch controls from intercepting selection, and apply the same hidden-character policy to displayed and copied code without rewriting prose.

## Links and images

[Preview links](../packages/app/src/features/files/logic/markdown-links.ts) open web addresses externally and resolve file paths beside the Markdown document. They accept `#L12` and `#L12-L20` line targets. Use the host and file-opening action supplied by the owning panel, not global navigation.

- Treat Markdown as untrusted. Strip unsafe schemes before rendering and reject presses for destinations the renderer did not accept. Keep authored URL escapes distinct from literal percent signs in inline-code paths, and do not decode the host for external-link trust checks.
- Rendering must not search or probe hosts. Resolve bare names only on press, settled hover, or an explicit context-menu request. A hover miss must not prevent a later press from retrying. Never probe for unknown `ses_…` IDs.
- Remote HTTP(S) images require an explicit **Load** for that occurrence. Mounting or measuring must not fetch them. Read local images through the owning host client’s file service, not a daemon HTTP URL; resolve preview-relative paths beside the document.
- Keep reply image state tied to the message occurrence across streaming block replacement. Do not cache a missing connection as a read failure. An open lightbox should hold its displayed snapshot until closed.

## Engine patch

Follow the [dependency patch procedure](development.md#dependency-patches) for current engine changes. The old md4c/WASM rebuild does not apply to NSH TextView.

## Verification

Follow [QA](qa.md). Exercise streaming and selection, file links with line targets, highlighting and copy, tables, and both local images and remote Load placeholders in the timeline and Files preview as applicable.
