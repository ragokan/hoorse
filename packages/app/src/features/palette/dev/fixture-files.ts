// A fixed file list standing in for the native file search over the fixture Core (which serves no
// `/api/fs/find`): every path whose name or folder matches the query, as the daemon ranks loosely.
import { scoreMatch, tokenizeQuery } from "@hoorse/protocol/search/text-match";
import type { FolderFileSearcher } from "../file-search";

export const FIXTURE_FILES = [
  "README.md",
  "package.json",
  "src/index.ts",
  "src/app/main.tsx",
  "src/app/router.ts",
  "src/components/button.tsx",
  "src/components/command-palette.tsx",
  "src/server/events.ts",
  "src/server/session-store.ts",
  "docs/architecture.md",
];

export const fixtureFileSearcher: FolderFileSearcher = async ({ query }) => {
  const tokens = tokenizeQuery(query);
  if (tokens.length === 0) return FIXTURE_FILES;
  return FIXTURE_FILES.filter((path) => tokens.every((token) => scoreMatch(token, path) !== null));
};
