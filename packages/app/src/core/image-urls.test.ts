// The blob: URL of an image's bytes (image-urls.ts): one revoke per URL, when its last holder lets go.
//   nsh test src/core/image-urls.test.ts
import { expect, test } from "nsh/test";
import { ImageUrl } from "./image-urls";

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

test("an image's URL is a blob: URL of its bytes", async () => {
  const bytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
  const image = ImageUrl.create(bytes, "image/png");
  expect(image.url.startsWith("blob:")).toBe(true);
  const back = new Uint8Array(await (await fetch(image.url)).arrayBuffer());
  expect(Array.from(back)).toEqual(Array.from(bytes));
  image.release();
});

test("the URL is revoked once, when its last holder lets go", () => {
  const image = ImageUrl.create(new Uint8Array([1, 2, 3]), "image/png");
  image.retain();
  image.release();
  expect(revoked.includes(image.url)).toBe(false);
  image.release();
  image.release();
  expect(revoked.filter((url) => url === image.url)).toHaveLength(1);
  expect(image.released).toBe(true);
});

test("mounting and unmounting images leaves no live URL", () => {
  const before = live();
  for (let index = 0; index < 500; index++) {
    const image = ImageUrl.create(new Uint8Array(64).fill(index), "image/png");
    image.retain();
    image.release();
    image.release();
  }
  expect(live()).toBe(before);
});
