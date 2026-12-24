import { colorScheme, computed, effect, Image, signal, View } from "nsh";
import { RADIUS } from "../design/radius";
import { svgDataUriForScheme } from "../svg-color-scheme";
import { DEFAULT_IDENTITY_COLOR_NAMES, type IdentityColorName } from "../tokens";
import { UiText } from "../text";

function hashIdentityKey(key: string): number {
  let hash = 0;
  for (const character of key) hash = (hash * 31 + character.charCodeAt(0)) >>> 0;
  return hash;
}

/** The identity color an unpicked key gets: the original ten colours (the 14 added ones are picked only). */
export function deriveIdentityColorName(key: string): IdentityColorName {
  return DEFAULT_IDENTITY_COLOR_NAMES[hashIdentityKey(key) % DEFAULT_IDENTITY_COLOR_NAMES.length];
}

/** Corner radius of a generated icon: a quarter of its box, rounded and capped at the container radius (`projectIconRadius`). */
export function projectIconRadius(size: number): number {
  return Math.min(RADIUS.container, Math.round(size * 0.25));
}

/**
 * The generated initial's point size for an icon of `size` points: `size × 0.5 + 2.5`, never under 12 (the type
 * floor), not rounded to whole points. Gives 13.5 on the 22 pt desktop sidebar badge, 15.5 on the 26 pt phone one, 12 on
 * 16 pt tiles and 22.5 on the 40 pt edit preview. Every surface sizes its initial from the tile alone.
 */
export function projectIconTextSize(size: number): number {
  return Math.max(12, size * 0.5 + 2.5);
}

/**
 * Prefetches each icon source once: the sidebar may draw one project's image on many rows (pinned, a status group,
 * the drawer), and NSH decodes and caches `Image` sources natively, so one successful prefetch serves every row.
 * A failed load is forgotten so a retry can try again; the cache keeps a small LRU of sources so old images
 * cannot accumulate for the app's lifetime.
 */
export function createProjectIconPrefetcher(load: (src: string) => Promise<void>, limit = 32) {
  const max = Math.max(1, limit);
  const loads = new Map<string, Promise<void>>();
  return (src: string): Promise<void> => {
    const known = loads.get(src);
    if (known) {
      loads.delete(src);
      loads.set(src, known);
      return known;
    }
    const pending = load(src).catch(() => {
      if (loads.get(src) === pending) loads.delete(src);
    });
    loads.set(src, pending);
    while (loads.size > max) {
      const oldest = loads.keys().next().value as string | undefined;
      if (oldest === undefined) break;
      loads.delete(oldest);
    }
    return pending;
  };
}

const prefetchProjectIcon = createProjectIconPrefetcher((src) => Image.prefetch(src));

export interface ProjectIconProps {
  /** The initial on the generated square. */
  initial: string;
  /** The key the color derives from (`projectIdentityKey(projectName)`, core/model/projects.ts). */
  identityKey: string;
  /** A stored colour (the host palette name; `projectColorName(project.icon.color)`), else the key's Default. */
  color?: IdentityColorName;
  size: number;
  /**
   * A picked or detected icon (data URI or URL): fills the same rounded square, centre-cropped, with no
   * initial. An SVG's `@media (prefers-color-scheme)` rules are applied for the app's appearance first
   * (NSH's SVG renderer skips `@media`).
   */
  iconDataUri?: string | null;
}

/**
 * A project's icon: its picked or detected image filling a rounded square, or a solid square
 * in its identity color's light tone (`identity-fg-*`) with radius `round(size × 0.25)` and a semibold initial in
 * the side surface's color, at `projectIconTextSize(size)`.
 */
export function ProjectIcon(props: ProjectIconProps) {
  const color = () => props.color ?? deriveIdentityColorName(props.identityKey);
  // Reactive source: a new picked image or a system colour-scheme switch recomputes it (and prefetches it).
  const source = computed(() => {
    const uri = props.iconDataUri;
    return typeof uri === "string" && uri.length > 0 ? svgDataUriForScheme(uri, colorScheme()) : null;
  });
  effect(() => {
    const uri = source();
    if (uri) void prefetchProjectIcon(uri);
  });
  // The source that did not load (a web address offline or gone): the initial shows in its place.
  const failed = signal<string | null>(null);
  return (
    <If
      when={source() === failed() ? null : source()}
      else={
        <View
          testID="project-icon-fallback"
          class={`items-center justify-center bg-identity-fg-${color()}`}
          style={{ width: props.size, height: props.size, borderRadius: projectIconRadius(props.size) }}
        >
          <UiText color="surface-sidebar" weight="semibold" style={{ fontSize: projectIconTextSize(props.size) }}>
            {props.initial}
          </UiText>
        </View>
      }
    >
      {(src) => (
        <View class="overflow-hidden" style={{ width: props.size, height: props.size, borderRadius: projectIconRadius(props.size) }} testID="project-icon-image">
          <Image src={src()} onError={() => failed.set(source())} testID="project-icon-source" style={{ width: props.size, height: props.size, objectFit: "cover" }} />
        </View>
      )}
    </If>
  );
}
