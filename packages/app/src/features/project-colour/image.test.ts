// A picked project image: the square SVG wrapper, its encoded-size cap, and the once-per-source prefetch the
// sidebar's rows share. The system picker itself is the composer's (Picker.pickImages).
//   nsh test src/features/project-colour/image.test.ts
import { expect, test } from "nsh/test";
import { createProjectIconPrefetcher } from "../../ui/controls/project-icon";
import {
  PROJECT_ICON_EDGE,
  PROJECT_ICON_MAX_BYTES,
  projectIconMime,
  projectIconSignatureMatches,
  projectIconSvgDataUri,
} from "./image";

test("only raster image types are accepted; SVG, XML and other files are refused", () => {
  expect(projectIconMime({ name: "icon.bin", type: "image/webp" })).toBe("image/webp");
  expect(projectIconMime({ name: "logo.png", type: "image/png" })).toBe("image/png");
  expect(projectIconMime({ name: "photo.jpeg", type: "" })).toBe("image/jpeg");
  expect(projectIconMime({ name: "logo.svg", type: "image/svg+xml" })).toBeNull();
  expect(projectIconMime({ name: "logo.SVG", type: "application/octet-stream" })).toBeNull();
  expect(projectIconMime({ name: "icon.xml", type: "application/xml" })).toBeNull();
  expect(projectIconMime({ name: "icon.gif", type: "image/gif" })).toBeNull();
  expect(projectIconMime({ name: "notes.txt", type: "text/plain" })).toBeNull();
  expect(projectIconMime({ name: "icon" })).toBeNull();
});

test("the bytes must start like a raster image they claim to be", () => {
  expect(projectIconSignatureMatches("image/png", Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))).toBe(true);
  expect(projectIconSignatureMatches("image/png", Uint8Array.from([1, 2, 3]))).toBe(false);
  expect(projectIconSignatureMatches("image/jpeg", Uint8Array.from([0xff, 0xd8, 0xff]))).toBe(true);
  expect(projectIconSignatureMatches("image/webp", new TextEncoder().encode("RIFF0000WEBP"))).toBe(true);
  expect(projectIconSignatureMatches("image/svg+xml", new TextEncoder().encode("<svg xmlns=..."))).toBe(false);
  expect(projectIconSignatureMatches("image/svg+xml", new TextEncoder().encode("<script>alert(1)</script>"))).toBe(false);
  expect(projectIconSignatureMatches("image/gif", new TextEncoder().encode("GIF89a"))).toBe(false);
});

test("the stored icon is a 128 px square that centre-crops its source", () => {
  const source = "data:image/png;base64,AAAA";
  const uri = projectIconSvgDataUri(source);
  const svg = decodeURIComponent(uri.slice("data:image/svg+xml,".length));
  expect(svg).toContain(`viewBox="0 0 ${PROJECT_ICON_EDGE} ${PROJECT_ICON_EDGE}"`);
  expect(svg).toContain(`width="${PROJECT_ICON_EDGE}" height="${PROJECT_ICON_EDGE}"`);
  expect(svg).toContain('preserveAspectRatio="xMidYMid slice"');
  expect(svg).toContain(`href="${source}"`);
  // One URL-encoded SVG layer: the wrapper adds only a small overhead to the source data URI.
  const largeSource = `data:image/png;base64,${"A".repeat(PROJECT_ICON_MAX_BYTES / 2)}`;
  expect(Buffer.byteLength(projectIconSvgDataUri(largeSource))).toBeLessThan(Buffer.byteLength(largeSource) + 1024);
});

test("the prefetch cache keeps only a bounded LRU of sources", async () => {
  const loads: string[] = [];
  const prefetch = createProjectIconPrefetcher(async (src) => {
    loads.push(src);
  }, 2);
  await prefetch("a");
  await prefetch("b");
  await prefetch("a"); // touch a: b is now the oldest
  await prefetch("c"); // evicts b
  await prefetch("a"); // still cached
  expect(loads).toEqual(["a", "b", "c"]);
  await prefetch("b"); // reloads: it was evicted
  expect(loads).toEqual(["a", "b", "c", "b"]);
});

test("300 rows of the same image share one load", async () => {
  let loads = 0;
  const prefetch = createProjectIconPrefetcher(async () => {
    loads += 1;
  });
  await Promise.all(Array.from({ length: 300 }, () => prefetch("data:image/svg+xml,same")));
  expect(loads).toBe(1);
});

test("the prefetch cache loads one source once for every row, and retries a failed one", async () => {
  let loads = 0;
  let fail = true;
  const prefetch = createProjectIconPrefetcher(async () => {
    loads += 1;
    if (fail) throw new Error("offline");
  });
  await prefetch("icon-a");
  await prefetch("icon-a");
  expect(loads).toBe(2); // a failed load is forgotten, so the next row tries again
  fail = false;
  await prefetch("icon-a");
  await prefetch("icon-a");
  expect(loads).toBe(3); // the successful source is shared by every row
  await prefetch("icon-b");
  await prefetch("icon-b");
  expect(loads).toBe(4);
});
