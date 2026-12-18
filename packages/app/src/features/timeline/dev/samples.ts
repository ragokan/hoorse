// Markdown samples for the dev entry and the screenshot test: every part the timeline styles.
export const MARKDOWN_SAMPLE = `# Heading one
## Heading two
### Heading three
#### Heading four
##### Heading five
###### Heading six

A paragraph with **strong**, *emphasis*, ~~struck~~ text, \`inline code\`, and a [link](https://example.com).
This second line follows a soft break, which renders as a hard break.

- First item
- Second item with \`code\`
  - Nested item
- Third item

1. One
2. Two
3. Three

- [ ] An open task
- [x] A done task

> A quote of an earlier message.
> It has two lines.

> [!NOTE]
> Useful information.

> [!WARNING]
> Something to watch out for.

\`\`\`ts
// A typed function
export function total(prices: number[]): number {
  return prices.reduce((sum, price) => sum + price, 0); // sum
}
const label = "done";
\`\`\`

| Column | Value | Notes |
| --- | --- | --- |
| alpha | 1 | first |
| beta | 2 | second |
| gamma | 3 | third |

---

Last paragraph.`;

export const KNOWN_SESSION_MENTION = "ses_0123456789abcdefghijklmnop";

/** A reply naming files of harbor-api (package.json) and others in its inline code. */
export const FILE_LINKS_SAMPLE = `Download its \`google-services.json\`, then open \`backoff.ts\` at \`src/dispatch/backoff.ts:2\`.

Also \`/Users/demo/code/harbor-api/package.json\`, the docs at \`https://example.com/docs\`, and [the helper](src/dispatch/backoff.ts#L3).

Run \`npm test\` and \`bun run lint\`.

Prose: src/dispatch/backoff.ts:2 and http://localhost:3000/x.

Related session: ${KNOWN_SESSION_MENTION}.`;

/** A reply's images: one read from the session folder, a missing one, a remote one, and an inline one. */
export const REPLY_IMAGES_SAMPLE = `Here is the chart:

![Retries chart](test/fixtures/logo.png)

And a missing one:

![Missing chart](test/fixtures/missing.png)

A remote one:

![Remote chart](https://example.com/chart.png)

Inline ![small logo](test/fixtures/logo.png) text.`;

/** Consecutive standalone images: one row of thumbnails, not stacked full-width banners. */
export const REPLY_IMAGE_ROW_SAMPLE = `![First chart](test/fixtures/logo.png)

![Second chart](test/fixtures/logo.png)`;

/** Inline code in plain text and in each place that keeps a bolder weight (code-weight.ts). */
export const BOLD_CODE_SAMPLE = `## Heading with \`head code\`

Plain \`plain code\`, **bold with \`strong code\`**, *emphasis with \`em code\`* and **[\`linked strong code\`](https://example.com)**.

> **Quoted bold with \`quote code\`**

| Header \`th code\` | Value |
| --- | --- |
| Cell \`td code\` | 1 |

Keys: <kbd>Ctrl</kbd>+<kbd>C</kbd>, and **bold <kbd>Shift</kbd>**.
`;

/** HTML in a reply, which is turned into Markdown or dropped (MD4CParser.cpp). */
export const HTML_SAMPLE = `Inline <u>under</u> <mark>marked</mark> <sup>sup</sup> <sub>sub</sub> <small>small</small> <ins>inserted</ins> <span style="color: red">spanned</span> <font color="blue">fonted</font> <s>struck</s> <del>deleted</del> plain.

Converted <b>html bold</b>, <i>html italic</i>, <code>html code</code> and <a href="https://example.com">html link</a>.<!-- hidden comment -->

Processing <?pi?>instructions go, and an <custom-tag>unknown</custom-tag> tag keeps its text.

<![CDATA[ raw <data> here ]]>

<h2>Html heading</h2>

<details>
<summary>Summary title</summary>

Details body
</details>

<table><tr><td>cell a</td><td>cell b</td></tr></table>

<?xml version="1.0"?>
`;
