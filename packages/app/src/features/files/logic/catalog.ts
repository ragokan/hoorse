type FilePanelFileKind = "text" | "image" | "binary";

/** What resolution knows about a file: its path and the kind its stat reports, never contents. */
export interface FilePanelFile {
  path: string;
  kind: FilePanelFileKind;
}

interface FilePanelEntry {
  id: string;
  /** The extensions it claims, or null for every file of its kind. */
  extensions: readonly string[] | null;
  fileKind: FilePanelFileKind;
}

/**
 * Every panel Hoorse offers, in resolver order: the first one whose kind and extension match opens
 * the file. Source is last and claims every text file the others don't, HTML included.
 */
const filePanelCatalog = [
  { id: "builtin:markdown", extensions: ["md", "markdown"], fileKind: "text" },
  { id: "builtin:image", extensions: ["png", "jpg", "jpeg", "gif", "webp", "svg"], fileKind: "image" },
  { id: "builtin:source", extensions: null, fileKind: "text" },
] as const satisfies readonly FilePanelEntry[];

export type FilePanel = (typeof filePanelCatalog)[number];

export function resolveFilePanel(file: FilePanelFile): FilePanel | null {
  const name = file.path.trim().split(/[\\/]/).pop() ?? "";
  const dot = name.lastIndexOf(".");
  const extension = dot < 0 ? "" : name.slice(dot + 1).toLowerCase();
  return (
    filePanelCatalog.find(
      (panel) =>
        panel.fileKind === file.kind &&
        (panel.extensions === null || (panel.extensions as readonly string[]).includes(extension)),
    ) ?? null
  );
}
