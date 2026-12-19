// The gallery tests' launch: the entry as a 1200 x 800 Mac window, on `page` when one is named.
import { type App, open, type OpenOptions } from "nsh/test";

export async function openGallery(page?: string, options: Pick<OpenOptions, "clock"> = {}): Promise<App> {
  const app = await open("./entry.tsx", { ...options, platform: "macos", width: 1200, height: 800 });
  await app.waitFor("id:page-typography");
  if (page) {
    await app.press(`id:nav-${page}`);
    await app.waitFor(`id:page-${page}`);
  }
  return app;
}
