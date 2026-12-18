// The appearance store: the user's appearance settings, persisted in NSH Storage under
// `@hoorse:app-settings`, applied with `setTheme`.

import { batch, colorScheme, computed, platform, setColorScheme, setTheme, signal, Storage, untracked } from "nsh";
import { isNative } from "../../app/platform/form-factor";
import { bindWeightOffset, CODE_WEIGHT_BASE, type CodeWeightName, codeWeightValue } from "../design/weights";
import {
  APP_SETTINGS_KEY,
  APPEARANCE_SETTING_KEYS,
  type AppearanceSettings,
  CODE_FONT_CHOICES,
  DEFAULT_APPEARANCE_SETTINGS,
  DEFAULT_FONT_ID,
  type FontChoice,
  isNewerTypeScaleMarker,
  oldDefaultSizeKeys,
  parseAppearanceSettings,
  type SizeInput,
  staleAppearanceKeys,
  TYPE_SCALE_KEY,
  TYPE_SCALE_VERSION,
  UI_FONT_CHOICES,
} from "./settings";
import { BUNDLED_FONTS_SUPPORTED, bundledFontRegistry, registerBundledFont } from "./bundled-fonts";
import { buildNshTheme, type FontSizes, lineHeightOf, scaleFontSize, scaleWorkFontSize, themeScheme, type UiStep, type WorkFontSizes } from "./theme";
import {
  DEFAULT_CODE_FONT_LABEL,
  DEFAULT_MONO_FONT_STACK,
  NO_LIGATURES,
  DEFAULT_UI_FONT_LABEL,
  DEFAULT_UI_FONT_STACK,
  bundledFace,
  candidateFor,
  drawableFace,
  familiesToProbe,
  fontMenuOptions,
  parseFontStack,
  type ResolvedFont,
  resolveFontStack,
} from "./fonts";

/** What this device is used with: it picks the type ladder and the starting sizes (the phone frame's on a touch screen). */
const SIZE_INPUT: SizeInput = isNative ? "touch" : "pointer";
/** What this device starts with and falls back to. */
const DEFAULTS = DEFAULT_APPEARANCE_SETTINGS[SIZE_INPUT];
const settings = signal<AppearanceSettings>(DEFAULTS);
/** The saved Font weight step alone (tracked): its own computed lets one change re-run only weight readers, not every settings read. */
const textWeightOffset = computed(() => settings().textWeightOffset);
// The weights module reads that one bound value; code readers never call it.
bindWeightOffset(textWeightOffset);
const loaded = signal(false);
const applied = signal(false);
/** Families the probe has measured: name → installed. */
const installedFamilies = signal<Record<string, boolean>>({});
/** Families waiting for the probe canvas. */
const pendingFamilies = signal<string[]>([]);
let started = false;

/** The current appearance settings (tracked). */
export const appearanceSettings = (): AppearanceSettings => settings();

/** The size steps now (tracked): this device's ladder at the saved sizes (`scaleFontSize`). */
export const fontSizes = computed<FontSizes>(() => {
  const s = settings();
  return scaleFontSize(s.uiBaseFontSize, s.contentFontSize, s.codeFontSize, SIZE_INPUT);
});

/** The Work card's steps now (tracked): this device's ladder at the saved Work card size (`scaleWorkFontSize`). */
export const workFontSizes = computed<WorkFontSizes>(() => scaleWorkFontSize(settings().workFontSize, SIZE_INPUT));

/**
 * The saved Work column width (tracked), a computed of its own: the Work column reads one bound value, so a change re-lays
 * out the column alone. It is not in the theme's key (`applyNow`): no token carries it.
 */
export const workWidth = computed(() => settings().workWidth);

/** A UI step's line height now, in points (tracked): `lineHeightOf` its size at `ui` (1.4) or `tight` (1.25). */
export function stepLineHeight(step: UiStep, ratio: "ui" | "tight" = "ui"): number {
  return lineHeightOf(fontSizes()[step], ratio);
}

/** `scaleFontSize` for this device's ladder (the pure one takes the input; callers that scale their own sizes don't). */
export function scaleDeviceFontSize(uiBaseSize: number, contentSize: number, codeSize: number): FontSizes {
  return scaleFontSize(uiBaseSize, contentSize, codeSize, SIZE_INPUT);
}

/** True once the stored settings were read and the theme applied: mount screens after it. */
export const appearanceReady = (): boolean => applied();

function isInstalled(family: string): boolean {
  return installedFamilies()[family] === true;
}

/** The listed font the id names; none on iOS, where the platform bundles no font (a saved choice there reads as System). */
const choiceFor = <T extends FontChoice>(choices: readonly T[], id: string): T | undefined =>
  BUNDLED_FONTS_SUPPORTED ? choices.find((c) => c.id === id) : undefined;
/** The fonts a menu lists: none on iOS, where the platform bundles no font, so the menu has only Default (System) and its row is hidden. */
const listedFonts = (choices: readonly FontChoice[]): readonly FontChoice[] => (BUNDLED_FONTS_SUPPORTED ? choices : []);
/** The listed Interface font the saved id names (tracked): bundled, registered before mount or on demand. */
const uiChoice = computed(() => choiceFor(UI_FONT_CHOICES, settings().uiFont));
/** The listed Code font the saved id names (tracked): bundled, registered before mount or on demand. */
const codeChoice = computed(() => choiceFor(CODE_FONT_CHOICES, settings().codeFont));

/** The Interface font the menu shows: the saved bundled choice, else Default (tracked). */
export const uiFontChoice = computed<string>(() => uiChoice()?.id ?? DEFAULT_FONT_ID);
/** The Code font the menu shows: the saved bundled choice, else Default (tracked). */
export const codeFontChoice = computed<string>(() => codeChoice()?.id ?? DEFAULT_FONT_ID);

/** The Interface font menu: Default, then every listed bundled font (tracked). */
export const uiFontOptions = computed(() => fontMenuOptions(listedFonts(UI_FONT_CHOICES), DEFAULT_UI_FONT_LABEL));
/** The Code font menu: Default, then every listed bundled font (tracked). */
export const codeFontOptions = computed(() => fontMenuOptions(listedFonts(CODE_FONT_CHOICES), DEFAULT_CODE_FONT_LABEL));

/** The UI face the theme uses (`font-sans`): the chosen bundled Interface font, or the default's stack. */
export const uiFont = computed<ResolvedFont>(() => {
  const choice = uiChoice();
  if (!choice) return resolveFontStack(DEFAULT_UI_FONT_STACK, isInstalled);
  const family = bundledFontRegistry()[choice.id];
  return family ? { family } : bundledFace(choice);
});

/**
 * The code face (`font-mono`): the chosen bundled Code font, or the default stack (SF Mono where it is installed,
 * else Menlo, as the desktop convention, at the regular weight; the mockup's mono is 400 everywhere). On macOS SF Mono
 * is the system's (`ui-monospace`), which NSH draws at every weight (`drawableFace`); `weight` is the face's, set only
 * by a stack that names one (`SFMono-SemiBold` is 600).
 */
export const monoFont = computed<ResolvedFont>(() => {
  const choice = codeChoice();
  const family = choice ? bundledFontRegistry()[choice.id] : undefined;
  const face = choice ? (family ? { family } : bundledFace(choice)) : resolveFontStack(DEFAULT_MONO_FONT_STACK, isInstalled, { family: "monospace" });
  return drawableFace(face, platform.os);
});

/**
 * The code look as a text style: the code family and its face's weight (the regular 400 for the default
 * `SFMono-Regular`; 600 where a stack names `SFMono-SemiBold`). Tracked: read it in JSX.
 */
export function codeFontStyle(): { fontFamily: string; fontWeight: `${number}`; fontFeatureSettings: string } {
  const font = monoFont();
  return { fontFamily: font.family, fontWeight: `${codeWeightValue(font.weight ?? CODE_WEIGHT_BASE.normal)}`, fontFeatureSettings: NO_LIGATURES };
}

/**
 * The weight code text draws at: the code face's (none for the default stack's regular SF Mono and Menlo), or the one
 * asked for when it is heavier, so mono text is the regular 400 unless a role asks for bold (600); NSH needs
 * the weight as a style. `undefined` when the face has none and nothing is asked. Tracked: read it in JSX.
 */
export function codeFontWeight(requested?: CodeWeightName): `${number}` | undefined {
  const face = monoFont().weight;
  const asked = requested === undefined ? undefined : CODE_WEIGHT_BASE[requested];
  const weight = face === undefined ? asked : asked === undefined ? face : Math.max(face, asked);
  return weight === undefined ? undefined : `${codeWeightValue(weight)}`;
}

/** Whether the stack's choice is settled: some family is installed or a generic entry is reached. */
function stackSettled(stack: string): boolean {
  const known = installedFamilies();
  for (const name of parseFontStack(stack)) {
    const c = candidateFor(name);
    if (c.generic) return true;
    if (!(c.family in known)) return false;
    if (known[c.family]) return true;
  }
  return true;
}

/** Queues the families the probe has not measured yet. */
function requestFamilies(families: string[]) {
  const known = installedFamilies();
  const pending = new Set(pendingFamilies());
  for (const family of families) if (!(family in known)) pending.add(family);
  if (pending.size !== pendingFamilies().length) pendingFamilies.set([...pending]);
}

/**
 * Asks the probe for the next family of each stack that is not settled: the pick only needs the
 * families up to the first installed one.
 */
function requestProbe(stacks: string[]) {
  const known = installedFamilies();
  requestFamilies(
    stacks.flatMap((stack) => {
      const next = familiesToProbe(stack).find((f) => !(f in known));
      return next && !stackSettled(stack) ? [next] : [];
    }),
  );
}

/** The probe canvas reports what it measured (internal: `FontProbe`). */
export function reportProbe(results: Record<string, boolean>) {
  batch(() => {
    installedFamilies.set({ ...installedFamilies(), ...results });
    pendingFamilies.set(pendingFamilies().filter((f) => !(f in results)));
  });
  applyNow();
}

/** Families the probe canvas should measure now (internal: `FontProbe`). */
export const familiesPending = (): string[] => pendingFamilies();

/** The stacks still needing the probe before they apply: a default the saved settings use (the bundled choices need none). */
function stacksInUse(s: AppearanceSettings): string[] {
  const stacks: string[] = [];
  if (!choiceFor(UI_FONT_CHOICES, s.uiFont)) stacks.push(DEFAULT_UI_FONT_STACK);
  if (!choiceFor(CODE_FONT_CHOICES, s.codeFont)) stacks.push(DEFAULT_MONO_FONT_STACK);
  return stacks;
}

/** The bundled choice ids the settings select (System/Default selects none). */
export function selectedBundledFontIds(s: AppearanceSettings): string[] {
  const ids: string[] = [];
  const ui = choiceFor(UI_FONT_CHOICES, s.uiFont);
  if (ui) ids.push(ui.id);
  const code = choiceFor(CODE_FONT_CHOICES, s.codeFont);
  if (code && !ids.includes(code.id)) ids.push(code.id);
  return ids;
}

/** Registers the selected bundled fonts that are not registered yet; system choices register nothing. */
async function ensureSelectedFonts(s: AppearanceSettings): Promise<void> {
  const missing = selectedBundledFontIds(s).filter((id) => !(id in bundledFontRegistry()));
  if (missing.length === 0) return;
  await Promise.all(missing.map((id) => registerBundledFont(id)));
}

/** What the theme was last built from: the same settings and faces keep the theme as it is. */
let appliedKey = "";

function applyNow() {
  if (!loaded()) return;
  const s = settings();
  if (selectedBundledFontIds(s).some((id) => !(id in bundledFontRegistry()))) {
    void ensureSelectedFonts(s).then(() => applyNow());
    return;
  }
  const stacks = stacksInUse(s);
  if (!stacks.every(stackSettled)) {
    requestProbe(stacks);
    return;
  }
  const uiFamily = uiFont().family;
  const monoFamily = monoFont().family;
  // The theme reads these settings only: a Font weight change reapplies weights without rebuilding the theme.
  const key = JSON.stringify([s.theme, s.uiFont, s.codeFont, s.uiBaseFontSize, s.contentFontSize, s.codeFontSize, s.workFontSize, s.chatWidth, uiFamily, monoFamily]);
  if (key !== appliedKey) {
    appliedKey = key;
    // nsh.json says dark, and every Hoorse preset is: only a light theme (Trustme's) moves the scheme, and back.
    const scheme = themeScheme(s.theme);
    if (untracked(colorScheme) !== scheme) setColorScheme(scheme);
    setTheme(buildNshTheme({ settings: s, uiFamily, monoFamily, sizeInput: SIZE_INPUT }));
  }
  if (!applied()) applied.set(true);
}

async function readTypeScaleMarker(): Promise<string | null> {
  try {
    return await Storage.getItem(TYPE_SCALE_KEY);
  } catch {
    return null;
  }
}

/** The stored settings object; corrupt is true when the value exists but cannot be read as an object (rewritten on load). */
async function readStored(): Promise<{ stored: Record<string, unknown>; corrupt: boolean }> {
  let raw: string | null;
  try {
    raw = await Storage.getItem(APP_SETTINGS_KEY);
  } catch {
    return { stored: {}, corrupt: false };
  }
  if (raw === null) return { stored: {}, corrupt: false };
  try {
    const parsed: unknown = JSON.parse(raw);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return { stored: parsed as Record<string, unknown>, corrupt: false };
  } catch {
    // Fall through: repaired on load.
  }
  return { stored: {}, corrupt: true };
}

let writeChain: Promise<void> = Promise.resolve();

/** Writes the appearance keys into the stored settings object, keeping every other key as it is. */
function persist(next: AppearanceSettings) {
  writeChain = writeChain.then(async () => {
    const { stored } = await readStored();
    for (const key of APPEARANCE_SETTING_KEYS) stored[key] = next[key];
    try {
      await Storage.setItem(APP_SETTINGS_KEY, JSON.stringify(stored));
    } catch {
      // A failed save keeps the applied look; the next change saves again.
    }
  });
}

/**
 * Registers the bundled fonts the saved settings select before the root mounts (App.tsx awaits it), so the
 * first frame already draws in the chosen family. System/Default registers nothing.
 */
export async function prepareBundledFonts(): Promise<void> {
  const { stored } = await readStored();
  await ensureSelectedFonts(parseAppearanceSettings(stored, DEFAULTS));
}

/**
 * Reads the saved appearance and applies it. Idempotent; `AppearanceProvider` calls it.
 * Resolves once the stored settings are read and the chosen bundled fonts are registered.
 */
export async function startAppearance(): Promise<void> {
  if (started) return;
  started = true;
  const { stored, corrupt } = await readStored();
  const marker = await readTypeScaleMarker();
  const newer = isNewerTypeScaleMarker(marker);
  const migrated = marker === TYPE_SCALE_VERSION;
  // A newer build's blob is left exactly as it is: no size migration, no retired-key cleanup and no marker rewrite.
  // Otherwise: the retired keys, and once (until the marker is saved) the sizes that are only the old defaults.
  const drop = newer ? [] : [...staleAppearanceKeys(stored), ...(migrated ? [] : oldDefaultSizeKeys(stored, SIZE_INPUT, marker))];
  const writeSettings = !newer && (drop.length > 0 || corrupt);
  const writeMarker = !newer && !migrated;
  if (writeSettings || writeMarker) {
    if (writeSettings) for (const key of drop) delete stored[key];
    // Behind the other saves, so a change made meanwhile is written after the clear.
    writeChain = writeChain.then(async () => {
      try {
        if (writeSettings) await Storage.setItem(APP_SETTINGS_KEY, JSON.stringify(stored));
        if (writeMarker) await Storage.setItem(TYPE_SCALE_KEY, TYPE_SCALE_VERSION);
      } catch {
        // The next load clears it again.
      }
    });
  }
  const next = parseAppearanceSettings(stored, DEFAULTS);
  await ensureSelectedFonts(next);
  batch(() => {
    settings.set(next);
    loaded.set(true);
  });
  applyNow();
  Storage.on("change", async () => {
    const fresh = parseAppearanceSettings((await readStored()).stored, DEFAULTS);
    const current = settings();
    // sidebarNavItems parses to a fresh array each read, so it compares by value; the rest are primitives.
    if (APPEARANCE_SETTING_KEYS.some((k) => JSON.stringify(fresh[k]) !== JSON.stringify(current[k]))) {
      settings.set(fresh);
      applyNow();
    }
  });
}

/** Changes appearance settings: applied at once, saved behind (`updateSettings`). Values are clamped. */
export function updateAppearance(
  updates: Partial<AppearanceSettings> | ((current: AppearanceSettings) => Partial<AppearanceSettings>),
): void {
  const current = settings();
  const patch = typeof updates === "function" ? updates(current) : updates;
  const next = parseAppearanceSettings({ ...current, ...patch }, DEFAULTS);
  settings.set(next);
  applyNow();
  persist(next);
}