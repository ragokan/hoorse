import { type App, open } from "nsh/test";

/** Opens the timeline dev entry on the nav page `id`, once the page's `ready` text shows. */
export async function openTimeline(id: string, ready: string): Promise<App> {
  const app = await open("./Entry.tsx", { platform: "macos", width: 1100, height: 900 });
  await app.press(`id:nav-${id}`);
  await app.waitFor("id:agent-stream-list");
  await app.waitFor(`text:${ready}`);
  return app;
}

/** Scrolls the stream by `by` points; false once it can't (at its top). */
export async function scrollBy(app: App, by: number): Promise<boolean> {
  try {
    await app.scroll("id:agent-stream-list", by);
    return true;
  } catch {
    return false;
  }
}

/** Scrolls the stream up until the text (`text:` selector, a regex too) shows, for up to `attempts` steps. */
export async function scrollUpTo(app: App, text: string, attempts = 20) {
  const selector = `text:${text}`;
  for (let i = 0; i < attempts && !app.shows(selector); i++) if (!(await scrollBy(app, -600))) break;
  await app.waitFor(selector);
}

/** The last view a selector matches. */
export function last(app: App, selector: string) {
  return `${selector} >> nth=${Math.max(0, app.count(selector) - 1)}`;
}

/** The text a view reads (its accessible name). */
export function textOf(app: App, selector: string): string | null {
  const node = app.accessibility(selector);
  return node ? (node.label ?? node.name) : null;
}

/** Whether the view lies inside the stream's viewport (not scrolled off or clipped away). */
export function inView(app: App, selector: string): boolean {
  const view = app.layout(selector);
  const list = app.layout("id:agent-stream-list");
  if (!view || !list || view.hidden) return false;
  return view.y + view.height > list.y && view.y < list.y + list.height;
}
