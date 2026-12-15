import { scoreTextFields } from "@hoorse/protocol/search/text-match";
import { filterAndRankBuiltInResults, type CommandCenterFolderResult } from "./results";

function searchFields(folder: CommandCenterFolderResult) {
  return { visible: [folder.title, folder.subtitle], hidden: folder.sessionTitles ?? [] };
}

export function filterAndRankFolders(
  folders: readonly CommandCenterFolderResult[],
  query: string,
  emptyLimit?: number,
): CommandCenterFolderResult[] {
  const candidates = query.trim()
    ? folders.filter(
        (folder) =>
          scoreTextFields(query, [folder.title, folder.subtitle]) !== null ||
          folder.sessionTitles?.some((title) => scoreTextFields(query, [title]) !== null),
      )
    : folders;
  return filterAndRankBuiltInResults(candidates, query, searchFields, emptyLimit);
}
