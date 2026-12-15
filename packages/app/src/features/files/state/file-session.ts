// The host side of a file tab: a file session over a host.
import { ImageUrl, type FileVersion, type HostStore } from "../../../core";
import type { FileObservation, FileSession } from "../logic/file-handle";

function observation(version: FileVersion): FileObservation {
  if (version.status === "ready") {
    return {
      status: "ready",
      size: version.size,
      modifiedAt: version.modifiedAt,
      revision: version.revision,
      kind: version.kind,
      mimeType: version.mimeType,
    };
  }
  return version.status === "missing" ? { status: "missing" } : { status: "error", error: version.error };
}

/** A file session over a host: `fs.file.subscribe`, read, and a data URL for images. */
export function hostFileSession(host: HostStore): FileSession {
  return {
    async observe(target, onObservation) {
      const watch = await host.files.watch(target.cwd, target.path, (version) => onObservation(observation(version)));
      return { initial: observation(watch.initial), unsubscribe: () => watch.stop() };
    },
    async read(target) {
      const content = await host.files.read(target.cwd, target.path);
      return { bytes: content.bytes, size: content.size, modifiedAt: content.modifiedAt, revision: content.revision };
    },
    async createUrl({ bytes, mimeType }) {
      // The preview's URL: a blob: URL of the bytes, which NSH's Image decodes without a base64 copy in JS.
      const image = ImageUrl.create(bytes, mimeType);
      return { url: image.url, release: () => image.release() };
    },
  };
}
