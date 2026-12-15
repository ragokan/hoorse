// A blob: URL of an image's bytes, held by its holders. NSH's Image keeps the bytes it was given, so a revoked URL
// still shows an image already on screen (NSH image.md, Sources). The bytes are held natively once, not as a base64
// string in JS. The URL is revoked when its last holder lets go.

/** A blob: URL of an image's bytes. Its creator holds it; `retain` adds a holder, `release` drops one. */
export class ImageUrl {
  private holders = 1;
  private revoked = false;

  private constructor(readonly url: string) {}

  /** A new URL of `bytes`, held by its creator. */
  static create(bytes: Uint8Array, mimeType: string): ImageUrl {
    return new ImageUrl(URL.createObjectURL(new Blob([bytes], { type: mimeType })));
  }

  /** Another holder of the URL. */
  retain(): this {
    this.holders++;
    return this;
  }

  /** Drops a holder; the URL is revoked with the last one. Releasing again does nothing. */
  release(): void {
    if (this.revoked) return;
    if (--this.holders > 0) return;
    this.revoked = true;
    URL.revokeObjectURL(this.url);
  }

  /** Whether the URL is revoked (no holder is left). */
  get released(): boolean {
    return this.revoked;
  }
}
