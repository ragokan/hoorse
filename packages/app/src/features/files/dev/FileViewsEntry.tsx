// Throwaway dev entry for the file-view screenshots (file-views.screens.test.tsx): one fixed page with
// every surface the native Editor change touches, as the user meets it:
//   - a text file's Source view (TextFilePanel over a fixture file, no Preview), long enough to scroll,
//   - a read tool call's details (ToolCallDetailsContent, type "read", offset 128: the line gutter),
//     48 lines, in a 400px host (the timeline's inline details) and again in a 200px host (a permission
//     card),
//   - a write tool call's details (type "write": the same code, no gutter), 48 lines, in both hosts,
//   - a shell tool call's details (type "shell": a cat of the file, plain mono today).
// The code carries the tokens each highlighter colours (keyword, string, comment, number, type), a
// blank line, tab-indented lines and one line far wider than the column (it wraps in the file view
// and runs past the edge, to be scrolled sideways, in the tool views). The syntax theme and the app
// theme come from the test's storage, as a user's settings would set them (there is no light
// appearance to switch: nsh.json pins dark). The page, its fixtures and the components' props and
// test ids are unchanged by the Editor change, so this entry runs as it is before and after it -
// and on the native/code-blocks branch, for the "before with #1 applied" captures.
//   nsh test --target macos src/features/files/dev/file-views.screens.test.tsx
import { mount, Scroll, Text, View } from "nsh";
import { Window } from "nsh/desktop";
import { AppearanceProvider } from "../../../ui/appearance";
import { weightClass } from "../../../ui/design/weights";
import { TextFilePanel } from "../components/text-file";
import type { PanelFile } from "../logic/file-handle";
import { ToolCallDetailsContent } from "../../timeline/rows/tool-call-details";

const LONG_LINE =
  "const banner = \"retry-backoff-dispatcher-queue-retry-backoff-dispatcher-queue-retry-backoff-dispatcher\"; // end-of-long-line";

/** `count` numbered lines of the same shape, for long fixtures. */
function numberedLines(name: string, count: number, start = 1): string[] {
  return Array.from({ length: count }, (_, index) => {
    const n = start + index;
    return "export const " + name + "Line" + n + " = compute(" + n + ", \"item-" + n + "\"); // " + name + "-line-" + n;
  });
}

const FILE_CODE = [
  "// Jittered exponential backoff for the dispatcher (findneedle-file).",
  "export function backoff(attempt: number, base = 100): number {",
  "  const jitter = Math.random() * base;",
  "\tconst ceiling = Math.min(30_000, base * 2 ** attempt);",
  "  return ceiling + jitter; // a comment with 42 and a \"quoted word\"",
  "}",
  "",
  LONG_LINE,
  "export const label: string = backoff.name;",
  ...numberedLines("file", 70, 10),
  "",
].join("\n");

const READ_CODE = [
  "export function backoff(attempt: number, base = 100): number {",
  "  const jitter = Math.random() * base;",
  "  return base * 2 ** attempt + jitter; // read-offset-128",
  "}",
  "",
  ...numberedLines("read", 36, 6),
  "\tconst tabbed = readLine6; // a tab-indented line",
  LONG_LINE,
  "const next: number[] = [1, 2, 3]; // read-last-line",
  "",
].join("\n");

const WRITE_CODE = [
  "export function Badge(props: { label: string }) {",
  "  const text = props.label ?? \"retry\"; // write-view-no-gutter",
  "  return <span className=\"badge\">{text}</span>;",
  "}",
  "",
  ...numberedLines("write", 36, 6),
  "\tconst tabbed = writeLine6; // a tab-indented line",
  LONG_LINE,
  "export const done: boolean = true; // write-last-line",
  "",
].join("\n");

/** A PanelFile over fixed text: the read resolves at once, nothing watches. */
function fixtureFile(path: string, content: string): PanelFile {
  const name = path.split("/").pop() ?? path;
  const dot = name.lastIndexOf(".");
  const bytes = new TextEncoder().encode(content);
  return {
    path,
    name,
    extension: dot < 0 ? "" : name.slice(dot + 1).toLowerCase(),
    size: bytes.length,
    modifiedAt: "2026-12-10T00:00:00.000Z",
    mimeType: "text/plain",
    readText: async () => content,
    readBytes: async () => bytes,
    url: async () => "",
    watch: () => () => {},
  };
}

const FILE_PANEL = fixtureFile("/Users/demo/code/aurora/src/retry/backoff.ts", FILE_CODE);

function Section(props: { title: string; testID: string; height?: number; children?: unknown }) {
  return (
    <View class="gap-2" testID={props.testID}>
      <Text class={`text-foreground ${weightClass("semibold")}`}>{props.title}</Text>
      <View style={props.height ? { height: props.height } : undefined}>{props.children as never}</View>
    </View>
  );
}

function Page() {
  return (
    <View class="flex-1 bg-surface0">
      <Scroll class="flex-1" testID="file-views-page">
        <View class="w-full self-center gap-6 px-4 py-4" style={{ maxWidth: 820 }}>
          <Section title="File Source view (backoff.ts, scrolls)" testID="file-view-section" height={340}>
            <TextFilePanel
              scope={{ hostId: "local", folder: "/Users/demo/code/aurora", sessionId: null }}
              file={FILE_PANEL}
              absolutePath={FILE_PANEL.path}
              location={() => ({ path: "src/retry/backoff.ts" })}
              revision={() => 0}
              active={() => true}
            />
          </Section>
          <Section title="Read tool details, offset 128, 400px host (line gutter)" testID="tool-read-section">
            <ToolCallDetailsContent
              detail={{ type: "read", filePath: "src/retry/backoff.ts", content: READ_CODE, offset: 128 }}
              maxHeight={400}
            />
          </Section>
          <Section title="Read tool details, offset 128, 200px host (permission card)" testID="tool-read-200-section">
            <ToolCallDetailsContent
              detail={{ type: "read", filePath: "src/retry/backoff.ts", content: READ_CODE, offset: 128 }}
              maxHeight={200}
            />
          </Section>
          <Section title="Write tool details, 400px host (no gutter)" testID="tool-write-section">
            <ToolCallDetailsContent
              detail={{ type: "write", filePath: "src/retry/Badge.tsx", content: WRITE_CODE }}
              maxHeight={400}
            />
          </Section>
          <Section title="Write tool details, 200px host (permission card)" testID="tool-write-200-section">
            <ToolCallDetailsContent
              detail={{ type: "write", filePath: "src/retry/Badge.tsx", content: WRITE_CODE }}
              maxHeight={200}
            />
          </Section>
          <Section title="Shell tool details (cat, plain today)" testID="tool-shell-section">
            <ToolCallDetailsContent
              detail={{ type: "shell", command: "cat src/retry/backoff.ts", output: READ_CODE }}
              maxHeight={250}
            />
          </Section>
        </View>
      </Scroll>
    </View>
  );
}

mount(() => (
  <Window id="main" title="File views dev" defaultSize={{ width: 1100, height: 2300 }} titleBar={{ style: "hidden", controlsOffset: { x: 16, y: 14 } }}>
    <AppearanceProvider>
      <Page />
    </AppearanceProvider>
  </Window>
));