// The appearance store: the user's appearance settings, persisted in NSH Storage under
// `@hoorse:app-settings`, applied with `setTheme`.

import { batch, computed, platform, setTheme, signal, Storage, untracked } from "nsh";
import { touchPrimaryPointer } from "../../app/platform/form-factor";
import { applyWeightOffset, bindWeightOffset, CODE_WEIGHT_BASE, type CodeWeightName, fontWeightOffset, WEIGHT_BASE } from "../design/weights";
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
import { buildNshTheme, type FontSizes, lineHeightOf, scaleFontSize, type UiStep } from "./theme";
import {
  DEFAULT_CODE_FONT_LABEL,
  DEFAULT_MONO_FONT_STACK,
  DEFAULT_UI_FONT_LABEL,
  DEFAULT_UI_FONT_STACK,
  candidateFor,
  drawableFace,
  familiesToProbe,
  fontMenuOptions,
  installedChoice,
  parseFontStack,
  type ResolvedFont,
  resolveFontStack,
} from "./fonts";

/** What this device is used with: it picks the type ladder and the starting sizes (the phone frame's on a touch screen). */
const SIZE_INPUT: SizeInput = touchPrimaryPointer ? "touch" : "pointer";
/** What this device starts with and falls back to. */
const DEFAULTS = DEFAULT_APPEARANCE_SETTINGS[SIZE_INPUT];
const settings = signal<AppearanceSettings>(DEFAULTS);
// The weights module reads the saved offset through the settings signal, so a change re-runs what reads a weight.
bindWeightOffset(() => settings().fontWeightOffset);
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

/** The listed Interface font the saved id names, when it is installed here (tracked). */
const uiChoice = computed(() => installedChoice(UI_FONT_CHOICES, settings().uiFont, isInstalled));
/** The listed Code font the saved id names, when it is installed here (tracked). */
const codeChoice = computed(() => installedChoice(CODE_FONT_CHOICES, settings().codeFont, isInstalled));

/** The Interface font the menu shows: the saved choice when it is installed, else Default (tracked). */
export const uiFontChoice = computed<string>(() => uiChoice()?.id ?? DEFAULT_FONT_ID);
/** The Code font the menu shows: the saved choice when it is installed, else Default (tracked). */
export const codeFontChoice = computed<string>(() => codeChoice()?.id ?? DEFAULT_FONT_ID);

/** The Interface font menu: Default, then the listed fonts installed here (tracked). */
export const uiFontOptions = computed(() => fontMenuOptions(UI_FONT_CHOICES, DEFAULT_UI_FONT_LABEL, isInstalled));
/** The Code font menu: Default, then the listed fonts installed here (tracked). */
export const codeFontOptions = computed(() => fontMenuOptions(CODE_FONT_CHOICES, DEFAULT_CODE_FONT_LABEL, isInstalled));

/** The UI face the theme uses (`font-sans`): the chosen Interface font, or the default's stack. */
export const uiFont = computed<ResolvedFont>(() => resolveFontStack(uiChoice()?.stack ?? DEFAULT_UI_FONT_STACK, isInstalled));

/**
 * The code face (`font-mono`): SF Mono where it is installed, else Menlo, as the desktop convention, at the regular weight
 * (the mockup's mono is 400 everywhere). On macOS SF Mono is the system's (`ui-monospace`), which NSH draws at every
 * weight (`drawableFace`); `weight` is the face's, set only by a stack that names one (`SFMono-SemiBold` is 600).
 */
export const monoFont = computed<ResolvedFont>(() =>
  drawableFace(
    resolveFontStack(codeChoice()?.stack ?? DEFAULT_MONO_FONT_STACK, isInstalled, { family: "monospace" }),
    platform.os,
  ),
);

/**
 * The code look as a text style: the code family and its face's weight (none for the default
 * `SFMono-Regular`: the text's own 400; 600 where a stack names `SFMono-SemiBold`). Tracked: read it in JSX.
 */
export function codeFontStyle(): { fontFamily: string; fontWeight: `${number}` } {
  const font = monoFont();
  return { fontFamily: font.family, fontWeight: `${applyWeightOffset(font.weight ?? WEIGHT_BASE.regular, fontWeightOffset())}` };
}

/**
 * The weight code text draws at: the code face's (none for the default stack's regular SF Mono and Menlo), or the one
 * asked for when it is heavier, so mono text is the regular 400 unless a role asks for bold (550, 650); NSH needs
 * the weight as a style. `undefined` when the face has none and nothing is asked. Tracked: read it in JSX.
 */
export function codeFontWeight(requested?: CodeWeightName): `${number}` | undefined {
  const face = monoFont().weight;
  const asked = requested === undefined ? undefined : CODE_WEIGHT_BASE[requested];
  const weight = face === undefined ? asked : asked === undefined ? face : Math.max(face, asked);
  return weight === undefined ? undefined : `${applyWeightOffset(weight, fontWeightOffset())}`;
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

/** Asks the probe for every listed font's families, so the Settings menus offer the ones installed here. */
export function probeFontChoices(): void {
  requestFamilies([...UI_FONT_CHOICES, ...CODE_FONT_CHOICES].flatMap((c) => familiesToProbe(c.stack)));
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

const choiceStack = (choices: readonly FontChoice[], id: string) => choices.find((c) => c.id === id)?.stack;

/** The stacks the theme's faces may draw from: the platform's defaults and the saved choices, probed before they apply. */
function stacksInUse(s: AppearanceSettings): string[] {
  const chosen = [choiceStack(UI_FONT_CHOICES, s.uiFont), choiceStack(CODE_FONT_CHOICES, s.codeFont)];
  return [DEFAULT_UI_FONT_STACK, DEFAULT_MONO_FONT_STACK, ...chosen.filter((stack): stack is string => stack !== undefined)];
}

/** What the theme was last built from: the same settings and faces keep the theme as it is. */
let appliedKey = "";

function applyNow() {
  if (!loaded()) return;
  const s = settings();
  const stacks = stacksInUse(s);
  if (!stacks.every(stackSettled)) {
    requestProbe(stacks);
    return;
  }
  const uiFamily = uiFont().family;
  const monoFamily = monoFont().family;
  const key = JSON.stringify([s, uiFamily, monoFamily]);
  if (key !== appliedKey) {
    appliedKey = key;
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
 * Reads the saved appearance and applies it. Idempotent; `AppearanceProvider` calls it.
 * Resolves once the stored settings are read (the theme follows as soon as fonts are probed).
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
  batch(() => {
    settings.set(parseAppearanceSettings(stored, DEFAULTS));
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