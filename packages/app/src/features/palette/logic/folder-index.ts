import { folderName } from "../../../core";
import type { CommandCenterFolderResult } from "./results";

export interface FolderSession {
  serverId: string;
  session: {
    location: { directory: string };
    projectID: string;
    title?: string;
    time: { updated: number };
  };
}

export interface FolderActivityIndex {
  latest: number;
  active: number;
  archived: number;
  titles: string[];
}

export function matchingFolders(directory: string, known: ReadonlyMap<string, unknown>): string[] {
  const matches: string[] = [];
  let path = directory;
  while (path) {
    if (known.has(path)) matches.push(path);
    const slash = path.lastIndexOf("/");
    if (slash <= 0) break;
    path = path.slice(0, slash);
  }
  return matches;
}

export function addSessionFolders(
  known: Map<string, CommandCenterFolderResult["project"]>,
  controlFolder: string,
  entries: readonly FolderSession[],
  serverId: string,
) {
  for (const { session, serverId: owner } of entries) {
    if (owner !== serverId) continue;
    const directory = session.location.directory;
    if (directory === controlFolder || matchingFolders(directory, known).length > 0) continue;
    known.set(directory, {
      name: folderName(directory),
      iconDataUri: null,
      projectId: session.projectID,
      projectDirectory: directory,
    });
  }
}

export function indexFolderActivity(
  known: ReadonlyMap<string, unknown>,
  active: readonly FolderSession[],
  archived: readonly FolderSession[],
  serverId: string,
): Map<string, FolderActivityIndex> {
  const index = new Map<string, FolderActivityIndex>();
  for (const [entries, isArchived] of [
    [active, false],
    [archived, true],
  ] as const) {
    for (const { session, serverId: owner } of entries) {
      if (owner !== serverId) continue;
      for (const path of matchingFolders(session.location.directory, known)) {
        const value = index.get(path) ?? { latest: 0, active: 0, archived: 0, titles: [] };
        if (isArchived) value.archived++;
        else {
          value.active++;
          value.latest = Math.max(value.latest, session.time.updated);
        }
        value.titles.push(session.title ?? "");
        index.set(path, value);
      }
    }
  }
  return index;
}
