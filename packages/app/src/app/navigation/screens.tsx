// The route → screen registry and the main column's outlet. Features register the screen of a route
// kind; kinds without one show the shell's placeholder screens.
import { computed, context, effect, signal, untracked, type JSX, View } from "nsh";
import { createNavStack, NavPage, NavStack } from "nsh/base";
import { history, route } from "./router";
import { runAction } from "../actions/registry";
import { PaneFocusGate } from "../panels/pane-focus";
import { isAndroid, isCompact, isDesktop } from "../platform/form-factor";
import { routeKey, sameRoute, type Route, type RouteKind, type RouteOf } from "./routes";

export interface ScreenProps<K extends RouteKind = RouteKind> {
  /** The route the screen shows. A new route makes a new screen. */
  route: RouteOf<K>;
}

export type ScreenComponent<K extends RouteKind = RouteKind> = (props: ScreenProps<K>) => JSX.Element;

type AnyScreen = (props: { route: Route }) => JSX.Element;

const screens = signal<ReadonlyMap<RouteKind, readonly { token: number; component: AnyScreen }[]>>(new Map());
const fallbacks = new Map<RouteKind, AnyScreen>();
let nextToken = 1;

/** Shows `component` for routes of `kind`; returns a remover (the previous screen comes back). */
export function registerScreen<K extends RouteKind>(kind: K, component: ScreenComponent<K>): () => void {
  const token = nextToken++;
  const entry = { token, component: component as unknown as AnyScreen };
  const next = new Map(screens());
  next.set(kind, [...(next.get(kind) ?? []), entry]);
  screens.set(next);
  return () => {
    const current = new Map(screens());
    const list = (current.get(kind) ?? []).filter((e) => e.token !== token);
    if (list.length) current.set(kind, list);
    else current.delete(kind);
    screens.set(current);
  };
}

/** The shell's own screens for kinds no feature registered (placeholders, Welcome, startup). */
export function setFallbackScreen<K extends RouteKind>(kind: K, component: ScreenComponent<K>): void {
  fallbacks.set(kind, component as unknown as AnyScreen);
}

/** The screen showing for `kind` (reactive). */
export function screenFor(kind: RouteKind): AnyScreen | undefined {
  const list = screens().get(kind);
  return list?.length ? list[list.length - 1]!.component : fallbacks.get(kind);
}

/** Whether the page holding this component is the one showing (true outside the main column's pages). */
const PageShown = context<() => boolean>(() => true);

/** The page holding this component shows: false while a page opened over it covers it (tracked). */
export function usePageShown(): () => boolean {
  return PageShown();
}

/** A part of a page that can be covered while its page shows (the Board's list under an item): it shows while both do. */
export function PageShownWhile(props: { shown: () => boolean; children: JSX.Element }): JSX.Element {
  const page = PageShown();
  return <PageShown.Provider value={() => page() && props.shown()}>{props.children}</PageShown.Provider>;
}

/** A screen the sessions page keeps (SessionPages): whether it is kept hidden, and its way out of the page. */
export interface KeptScreen {
  hidden: () => boolean;
  /** Unmounts it while hidden: showing its session again builds it anew. */
  leave: () => void;
}
const KeptScreenContext = context<KeptScreen | null>(null);

/** The kept screen this one is (a session screen outside a phone), else null. */
export function useKeptScreen(): KeptScreen | null {
  return KeptScreenContext();
}

/** Route kinds that open over the page below them, which stays mounted under them until they close. */
const OVER_KINDS: ReadonlySet<RouteKind> = new Set(["settings"]);

/**
 * The routes whose pages are mounted, bottom to top: the current route, and under a run of routes that open over
 * a page (Settings), the page they opened over. An entry equal to the one below it (closing Settings replaces it
 * with the session it opened over) is that entry's page.
 */
function mountedRoutes(list: readonly Route[]): Route[] {
  let start = list.length - 1;
  while (start > 0 && (OVER_KINDS.has(list[start]!.kind) || sameRoute(list[start - 1]!, list[start]!))) start--;
  const out: Route[] = [];
  for (let i = start; i < list.length; i++) {
    const entry = list[i]!;
    const below = out[out.length - 1];
    if (below && sameRoute(below, entry)) continue;
    out.push(entry);
  }
  return out;
}

/**
 * How many session screens stay mounted outside a phone: the one showing and the one shown just before it, hidden.
 * Going back to it only shows it again, as it was left; it goes as another opens. A third takes 14 to 29 MB after a
 * round of long chats, and spares its chat 50 ms.
 */
const KEPT_SESSION_SCREENS = 2;

/** The one page all session routes share outside a phone, so a switch between sessions keeps it (SessionPages). */
const SESSIONS_PAGE: RouteOf<"session"> = { kind: "session", hostId: "", sessionId: "" };

/**
 * The one page all Board routes share, so opening or closing an item (a route of its own) keeps the Board's list
 * mounted, scrolled where it was. Its screen reads the mounted Board route as it changes (BoardPage).
 */
const BOARD_PAGE: RouteOf<"board"> = { kind: "board" };

/** The pages to mount: a session route is the shared sessions page outside a phone, a Board route the Board page. */
function pageRoutes(list: readonly Route[]): Route[] {
  const compact = isCompact();
  return mountedRoutes(list).map((r) => (r.kind === "board" ? BOARD_PAGE : !compact && r.kind === "session" ? SESSIONS_PAGE : r));
}

/** The Board's page: its screen, given the mounted Board route as it changes rather than one route for good. */
function BoardPage(): JSX.Element {
  const current = computed(() => mountedRoutes(history()).find((r): r is RouteOf<"board"> => r.kind === "board") ?? BOARD_PAGE);
  return (
    <If when={screenFor("board")}>
      {(component) =>
        untracked(() =>
          component()({
            get route() {
              return current();
            },
          }),
        )
      }
    </If>
  );
}

/**
 * The sessions page: the screen of the mounted session route, and up to KEPT_SESSION_SCREENS - 1 screens shown
 * before it, kept mounted and hidden (`display: none`). A hidden one is a page that doesn't show (usePageShown), as
 * one under Settings: its keys stand down and its transcript keeps what it showed. Shown again on the Mac, its composer
 * takes the focus, as a new screen's does; on touch it doesn't (no keyboard).
 */
function SessionPages(props: { shown: () => boolean }): JSX.Element {
  const current = computed(() => mountedRoutes(history()).find((r): r is RouteOf<"session"> => r.kind === "session") ?? null);
  const kept = signal<readonly RouteOf<"session">[]>([]);
  let recent: string[] = [];
  effect(() => {
    const next = current();
    if (!next) return;
    untracked(() => {
      const key = routeKey(next);
      recent = [key, ...recent.filter((k) => k !== key)].slice(0, KEPT_SESSION_SCREENS);
      const list = kept();
      if (list.some((r) => routeKey(r) === key)) {
        if (list.length > 1 && isDesktop && !isCompact()) runAction("message-input.focus", { source: "api" });
        return;
      }
      kept.set([...list.filter((r) => recent.includes(routeKey(r))), next]);
    });
  });
  return (
    <Each of={kept()} key={routeKey}>
      {(entry) => {
        const r = untracked(entry);
        const showing = () => current() !== null && sameRoute(current()!, r);
        const shown = () => props.shown() && showing();
        const key = routeKey(r);
        const leave = () =>
          queueMicrotask(() => {
            if (untracked(showing)) return;
            recent = recent.filter((k) => k !== key);
            kept.set(untracked(kept).filter((k) => routeKey(k) !== key));
          });
        return (
          <View class="min-h-0 flex-1" style={showing() ? undefined : { display: "none" }}>
            <PageShown.Provider value={shown}>
              <KeptScreenContext.Provider value={{ hidden: () => !showing(), leave }}>
                <PaneFocusGate shown={shown}>{screen(r)}</PaneFocusGate>
              </KeptScreenContext.Provider>
            </PageShown.Provider>
          </View>
        );
      }}
    </Each>
  );
}

/** The screen of route `r`: the one registered for its kind, made again only when that registration changes. */
function screen(r: Route): JSX.Element {
  // Read the registry reactively: Trustme's runtime (and its Dashboard screen) registers after the first frame.
  return (
    <If when={screenFor(r.kind)}>
      {(component) => untracked(() => component()({ route: r }))}
    </If>
  );
}

/**
 * The main column: a page for the current route, and the page a Settings run opened over kept mounted beneath it
 * (NavStack), so closing Settings shows that page as it was. No transition, no header, and no native back: the
 * router owns going back (Android's Back listeners, the shortcuts). On Android a lone page has nothing to pop, so it
 * does not prevent back: a page that does keeps a Back callback in the window, and with one the system plays no
 * back-to-home animation at the root.
 */
export function MainSlot(): JSX.Element {
  const pages = createNavStack<Route>(untracked(() => pageRoutes(history())));
  effect(() => {
    const next = pageRoutes(history());
    untracked(() => pages.setRoutes(next));
  });
  const top = () => {
    const list = pages.routes();
    return list[list.length - 1];
  };
  return (
    <View class="min-h-0 flex-1" testID={`route-${route().kind}`}>
      <NavStack state={pages} style={{ flex: 1 }}>
        {(r) => {
          const shown = () => top() === r;
          return (
            <NavPage headerVisible={false} animation="none" popOnBack={isAndroid && pages.routes().length < 2} popOnSwipe={false} contentBackground={false}>
              {/* Built inside the providers, so the screen's keys and registrations read whether its page shows. */}
              <PageShown.Provider value={shown}>
                <PaneFocusGate shown={shown}>{r === SESSIONS_PAGE ? <SessionPages shown={shown} /> : r === BOARD_PAGE ? <BoardPage /> : screen(r)}</PaneFocusGate>
              </PageShown.Provider>
            </NavPage>
          );
        }}
      </NavStack>
    </View>
  );
}
