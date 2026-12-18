// A PanelFile over fixed text for the file panel's dev entries: the read resolves at once, nothing watches.
import type { PanelFile } from "../logic/file-handle";

export function fixtureFile(path: string, content: string): PanelFile {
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
