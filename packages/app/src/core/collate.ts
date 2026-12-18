// String ordering for the app's sorts: project names with `{ numeric: true, sensitivity: "base" }`, model
// names with `{ sensitivity: "base" }`, ids with no options. NSH's `Intl.Collator` (its `localeCompare` is the same
// collator), with the -1 / 0 / 1 result the callers compare against, and one collator per option set: a sort
// calls this thousands of times.
//
// NSH's order is not ICU's in two ways: every punctuation and symbol mark orders by its character code (`+`
// before `_`; ICU puts punctuation before symbols), and `ø ß æ đ ł ð þ` file with their base letter as ICU does.

export interface CompareTextOptions {
  numeric?: boolean;
  /** As Intl.Collator's: "base" ignores accents and case, "accent" ignores case, "variant" (default) neither. */
  sensitivity?: "base" | "accent" | "case" | "variant";
}

const collators = new Map<string, Intl.Collator>();

/** `a.localeCompare(b, undefined, options)`. Returns -1, 0 or 1. */
export function compareText(a: string, b: string, options: CompareTextOptions = {}): number {
  if (a === b) return 0;
  const key = `${options.numeric ? "n" : ""}${options.sensitivity ?? ""}`;
  let collator = collators.get(key);
  if (!collator) {
    collator = new Intl.Collator(undefined, options);
    collators.set(key, collator);
  }
  return Math.sign(collator.compare(a, b));
}
