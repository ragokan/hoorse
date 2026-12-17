// The test runners' reports, read the same way by CI (scripts/ci-local.ts) and the cache wrappers
// (scripts/cached.ts): which files passed, and which failed. A file passes only when it ran a case
// and none failed; a file whose cases all skipped proves nothing.

const suites = (xml: string) =>
  [...xml.matchAll(/<testsuite name="([^"]+)" file="\1"([^>]*)>/g)].map(([, file, attributes]) => ({
    file: file!.replace(/^\.\//, ""),
    attributes: attributes!,
  }));
const count = (attributes: string, name: string) =>
  Number(new RegExp(`\\b${name}="(\\d+)"`).exec(attributes)?.[1] ?? 0);
/** A suite Bun reports an error, a failure or a file-level problem (a line) for. */
const failing = (attributes: string) =>
  /\bline="/.test(attributes) ||
  count(attributes, "failures") > 0 ||
  count(attributes, "errors") > 0;

/** The files a Bun JUnit report shows running a case with no failure, relative to the suite's directory. */
export function junitPasses(xml: string) {
  const ran = (attributes: string) => count(attributes, "tests") > count(attributes, "skipped");
  const files = suites(xml).filter((s) => !failing(s.attributes) && ran(s.attributes));
  return [...new Set(files.map((s) => s.file))];
}

/** Every file a Bun JUnit report has a suite for. */
export const junitFiles = (xml: string) => [...new Set(suites(xml).map((s) => s.file))];

/** The files a Bun JUnit report shows failing. */
export function junitFailures(xml: string) {
  return [
    ...new Set(
      suites(xml)
        .filter((s) => failing(s.attributes))
        .map((s) => s.file),
    ),
  ];
}

const unescape = (text: string) =>
  text.replaceAll(
    /&(#10|#13|quot|apos|lt|gt|amp);/g,
    (_, name: string) =>
      ({ "#10": "\n", "#13": "\r", quot: '"', apos: "'", lt: "<", gt: ">", amp: "&" })[name]!,
  );

/** The first failing case of each failing file in a Bun JUnit report: its name and message line. */
export function junitCauses(xml: string) {
  const causes = new Map<string, string>();
  const suite = /<testsuite name="([^"]+)" file="\1"[^>]*>([\s\S]*?)<\/testsuite>/g;
  for (const [, file, body] of xml.matchAll(suite)) {
    const failed =
      /<testcase name="([^"]*)"[^>]*>\s*<(?:failure|error)[^>]*?message="([^"]*)"/.exec(body!);
    if (!failed) continue;
    const line =
      unescape(failed[2]!)
        .split("\n")
        .find((text) => text.trim()) ?? "";
    causes.set(file!.replace(/^\.\//, ""), `${unescape(failed[1]!)}: ${line.trim()}`.slice(0, 200));
  }
  return causes;
}
