// Extra fixture files for the Files feature's tests and screenshots (added to the fixture
// transport's in-memory files): a nested tree, Markdown with front matter and a relative image (and one that
// doesn't exist), HTML
// (it opens as source), a hidden file, a long source file for line targets, a source file of 2,500
// lines for paging, Markdown over 1 MiB (it opens on Source) and Markdown whose front matter is over
// 64 KiB (it stays text), and an image (the fixture's logo).
import { FOLDERS, fixtureTransport } from "../../../core/fixtures";
import type { Core } from "../../../core";

const LONG = Array.from({ length: 240 }, (_, i) => `export const value${i + 1} = ${i + 1}; // line ${i + 1}`).join("\n") + "\n";

const PAGED = Array.from({ length: 2500 }, (_, i) => `export const row${i + 1} = ${i + 1};`).join("\n");
/** A Markdown file long enough to scroll in both views (the preview and the source). */
const LONG_MARKDOWN = Array.from({ length: 60 }, (_, i) => `## Section ${i + 1}\n\nParagraph ${i + 1} of the long notes, with enough words to take a line or two of the reading column.\n`).join("\n");
/** Over 1 MiB: Preview would render the whole document unpaged, so it opens on Source. */
const BIG_MARKDOWN = `# Big notes\n\n${"A paragraph of notes that repeats until the file is large.\n\n".repeat(18_000)}`;
/** Front matter over 64 KiB stays in the document as text, unparsed. */
const WIDE_FRONT_MATTER = `---\n${Array.from({ length: 3200 }, (_, i) => `key${i}: value number ${i}`).join("\n")}\n---\n# Wide front matter\n`;

export const FILES_FIXTURE: Record<string, string> = {
  [`${FOLDERS.aurora}/package.json`]: '{\n  "name": "aurora",\n  "version": "1.4.0",\n  "type": "module"\n}\n',
  [`${FOLDERS.aurora}/.env.example`]: "AURORA_TOKEN=\n",
  [`${FOLDERS.aurora}/docs/plan.md`]:
    "---\ntitle: Retry plan\nstatus: draft\ntags: [webhooks, retries]\n---\n# Retry plan\n\nJittered **exponential backoff** for the dispatcher.\n\n- Cap at 5 attempts\n- Use `fetchWithRetry`\n\nSee [the backoff](../src/retry/backoff.ts#L2) and [the spec](https://example.com/spec).\n\n```ts\nconst delay = base * 2 ** attempt;\n```\n",
  [`${FOLDERS.aurora}/docs/with-image.md`]: "# With image\n\nThe logo:\n\n![Aurora logo](../assets/logo.png)\n\nAnd [a line of the backoff](../src/retry/backoff.ts#L2).\n\nThe old diagram, since deleted:\n\n![Old diagram](../assets/diagram.png)\n",
  [`${FOLDERS.aurora}/docs/image-sources.md`]:
    "# Image sources\n\n![Network path](//example.com/image.png)\n\n![FTP image](ftp://example.com/image.png)\n\n<img src=\"https://example.com/held.png\" alt=\"Remote image\">\n",
  [`${FOLDERS.aurora}/docs/paged.ts`]: PAGED,
  [`${FOLDERS.aurora}/docs/long.md`]: LONG_MARKDOWN,
  [`${FOLDERS.aurora}/docs/big.md`]: BIG_MARKDOWN,
  [`${FOLDERS.aurora}/docs/wide.md`]: WIDE_FRONT_MATTER,
  [`${FOLDERS.aurora}/docs/report.html`]: "<!doctype html><html><body><h1>Report</h1><p>All green.</p></body></html>\n",
  [`${FOLDERS.aurora}/src/retry/backoff.ts`]:
    "export function backoff(attempt: number, base = 100): number {\n  const jitter = Math.random() * base;\n  return base * 2 ** attempt + jitter;\n}\n",
  [`${FOLDERS.aurora}/src/retry/backoff.test.ts`]:
    'import { backoff } from "./backoff";\n\ntest("grows", () => {\n  expect(backoff(2)).toBeGreaterThan(backoff(1));\n});\n',
  // An extension the native engine names differently (`mjs` is `javascript`): colored on iOS and Android only through the native table.
  [`${FOLDERS.aurora}/src/retry/index.mjs`]:
    'import { backoff } from "./backoff.ts";\n\n// Cap the wait at 30 seconds.\nexport const delay = (attempt) => Math.min(30_000, backoff(attempt));\nexport default { name: "retry", enabled: true };\n',
  [`${FOLDERS.aurora}/src/events/bus.ts`]: "type Listener = (event: string) => void;\nconst listeners = new Set<Listener>();\nexport const on = (l: Listener) => listeners.add(l);\n",
  [`${FOLDERS.aurora}/src/long.ts`]: LONG,
};

export const FILES_FIXTURE_IMAGE = `${FOLDERS.aurora}/assets/logo.png`;
/** A file with no preview (the binary state, its Download button). */
export const FILES_FIXTURE_BINARY = `${FOLDERS.aurora}/assets/archive.bin`;

export function addFilesFixture(core: Core): void {
  const data = fixtureTransport(core).data;
  Object.assign(data.files, FILES_FIXTURE);
  const logo = data.binaryFiles?.[`${FOLDERS.harbor}/test/fixtures/logo.png`];
  if (logo) data.binaryFiles![FILES_FIXTURE_IMAGE] = logo.slice();
  data.binaryFiles = { ...data.binaryFiles, [FILES_FIXTURE_BINARY]: Uint8Array.from([0, 159, 146, 150, 255, 0, 7, 42]) };
}