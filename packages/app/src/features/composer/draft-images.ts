// Where a draft's attachment bytes wait (draft.ts): an inline attachment's data, and the preview of a large image
// (which is sent as its uploaded file). They live in one file each under the app's data folder, so the draft's
// checkpoint (written while typing, in Storage's 5 MiB) holds file names, not megabytes of base64, and the
// attachments come back after a restart. Phones and the Mac have a data folder (`process.dataDir`); with none
// (the web), or where `fs` refuses (ERR_FEATURE_UNAVAILABLE_ON_PLATFORM, ERR_ACCESS_DENIED), the checkpoint holds
// the data itself and a restored large image has no preview. The folder keeps its first name, `draft-images`.
import fs from "fs/promises";
import process from "process";

/** The `fs/promises` calls the store makes. */
export type DraftImageFiles = Pick<typeof fs, "mkdir" | "readFile" | "writeFile" | "readdir" | "unlink">;

export interface DraftImages {
  /** Keeps `bytes` as the file `name`. */
  write(name: string, bytes: Uint8Array): Promise<void>;
  /** The bytes of the file `name`, or null when it is gone. */
  read(name: string): Promise<Uint8Array | null>;
  /** Removes the files; one that is gone is no error. */
  remove(names: readonly string[]): Promise<void>;
  /** Every file the folder holds. */
  names(): Promise<readonly string[]>;
}

const code = (error: unknown) => (error as { code?: string } | null)?.code;
const missing = (error: unknown) => code(error) === "ENOENT";

/** Whether the platform refused `fs`: the draft stops keeping image files for the rest of the run. */
export function isRefused(error: unknown): boolean {
  return ["ERR_FEATURE_UNAVAILABLE_ON_PLATFORM", "ERR_ACCESS_DENIED"].includes(code(error) ?? "");
}

/** The file an attachment's image is kept in. */
export function imageFileName(attachmentId: string): string {
  return encodeURIComponent(attachmentId);
}

/** One file per image in `dir`. */
export function fileDraftImages(options: { dir: string; files?: DraftImageFiles }): DraftImages {
  const { dir } = options;
  const files = options.files ?? fs;
  let made: Promise<unknown> | undefined;
  const ready = () =>
    (made ??= files.mkdir(dir, { recursive: true }).catch((error: unknown) => {
      made = undefined;
      throw error;
    }));
  const path = (name: string) => `${dir}/${name}`;
  return {
    async write(name, bytes) {
      await ready();
      await files.writeFile(path(name), bytes);
    },
    async read(name) {
      try {
        return await files.readFile(path(name));
      } catch (error) {
        if (missing(error)) return null;
        throw error;
      }
    },
    async remove(names) {
      for (const name of names) {
        try {
          await files.unlink(path(name));
        } catch (error) {
          if (!missing(error)) throw error;
        }
      }
    },
    async names() {
      try {
        return (await files.readdir(dir)).map(String);
      } catch (error) {
        if (missing(error)) return [];
        throw error;
      }
    },
  };
}

/** This device's store: files under the data folder, or null where there is none. */
export function deviceDraftImages(dataDir: string | null = process.dataDir): DraftImages | null {
  return dataDir ? fileDraftImages({ dir: "${dataDir}/draft-images" }) : null;
}

/** The bytes of a `data:…;base64,` URI in one native call, or null for any other URI. */
export function dataUriBytes(uri: string): Uint8Array | null {
  const start = uri.indexOf(";base64,");
  if (!uri.startsWith("data:") || start < 0) return null;
  return Buffer.from(uri.slice(start + 8), "base64");
}

/** A short URL the `Image` shows for `bytes`: a `blob:` URL, so no base64 string stays in memory. */
export function previewUrl(bytes: Uint8Array, mimeType: string): string {
  try {
    return URL.createObjectURL(new Blob([bytes], { type: mimeType }));
  } catch {
    return `data:${mimeType};base64,${Buffer.from(bytes).toString("base64")}`;
  }
}

/** Lets go of a URL `previewUrl` made (an image already showing it keeps its pixels). */
export function releasePreview(url: string): void {
  if (!url.startsWith("blob:")) return;
  try {
    URL.revokeObjectURL(url);
  } catch {
    // Nothing to release.
  }
}
