/** OpenCode 2.5.0 prefixes session and plugin-route titles with this; the home title has none. */
export const TITLE_PREFIX = "OC | ";

const DEFAULT_SESSION_TITLE =
  /^(New session|Child session) - \d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
// oxlint-disable-next-line no-control-regex -- OpenCode replaces these before writing a title.
const CONTROL = /[\u0000-\u001f\u007f-\u009f]+/g;

export interface TitleRenderer {
  readonly isDestroyed?: boolean;
  setTerminalTitle: (title: string) => void;
}

export type TitleRoute =
  | { readonly type: "home" }
  | { readonly type: "session"; readonly sessionID: string }
  | { readonly type: "plugin"; readonly name: string };

export interface TitleSource {
  readonly keymap: { commands(): readonly { readonly id?: string; readonly title?: string }[] };
  readonly ui: { readonly router: { current(): TitleRoute } };
  readonly data: {
    readonly session: { get(sessionID: string): { readonly title?: string } | undefined };
  };
}

/**
 * Wraps `renderer.setTerminalTitle` so every title OpenCode sets loses its `OC | ` prefix.
 * Returns a function that restores the renderer's own method unless something wrapped it since.
 */
export function stripTitlePrefix(renderer: TitleRenderer): () => void {
  const own = Object.hasOwn(renderer, "setTerminalTitle");
  const original = renderer.setTerminalTitle;
  const strip = (title: string) =>
    original.call(
      renderer,
      title.startsWith(TITLE_PREFIX) ? title.slice(TITLE_PREFIX.length) : title,
    );
  renderer.setTerminalTitle = strip;
  return () => {
    if (renderer.setTerminalTitle !== strip) return;
    if (own) renderer.setTerminalTitle = original;
    else delete (renderer as Partial<TitleRenderer>).setTerminalTitle;
  };
}

/**
 * The prefixed title OpenCode 2.5.0 shows for the current route, without its prefix. Undefined
 * when it shows none or plain "OpenCode", or when terminal titles are off: the toggle command is
 * labelled "Disable terminal title" only while they are on.
 */
export function routeTitle(source: TitleSource): string | undefined {
  const enabled = source.keymap
    .commands()
    .some(
      (command) =>
        command.id === "terminal.title.toggle" && command.title === "Disable terminal title",
    );
  if (!enabled) return undefined;
  const route = source.ui.router.current();
  if (route.type === "plugin") return route.name.replace(CONTROL, " ");
  if (route.type !== "session") return undefined;
  const title = source.data.session.get(route.sessionID)?.title;
  if (!title || DEFAULT_SESSION_TITLE.test(title)) return undefined;
  return (title.length > 40 ? `${title.slice(0, 37)}…` : title).replace(CONTROL, " ");
}

/**
 * Strips the prefix from later titles and rewrites the one OpenCode set before TUI plugins load,
 * such as a session opened with `--session` or `--continue`.
 */
export function plainTerminalTitles(renderer: TitleRenderer, source: TitleSource): () => void {
  const restore = stripTitlePrefix(renderer);
  const title = routeTitle(source);
  if (title !== undefined && !renderer.isDestroyed) renderer.setTerminalTitle(title);
  return restore;
}
