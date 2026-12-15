// Older-model folds.
import type { PickerModel } from "./model-picker-view";

/** Why models sit behind a provider's fold. `null` means nothing is folded. */
export type FoldKind = "older" | null;

export interface ProviderPartition<Model extends PickerModel = PickerModel> {
  primary: Model[];
  folded: Model[];
  foldKind: FoldKind;
  /** The selected model is folded, so the picker opens the fold to show it. */
  defaultExpanded: boolean;
}

interface PartitionOptions {
  selectedKey: string | null;
  /** The host's default model, which never folds. */
  defaultKey: string | null;
}

/** Dates and date-like builds: `06-05`, `2024-10-22`, `Apr-21-2026`'s `21-2026`. */
const DATE = /(?<![\d.])\d{2,4}(?:[-/]\d{2,4}){1,2}(?![\d.A-Za-z])/g;
const NUMBER = /(?<![\d.])\d+(?:\.\d+)*(?![\d.])/g;
/**
 * Size suffixes, written with or without a space: `20B` or `7 B` parameters, `A22B` active
 * parameters, `128k` context, `16E` experts. `3 E4B` is version 3 beside a size.
 */
const SIZE_SUFFIX = /^ ?[bmkte](?![a-z\d])/i;
const DAY_MS = 86_400_000;

/**
 * Splits one provider's models into the rows a picker shows and the older releases it folds,
 * from native catalog metadata alone, and only when the metadata says so plainly. A model folds
 * when another model of its models.dev family names a higher release version and was released
 * later: Claude Opus 4.6 folds beside Opus 5.5. Anything less certain stays shown:
 * - names without exactly one release version: sizes (GPT OSS 20B and 120B), dates and builds
 *   (Mistral Large 2407, Gemini Embedding 001), codenames, `… Latest` aliases and two-version
 *   names (Euryale 70B v2.2);
 * - pairs without both release dates, or released the same day (GPT OSS 20B beside 120B,
 *   GPT-6.1 and 6.2 Sol Healthcare);
 * - the same version (Gemini 3.1 Pro Preview and its Custom Tools variant).
 * Nothing folds when it would leave the provider empty.
 */
export function partitionProviderModels<Model extends PickerModel>(
  models: readonly Model[],
  { selectedKey, defaultKey }: PartitionOptions,
): ProviderPartition<Model> {
  const families = new Map<string, { model: Model; version: number[] }[]>();
  for (const model of models) {
    const version = model.family ? parseReleaseVersion(model.label) : null;
    if (!model.family || !version) continue;
    const members = families.get(model.family) ?? [];
    members.push({ model, version });
    families.set(model.family, members);
  }
  const older = new Set<string>();
  for (const members of families.values())
    for (const member of members) {
      if (member.model.key === defaultKey) continue;
      const superseded = members.some(
        (other) =>
          compareVersions(other.version, member.version) > 0 &&
          releasedAfter(other.model, member.model),
      );
      if (superseded) older.add(member.model.key);
    }
  const primary = models.filter((model) => !older.has(model.key));
  const folded = models.filter((model) => older.has(model.key));
  if (folded.length === 0 || primary.length === 0)
    return { primary: [...models], folded: [], foldKind: null, defaultExpanded: false };
  return {
    primary,
    folded,
    foldKind: "older",
    defaultExpanded: folded.some((model) => model.key === selectedKey),
  };
}

/**
 * A model name's one release version: `GPT-5.4 mini` is 5.4, `Kimi K2.6` is 2.6 and
 * `Qwen3 235B A22B Instruct 2507` is 3. Sizes, dates and builds are not versions; a name with
 * none or several left has no version.
 */
export function parseReleaseVersion(label: string): number[] | null {
  const text = label.replace(DATE, (date) => " ".repeat(date.length));
  const versions: number[][] = [];
  for (const match of text.matchAll(NUMBER)) {
    const end = match.index + match[0].length;
    const next = text.charAt(end);
    const after = text.charAt(end + 1);
    if (SIZE_SUFFIX.test(text.slice(end))) continue;
    // Mixture sizes: the 8 of `8x7B`.
    if (/x/i.test(next) && /\d/.test(after)) continue;
    const major = match[0].split(".")[0]!;
    // Builds and compact dates: `2407`, `0528`, `001`.
    if (major.length > 2 || /^0\d/.test(major)) continue;
    versions.push(match[0].split(".").map(Number));
  }
  return versions.length === 1 ? versions[0]! : null;
}

function compareVersions(a: readonly number[], b: readonly number[]) {
  for (let index = 0; index < Math.max(a.length, b.length); index++) {
    const difference = (a[index] ?? 0) - (b[index] ?? 0);
    if (difference) return difference;
  }
  return 0;
}

/** Both release times are known and the newer version came out on a later UTC day. */
function releasedAfter(newer: PickerModel, older: PickerModel) {
  if (newer.released === undefined || older.released === undefined) return false;
  // Whole UTC days: two releases on one day are siblings, whatever their times.
  return Math.floor(newer.released / DAY_MS) > Math.floor(older.released / DAY_MS);
}
