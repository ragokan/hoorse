// Merged into one file: each former file keeps its tests under its own describe.
// Run: nsh test src/features/timeline/markdown/markdown-images.test.ts
import { describe, expect, test } from "nsh/test";
import { isRemoteImageLoaded, isRemoteImageSource, loadRemoteImage, remoteImageHost } from "./remote-images";
import { heldImageDownload, resolveReplyImageReadTarget, savedImage, createReplyImages } from "./reply-images";
import type { HostStore } from "../../../core";

describe("remote-images.test", () => {
  test("only http(s) sources are remote", () => {
    expect(isRemoteImageSource("https://example.com/chart.png")).toBe(true);
    expect(isRemoteImageSource("http://example.com/chart.png")).toBe(true);
    expect(isRemoteImageSource("HTTPS://example.com/chart.png")).toBe(true);
    expect(isRemoteImageSource("data:image/png;base64,AAAA")).toBe(false);
    expect(isRemoteImageSource("test/fixtures/logo.png")).toBe(false);
    expect(isRemoteImageSource("file:///tmp/chart.png")).toBe(false);
  });

  test("the held placeholder names the URL's host", () => {
    expect(remoteImageHost("https://example.com/chart.png")).toBe("example.com");
    expect(remoteImageHost("https://cdn.example.com:8443/a/b.png?x=1")).toBe("cdn.example.com");
    expect(remoteImageHost("http://localhost:3000/x.png")).toBe("localhost");
  });

  test("a URL parsers read differently names no host and loads nothing", () => {
    expect(remoteImageHost("https://user:pass@example.com/chart.png")).toBeNull();
    expect(remoteImageHost("https://user@example.com/chart.png")).toBeNull();
    expect(remoteImageHost("https://exa mple.com/chart.png")).toBeNull();
    expect(remoteImageHost("https://example.com\\chart.png")).toBeNull();
    expect(remoteImageHost("https://")).toBeNull();
  });

  test("loading is kept per message occurrence", () => {
    const source = "https://example.com/once.png";
    expect(isRemoteImageLoaded("msg-a", source)).toBe(false);
    loadRemoteImage("msg-a", source);
    expect(isRemoteImageLoaded("msg-a", source)).toBe(true);
    expect(isRemoteImageLoaded("msg-b", source)).toBe(false);
  });
});

describe("reply-images.test", () => {
  const FOLDER = "/Users/demo/code/harbor-api";

  const READ_TARGETS: [string, string, string, string, string][] = [
    ["a relative image resolves in the session folder", "test/fixtures/logo.png", FOLDER, "test/fixtures/logo.png", "image/png"],
    ["a relative image's query and fragment are dropped", "./logo.jpg?v=2#frag", FOLDER, "./logo.jpg", "image/jpeg"],
    ["an absolute image inside the folder reads through the folder", `${FOLDER}/charts/retries.png`, FOLDER, `${FOLDER}/charts/retries.png`, "image/png"],
    ["a reply image can name a file in the host home", "~/charts/retries.png", "~", "~/charts/retries.png", "image/png"],
    ["an absolute Windows image path is a file path and not a URL scheme", "C:\\reports\\chart.png", "C:/", "C:\\reports\\chart.png", "image/png"],
  ];
  for (const [title, source, cwd, path, mimeType] of READ_TARGETS) {
    test(title, () => {
      expect(resolveReplyImageReadTarget(source, FOLDER)).toEqual({ cwd, path, mimeType });
    });
  }

  test("a name with no image type, or a relative name with no folder, reads nowhere", () => {
    expect(resolveReplyImageReadTarget("test/fixtures/payload.bin", FOLDER)).toBeNull();
    expect(resolveReplyImageReadTarget("logo.png", undefined)).toBeNull();
    expect(resolveReplyImageReadTarget("", FOLDER)).toBeNull();
  });

  test("a percent-encoded data image is named after its signature", () => {
    const image = heldImageDownload("data:image/jpeg,%89PNG%0D%0A%1A%0A");
    expect(image.fileName).toBe("image.png");
    expect([...image.bytes]).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  });

  test("a remote URL and unknown image bytes cannot be saved as a data image", () => {
    expect(() => heldImageDownload("https://example.com/file.png")).toThrow("Image bytes are unavailable.");
    expect(() => heldImageDownload("data:image/png;base64,dGV4dA==")).toThrow("Unsupported image data.");
  });

  // Through a blob:, refused by its size: a data: URI past the limit does not fit the test runner's 256 MB heap.
  test("an image past the download limit is refused", async () => {
    const url = URL.createObjectURL(new Blob([new Uint8Array(64 * 1024 * 1024 + 1)], { type: "image/png" }));
    try {
      await expect(savedImage(url)).rejects.toThrow("Image is too large");
    } finally {
      URL.revokeObjectURL(url);
    }
  });

  test("Save reads a blob: image's bytes back, as it does a data: image's", async () => {
    const png = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82, 0, 0, 0, 1, 0, 0, 0, 1, 8, 6, 0, 0, 0]);
    const url = URL.createObjectURL(new Blob([png], { type: "image/png" }));
    try {
      const image = await savedImage(url);
      expect(image.fileName).toBe("image.png");
      expect(Array.from(image.bytes)).toEqual(Array.from(png));
    } finally {
      URL.revokeObjectURL(url);
    }
  });
});

describe("reply-images.image-urls.test", () => {
  const created: string[] = [];
  const revoked: string[] = [];
  const createObjectURL = URL.createObjectURL;
  const revokeObjectURL = URL.revokeObjectURL;
  URL.createObjectURL = (blob: Blob) => {
    const url = createObjectURL.call(URL, blob);
    created.push(url);
    return url;
  };
  URL.revokeObjectURL = (url: string) => {
    revoked.push(url);
    revokeObjectURL.call(URL, url);
  };
  const live = () => created.filter((url) => !revoked.includes(url)).length;

  const FOLDER = "/work/notes";
  const BIG = 4 * 1024 * 1024;
  const host = {
    id: "h1",
    link: { status: () => "online" },
    files: {
      read: async (_cwd: string, path: string) => {
        const bytes = new Uint8Array(path === "big.png" ? BIG : 64).fill(7);
        return { bytes, size: bytes.byteLength, mime: "image/png" };
      },
    },
  } as unknown as HostStore;

  /** Lets the reads settle: they answer in microtasks. */
  async function settle(done: () => boolean) {
    for (let turn = 0; turn < 10_000 && !done(); turn++) await Promise.resolve();
    expect(done()).toBe(true);
  }

  function instance(occurrence: string, on: HostStore = host) {
    return createReplyImages({ host: () => on, folderRoot: () => FOLDER, occurrenceKey: () => occurrence });
  }

  /** A host whose reads `answer` and whose link is whatever the test sets; `reads` lists the paths asked. */
  function hostWith(id: string, answer: (path: string) => { bytes: Uint8Array; size: number; mime: string }) {
    const link = { status: "online" };
    const reads: string[] = [];
    const fake = {
      id,
      link: { status: () => link.status },
      files: {
        read: async (_cwd: string, path: string) => {
          reads.push(path);
          return answer(path);
        },
      },
    } as unknown as HostStore;
    return { host: fake, link, reads };
  }
  const png = (size = 64, claimed = size) => ({ bytes: new Uint8Array(size).fill(7), size: claimed, mime: "image/png" });
  const turns = async (count = 50) => {
    for (let turn = 0; turn < count; turn++) await Promise.resolve();
  };

  test("a reply image is a blob: URL; leaving the message keeps it cached, and a repeat visit reuses it", async () => {
    const before = live();
    const createdBefore = created.length;
    const first = instance("m-big");
    first.want("big.png");
    first.sync();
    await settle(() => first.state("big.png").status === "ready");
    const url = (first.state("big.png") as { url: string }).url;
    console.log(`MEASURE N08 base64 string bytes held for a 4 MiB reply image: ${url.length} (bytes: ${BIG})`);
    expect(url.startsWith("blob:")).toBe(true);
    expect(created.length).toBe(createdBefore + 1);
    first.dispose();
    expect(live()).toBe(before + 1);

    const again = instance("m-big");
    again.want("big.png");
    again.sync();
    await settle(() => again.state("big.png").status === "ready");
    expect((again.state("big.png") as { url: string }).url).toBe(url);
    expect(created.length).toBe(createdBefore + 1);
    again.dispose();
    expect(live()).toBe(before + 1);
  });

  test("a read the online host refuses is unavailable; it is read again once the host has been away and is back", async () => {
    let refuse = true;
    const { host: refusing, link, reads } = hostWith("h-refuse", () => {
      if (refuse) throw new Error("refused");
      return png();
    });
    const images = instance("m-refuse", refusing);
    images.want("a.png");
    images.sync();
    await settle(() => images.state("a.png").status === "unavailable");
    images.sync();
    await turns();
    expect(reads).toEqual(["a.png"]);
    link.status = "offline";
    images.sync();
    refuse = false;
    link.status = "online";
    images.sync();
    await settle(() => images.state("a.png").status === "ready");
    expect(reads).toEqual(["a.png", "a.png"]);
    images.dispose();
  });

  test("a read the connection ended waits and is read again when the host is online", async () => {
    let lose = true;
    const { host: flaky, link, reads } = hostWith("h-flaky", () => {
      if (!lose) return png();
      link.status = "offline";
      throw new Error("connection lost");
    });
    const images = instance("m-flaky", flaky);
    images.want("a.png");
    images.sync();
    await settle(() => reads.length === 1);
    await turns();
    expect(images.state("a.png").status).toBe("pending");
    lose = false;
    link.status = "online";
    images.sync();
    await settle(() => images.state("a.png").status === "ready");
    expect(reads).toEqual(["a.png", "a.png"]);
    images.dispose();
  });

  test("a file that is not the size the host claims, or over 4 MiB, is unavailable", async () => {
    const { host: odd } = hostWith("h-odd", (path) => (path === "short.png" ? png(64, 100) : path === "huge.png" ? png(4 * 1024 * 1024 + 1) : png()));
    const images = instance("m-odd", odd);
    for (const name of ["short.png", "huge.png", "fine.png"]) images.want(name);
    images.sync();
    await settle(() => ["short.png", "huge.png", "fine.png"].every((name) => images.state(name).status !== "pending"));
    expect(["short.png", "huge.png", "fine.png"].map((name) => images.state(name).status)).toEqual(["unavailable", "unavailable", "ready"]);
    images.dispose();
  });

  test("an image whose bytes do not decode is unavailable and is read again by the next message that shows it", async () => {
    const { host: plain, reads } = hostWith("h-undecodable", () => png());
    const first = instance("m-undecodable", plain);
    first.want("a.png");
    first.sync();
    await settle(() => first.state("a.png").status === "ready");
    first.undecodable("a.png");
    expect(first.state("a.png").status).toBe("unavailable");
    first.dispose();
    const next = instance("m-undecodable", plain);
    next.want("a.png");
    next.sync();
    await settle(() => next.state("a.png").status === "ready");
    expect(reads).toEqual(["a.png", "a.png"]);
    next.dispose();
  });

  test("only image files are read, eight at most per reply, and nothing without a host", async () => {
    const { host: counting, reads } = hostWith("h-want", () => png());
    const images = instance("m-want", counting);
    for (const name of ["notes.txt", ...Array.from({ length: 10 }, (_, index) => `pic-${index}.png`)]) images.want(name);
    images.sync();
    await settle(() => reads.length === 8);
    await turns();
    expect(reads.toSorted()).toEqual(Array.from({ length: 8 }, (_, index) => `pic-${index}.png`));
    images.dispose();
    const hostless = createReplyImages({ host: () => undefined, folderRoot: () => FOLDER, occurrenceKey: () => "m-hostless" });
    hostless.want("a.png");
    expect(hostless.state("a.png").status).toBe("unavailable");
    hostless.dispose();
  });

  test("the cache keeps 128 reply images: the oldest is revoked when a 129th comes", async () => {
    const first = "batch-0-0.png";
    const firstCreated = created.length;
    for (let batch = 0; batch < 17; batch++) {
      const names = Array.from({ length: 8 }, (_, index) => `batch-${batch}-${index}.png`);
      const images = instance(`m-${batch}`);
      for (const name of names) images.want(name);
      images.sync();
      await settle(() => names.every((name) => images.state(name).status === "ready"));
      images.dispose();
    }
    // The batch's first image is the oldest of the 136 made: the cache dropped it, so its URL is revoked.
    expect(revoked.includes(created[firstCreated]!)).toBe(true);
    expect(live()).toBe(128);
    const shown = instance("m-0");
    shown.want(first);
    shown.sync();
    await settle(() => shown.state(first).status !== "pending");
    expect(shown.state(first).status).toBe("ready");
    shown.dispose();
  });
});
