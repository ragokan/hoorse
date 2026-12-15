// Missing Intl pieces in NSH. Its QuickJS has `Intl` with DateTimeFormat, NumberFormat,
// RelativeTimeFormat and ListFormat, but no Segmenter, Collator or PluralRules. A protocol module
// that builds an `Intl.Segmenter` when it loads (protocol/session-notification.ts) throws on import,
// so core installs a fallback Segmenter before importing such a module (see notifications.ts; the
// barrel imports this file first). Sorting uses `compareText` (collate.ts) instead of a Collator.
// No protocol module core imports uses PluralRules.
//
// The fallback follows UAX #29 for the cases that matter here: CR LF, combining marks, emoji
// modifiers and ZWJ sequences, flags (regional indicator pairs and tag sequences), Hangul jamo,
// and controls standing alone. Words are runs of letters, digits and marks; sentences end at
// . ! ? or a line break.

type Granularity = "grapheme" | "word" | "sentence";

export interface FallbackSegment {
  segment: string;
  index: number;
  input: string;
  isWordLike?: boolean;
}

const GRAPHEME =
  /\r\n|\p{Cc}|\p{Regional_Indicator}\p{Regional_Indicator}|\p{Extended_Pictographic}[\p{M}\p{Emoji_Modifier}\u{E0020}-\u{E007F}]*(?:‍\p{Extended_Pictographic}[\p{M}\p{Emoji_Modifier}\u{E0020}-\u{E007F}]*)*|[ᄀ-ᅟ]+[ᅠ-ᆧ]*[ᆨ-ᇿ]*[\p{M}‍]*|[\s\S][\p{M}\p{Emoji_Modifier}‍\u{E0020}-\u{E007F}]*/gu;
const WORD = /[\p{L}\p{N}\p{M}_]+(?:['’.][\p{L}\p{N}\p{M}_]+)*|\s+|[\s\S]/gu;
const WORD_LIKE = /[\p{L}\p{N}]/u;
const SENTENCE = /[\s\S]+?(?:[.!?]+(?:\s+|$)|\n+|$)/gu;

function split(input: string, granularity: Granularity): FallbackSegment[] {
  const pattern = granularity === "grapheme" ? GRAPHEME : granularity === "word" ? WORD : SENTENCE;
  const segments: FallbackSegment[] = [];
  for (const match of input.matchAll(pattern)) {
    const segment: FallbackSegment = { segment: match[0], index: match.index ?? 0, input };
    if (granularity === "word") segment.isWordLike = WORD_LIKE.test(match[0]);
    segments.push(segment);
  }
  return segments;
}

/** `Intl.Segmenter` for engines without one (the shape `segment()` and its results take). */
export class FallbackSegmenter {
  private readonly granularity: Granularity;

  constructor(_locales?: string | readonly string[], options: { granularity?: string; localeMatcher?: string } = {}) {
    const granularity = options.granularity ?? "grapheme";
    if (granularity !== "grapheme" && granularity !== "word" && granularity !== "sentence")
      throw new RangeError(`Value ${granularity} out of range for Intl.Segmenter options property granularity`);
    this.granularity = granularity;
  }

  static supportedLocalesOf(): string[] {
    return [];
  }

  resolvedOptions(): { locale: string; granularity: Granularity } {
    return { locale: "en-US", granularity: this.granularity };
  }

  segment(input: string) {
    const text = String(input);
    const granularity = this.granularity;
    let cached: FallbackSegment[] | null = null;
    const all = () => (cached ??= split(text, granularity));
    return {
      [Symbol.iterator]: () => all()[Symbol.iterator](),
      containing(index = 0): FallbackSegment | undefined {
        const at = Math.trunc(Number(index) || 0);
        if (at < 0 || at >= text.length) return undefined;
        return all().find((segment) => at >= segment.index && at < segment.index + segment.segment.length);
      },
    };
  }
}

/** Defines `Intl.Segmenter` when the engine lacks it. Idempotent; runs when this module loads. */
export function installIntlFallbacks(): void {
  const scope = globalThis as { Intl?: Record<string, unknown> };
  if (!scope.Intl) scope.Intl = {};
  if (typeof scope.Intl.Segmenter !== "function")
    Object.defineProperty(scope.Intl, "Segmenter", { value: FallbackSegmenter, configurable: true, writable: true });
}

installIntlFallbacks();
