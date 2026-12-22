// The action registry: every command the app can run, its title, its default macOS shortcut, when
// it applies and what it does. Keyboard shortcuts (NSH keymap), the application menu and the
// Command Center all run actions by id. Defaults come from ./defaults.ts.
import type { Bounds, Point, ViewRef } from "nsh";
import { cleanup, computed, keymap, signal, untracked, type JSX } from "nsh";
import {
  CHORD_TIMEOUT_MS,
  DEFAULT_ACTIONS,
  type FocusScope,
  type ShortcutCondition,
  type ShortcutSectionId,
} from "./defaults";
import { overlayAllowsShortcut } from "../input/overlay-keys";
import { usePageShown } from "../navigation/screens";

export interface ActionContext {
  /** What ran it. */
  source: "keyboard" | "menu" | "palette" | "button" | "api";
  /** The keystroke that fired it (keyboard), as bound: `"mod+3"`. */
  keystroke?: string;
  /**
   * The control that ran it, as an `Overlay`'s `anchor` (a view ref, which the overlay follows,
   * or a point or box in the root view): a button passes it so the action opens a popover against it
   * (`hosts.open` from the sidebar's Hosts button). Absent from the keyboard, the menu and the palette.
   */
  anchor?: ActionAnchor;
}

/** What an action's popover is placed against (`OverlayProps["anchor"]`). */
export type ActionAnchor = ViewRef | Point | Bounds;

export interface ActionSpec {
  /**
   * The action's id (`"session.new"`). Registering an id again adds a registration, and one of them runs
   * (`priority`): the highest-priority one that applies now, newest among equals. `action(id)` reads that one.
   */
  id: string;
  /** Shown in menus, the Command Center and the help dialog. Default: DEFAULT_ACTIONS[id].title. */
  title?: string;
  /** Help dialog section. Default: DEFAULT_ACTIONS[id].section. */
  section?: ShortcutSectionId;
  /** Keystrokes; `null` for none. Default: DEFAULT_ACTIONS[id].keys. */
  shortcut?: readonly string[] | null;
  /**
   * Whether it applies now (reactive; default always). Combined with the default's condition
   * (Command Center closed, focus scope…). A shortcut whose actions do not apply lets its key through.
   */
  when?: () => boolean;
  /**
   * Why it cannot run now (reactive), or null when nothing stops it: shown where the action is offered but
   * off (the side panel's "+" menu under New Side chat). A reason also turns
   * the action off, so `enabled()` is false while it is not null; `when` is for conditions with no
   * message to show.
   */
  reason?: () => string | null;
  /** Override the keymap's text-input rule (default: derived from the condition's focus scopes). */
  keyWhen?: "always" | "notEditing";
  repeat?: boolean;
  /**
   * Dispatch priority between registrations of the same id (default 0): the highest-priority
   * registration that applies now runs, newest among equals. Used where the same action exists in two panes (the main chat's ⌘E at 100, a
   * panel session's at 200 while its pane is interactive).
   */
  priority?: number;
  run: (context: ActionContext) => void;
}

export interface Action {
  readonly id: string;
  readonly title: string;
  readonly section: ShortcutSectionId | null;
  /** Its keystrokes: the registration's, else the default's. Shortcuts can't be rebound. */
  readonly shortcut: readonly string[];
  readonly keyWhen: "always" | "notEditing" | undefined;
  readonly repeat: boolean;
  /** Dispatch priority between registrations of this id (see ActionSpec.priority). */
  readonly priority: number;
  /** Reactive. */
  enabled(): boolean;
  /** Why it cannot run now (the registration's `reason`), or null; reactive. */
  reason(): string | null;
  run(context: ActionContext): void;
}

// ── Keyboard context ────────────────────────────────────────────────────────────────────────────

// One hold per focused input, in focus order. The newest one's scope applies, so it does not matter whether the next
// input's focus arrives before or after the last one's blur.
const focusHolds = signal<readonly { scope: FocusScope }[]>([]);
const commandCenterOpenSignal = signal(false);
const backgroundCommandSignal = signal(false);

/** Where the keyboard focus is, as its inputs report it (`focusScopeHold`). */
export const focusScope = computed<FocusScope>(() => focusHolds().at(-1)?.scope ?? "other");

/**
 * An input's hold on the keyboard's scope: call `focus` and `blur` from the input's own events. Call it in a
 * component body, so an input that goes while focused lets go too.
 */
export function focusScopeHold(scope: FocusScope): { focus(): void; blur(): void } {
  let held: { scope: FocusScope } | undefined;
  const blur = () => {
    const gone = held;
    if (!gone) return;
    held = undefined;
    focusHolds.update((holds) => holds.filter((each) => each !== gone));
  };
  cleanup(blur);
  return {
    focus: () => {
      blur();
      const next = (held = { scope });
      focusHolds.update((holds) => [...holds, next]);
    },
    blur,
  };
}
export const setCommandCenterOpen = (open: boolean): void => commandCenterOpenSignal.set(open);
/** A foreground command can be moved to the background (the timeline feature sets it). */
export const setBackgroundCommandAvailable = (available: boolean): void => backgroundCommandSignal.set(available);

export function conditionHolds(condition: ShortcutCondition | undefined): boolean {
  if (!condition) return true;
  if (condition.commandCenter === false && commandCenterOpenSignal()) return false;
  if (condition.backgroundCommand && !backgroundCommandSignal()) return false;
  if (condition.focusScope !== undefined) {
    const scopes = typeof condition.focusScope === "string" ? [condition.focusScope] : condition.focusScope;
    if (!scopes.includes(focusScope())) return false;
  }
  return true;
}

/** The keymap's text-input rule for a condition. */
function keyWhenFor(condition: ShortcutCondition | undefined): "always" | "notEditing" | undefined {
  const scope = condition?.focusScope;
  if (scope === undefined) return undefined;
  const scopes = typeof scope === "string" ? [scope] : scope;
  if (scopes.some((s) => s === "message-input" || s === "editable")) return "always";
  return "notEditing";
}

// ── Registry ────────────────────────────────────────────────────────────────────────────────────

interface Entry {
  token: number;
  action: Action;
}

const stacks = signal<ReadonlyMap<string, readonly Entry[]>>(new Map());
let nextToken = 1;

function makeAction(spec: ActionSpec, shown: () => boolean): Action {
  const defaults = DEFAULT_ACTIONS[spec.id];
  const condition = defaults?.condition;
  const when = spec.when;
  const reason = spec.reason;
  const base = spec.shortcut === null ? [] : (spec.shortcut ?? defaults?.keys ?? []);
  return {
    id: spec.id,
    title: spec.title ?? defaults?.title ?? spec.id,
    section: spec.section ?? defaults?.section ?? null,
    shortcut: base,
    keyWhen: spec.keyWhen ?? keyWhenFor(condition),
    repeat: spec.repeat ?? defaults?.repeat ?? false,
    priority: spec.priority ?? 0,
    enabled: () => shown() && conditionHolds(condition) && (when ? when() : true) && (reason ? reason() === null : true),
    reason: () => (reason ? reason() : null),
    run: (context) => spec.run(context),
  };
}

/** Adds an action; returns a function that removes this registration (the previous one comes back). */
export function registerAction(spec: ActionSpec): () => void {
  const token = nextToken++;
  // A page covered by another (Settings over a session) keeps its registrations, which apply again when it shows.
  const entry: Entry = { token, action: makeAction(spec, usePageShown()) };
  const next = new Map(stacks());
  next.set(spec.id, [...(next.get(spec.id) ?? []), entry]);
  stacks.set(next);
  return () => {
    const current = new Map(stacks());
    const list = (current.get(spec.id) ?? []).filter((e) => e.token !== token);
    if (list.length) current.set(spec.id, list);
    else current.delete(spec.id);
    stacks.set(current);
  };
}

/** Registers several actions; returns one function that removes them all. */
export function registerActions(specs: readonly ActionSpec[]): () => void {
  const offs = specs.map(registerAction);
  return () => offs.forEach((off) => off());
}

/**
 * The registration of an id that stands for it: the one that runs now (bestEntry), else the newest, so a
 * disabled action still reads its title, shortcut and reason where it is offered but off.
 */
function standingEntry(list: readonly Entry[]): Entry {
  return bestEntry(list) ?? list[list.length - 1]!;
}

/** Every registered action (the registration that stands for each id, see `action`), reactive. */
export const actions = computed<readonly Action[]>(() => [...stacks().values()].map((list) => standingEntry(list).action));

/**
 * The action with `id`, reactive: the registration that runs now when one applies (the same one `runAction`
 * runs, so a menu shows what Enter would do), else the newest, whose `enabled()` and `reason()` say why not.
 */
export function action(id: string): Action | undefined {
  const list = stacks().get(id);
  return list ? standingEntry(list).action : undefined;
}

/**
 * The registration of one id that runs now: the highest-priority one that applies, newest among
 * equals. undefined when none applies.
 */
function bestEntry(list: readonly Entry[]): Entry | undefined {
  let best: Entry | undefined;
  for (const entry of list) {
    if (!entry.action.enabled()) continue;
    if (
      !best ||
      entry.action.priority > best.action.priority ||
      (entry.action.priority === best.action.priority && entry.token > best.token)
    )
      best = entry;
  }
  return best;
}

/** The action that runs for each id now (bestEntry over every stack), reactive. */
const resolvedActions = computed<readonly Action[]>(() => {
  const out: Action[] = [];
  for (const list of stacks().values()) {
    const best = bestEntry(list);
    if (best) out.push(best.action);
  }
  return out;
});

/** Runs `id` when a registration of it applies now. Returns whether it ran. */
export function runAction(id: string, context: ActionContext = { source: "api" }): boolean {
  const list = stacks().get(id);
  const best = list ? bestEntry(list) : undefined;
  if (!best) return false;
  best.action.run(context);
  return true;
}

/** The keystrokes of `id` (registered, else the default), reactive. */
export function shortcutOf(id: string): readonly string[] {
  return action(id)?.shortcut ?? DEFAULT_ACTIONS[id]?.keys ?? [];
}

// ── Keymap binding ──────────────────────────────────────────────────────────────────────────────

interface StrokeGroup {
  singles: Action[];
  /** Chords that start with the stroke. */
  firsts: Action[];
  /** Chords this stroke completes, with the stroke they wait on. */
  seconds: { action: Action; first: string; keystroke: string }[];
}

let pendingChord: { stroke: string; at: number } | null = null;
const warned = new Set<string>();

function newestEnabled(list: readonly Action[]): Action | undefined {
  for (let i = list.length - 1; i >= 0; i--) if (list[i]!.enabled()) return list[i];
  return undefined;
}

function collectGroups(list: readonly Action[]): Map<string, StrokeGroup> {
  const groups = new Map<string, StrokeGroup>();
  const group = (stroke: string) => {
    let g = groups.get(stroke);
    if (!g) {
      g = { singles: [], firsts: [], seconds: [] };
      groups.set(stroke, g);
    }
    return g;
  };
  for (const a of list) {
    for (const keystroke of a.shortcut) {
      // An open overlay owns the key (or every key, when modal): leave it to the overlay.
      if (!overlayAllowsShortcut(a.id, keystroke)) continue;
      const strokes = keystroke.trim().split(/\s+/).filter(Boolean);
      if (strokes.length === 1) group(strokes[0]!).singles.push(a);
      else if (strokes.length === 2) {
        group(strokes[0]!).firsts.push(a);
        group(strokes[1]!).seconds.push({ action: a, first: strokes[0]!, keystroke });
      }
    }
  }
  return groups;
}

const actionKeys = new WeakMap<Action, number>();
let nextActionKey = 1;
function actionKey(a: Action): number {
  let key = actionKeys.get(a);
  if (key === undefined) {
    key = nextActionKey++;
    actionKeys.set(a, key);
  }
  return key;
}

interface GroupPlan {
  stroke: string;
  /** The enabled actions on the stroke and the binding's options: equal plans bind alike. */
  signature: string;
  bind(): (() => void) | null;
}

function planGroup(stroke: string, g: StrokeGroup): GroupPlan | null {
  const singles = g.singles.filter((a) => a.enabled());
  const firsts = g.firsts.filter((a) => a.enabled());
  const seconds = g.seconds.filter((s) => s.action.enabled());
  if (!singles.length && !firsts.length && !seconds.length) return null;
  const signature = [
    singles.map((a) => `${actionKey(a)}:${a.keyWhen ?? ""}:${a.repeat}`).join(","),
    firsts.map((a) => `${actionKey(a)}:${a.keyWhen ?? ""}`).join(","),
    seconds.map((s) => `${actionKey(s.action)}:${s.action.keyWhen ?? ""}:${s.keystroke}`).join(","),
  ].join("|");
  return { stroke, signature, bind: () => bindGroup(stroke, singles, firsts, seconds) };
}

function bindGroup(
  stroke: string,
  singles: readonly Action[],
  firsts: readonly Action[],
  seconds: readonly { action: Action; first: string; keystroke: string }[],
): (() => void) | null {
  const all = [...singles, ...firsts, ...seconds.map((s) => s.action)];
  const keyWhen = all.some((a) => a.keyWhen === "always")
    ? "always"
    : all.every((a) => a.keyWhen === "notEditing")
      ? "notEditing"
      : undefined;
  const handler = (e: { keystroke: string }) => {
    const now = Date.now();
    if (pendingChord && now - pendingChord.at <= CHORD_TIMEOUT_MS) {
      const done = seconds.find((s) => s.first === pendingChord!.stroke && s.action.enabled());
      if (done) {
        pendingChord = null;
        done.action.run({ source: "keyboard", keystroke: done.keystroke });
        return;
      }
    }
    pendingChord = firsts.length ? { stroke, at: now } : null;
    const single = newestEnabled(singles);
    if (single) {
      // A binding that handles the press disarms the chord.
      pendingChord = null;
      single.run({ source: "keyboard", keystroke: e.keystroke });
    }
  };
  try {
    return keymap.bind(stroke, handler, {
      when: keyWhen,
      repeat: singles.some((a) => a.repeat),
      // Chord prefixes are shared (`chordPrefix: "share"`): the key still reaches the app.
      passThrough: singles.length === 0,
      scope: "app",
    });
  } catch (error) {
    if (!warned.has(stroke)) {
      warned.add(stroke);
      console.warn(`[actions] cannot bind "${stroke}": ${String(error)}`);
    }
    return null;
  }
}

/** One stroke's binding: made while it renders, so it goes with it (NSH keymap). */
function StrokeBinding(props: { plan: () => GroupPlan }): JSX.Element {
  untracked(() => props.plan().bind());
  return <></>;
}

/**
 * Binds every registered action's shortcut to the NSH keymap, following registrations, `when` and
 * the overlays that own keys (`claimOverlayKeys`). Render it once in the app root (App.tsx does,
 * through `<AppShellRoot>`).
 *
 * Each stroke is a keyed child, bound again only when its actions or options change. The newest
 * binding of a key wins, so re-binding every stroke on any change would put the shell's keys back
 * over a screen's or an overlay's own bindings (History's Escape, the Command Center's arrows)
 * whenever an action registered.
 */
export function ActionKeymap(): JSX.Element {
  const plans = computed<readonly GroupPlan[]>(() => {
    const out: GroupPlan[] = [];
    for (const [stroke, g] of collectGroups(resolvedActions())) {
      const plan = planGroup(stroke, g);
      if (plan) out.push(plan);
    }
    return out;
  });
  return (
    <Each of={plans() as GroupPlan[]} key={(plan) => `${plan.stroke}\u0000${plan.signature}`}>
      {(plan) => <StrokeBinding plan={plan} />}
    </Each>
  );
}