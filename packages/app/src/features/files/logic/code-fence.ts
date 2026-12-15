// The web code block names its
// grammar by the file's extension (or an extensionless file's lowercase name); the native engine knows only
// its own language names, from the extensions that name them.

/**
 * The languages the native Markdown engine highlights, from `codeHighlightLanguages` in the app's
 * package.json, by the file extensions that name them.
 */
const NATIVE_LANGUAGES: Record<string, string> = {
  json: "json",
  html: "html",
  htm: "html",
  css: "css",
  md: "markdown",
  markdown: "markdown",
  yaml: "yaml",
  yml: "yaml",
  go: "go",
  java: "java",
  js: "javascript",
  mjs: "javascript",
  cjs: "javascript",
  jsx: "javascript",
  py: "python",
  c: "c",
  h: "c",
  rs: "rust",
  sh: "bash",
  bash: "bash",
  zsh: "bash",
  ts: "typescript",
  mts: "typescript",
  cts: "typescript",
  tsx: "tsx",
  cpp: "cpp",
  cc: "cpp",
  cxx: "cpp",
  hpp: "cpp",
  hh: "cpp",
  swift: "swift",
  php: "php",
  rb: "ruby",
  cs: "c-sharp",
};

/**
 * The fence info string that highlights `path` the way a chat code block would. Web code blocks (the Mac) resolve a
 * fence through the same extension table that names grammars for files, so they get the extension, or the
 * lowercase name of an extensionless file such as a Dockerfile. The native engine (iOS and Android) knows only its
 * own language names: the rest of the files are plain.
 */
export function codeFenceLanguage(path: string, platform: "web" | "native"): string {
  const name = path.split(/[\\/]/).pop() ?? "";
  const dot = name.lastIndexOf(".");
  const extension = dot > 0 ? name.slice(dot + 1).toLowerCase() : "";
  if (platform === "native") return NATIVE_LANGUAGES[extension] ?? "";
  // An info string ends at whitespace and cannot hold a backtick.
  return (extension || name.toLowerCase()).replace(/[\s`]/g, "");
}

/** `code` as one fenced Markdown code block, fenced longer than any backtick run inside it. */
export function fencedCode(code: string, language: string): string {
  let longest = 0;
  for (const run of code.match(/`+/g) ?? []) longest = Math.max(longest, run.length);
  const fence = "`".repeat(Math.max(3, longest + 1));
  return `${fence}${language}\n${code}\n${fence}`;
}
