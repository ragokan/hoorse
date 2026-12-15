/** A model reference: `provider/model`, with an optional `#variant`. */
export interface ModelRef {
  providerID: string;
  id: string;
  variant?: string;
}

export function parseReference(text: string): ModelRef {
  const hash = text.indexOf("#");
  const base = hash < 0 ? text : text.slice(0, hash);
  const slash = base.indexOf("/");
  const ref: ModelRef = { providerID: base.slice(0, slash), id: base.slice(slash + 1) };
  if (hash >= 0) ref.variant = text.slice(hash + 1);
  return ref;
}

/** The model without its variant: cooldowns and chain membership ignore variants. */
export const modelKey = (ref: ModelRef) => `${ref.providerID}/${ref.id}`;
export const formatReference = (ref: ModelRef) =>
  ref.variant ? `${modelKey(ref)}#${ref.variant}` : modelKey(ref);

/** The first chain that lists the model, under any variant. */
export function chainOf(chains: readonly ModelRef[][], model: ModelRef) {
  return chains.find((chain) => chain.some((entry) => modelKey(entry) === modelKey(model)));
}

/**
 * The model to try after `failed`: the first other entry of its chain that the catalog offers and
 * whose cooldown has ended. An entry's own variant wins; otherwise the failed request's variant
 * carries over when the target has it, and the target's default applies when it does not.
 */
export function nextModel(
  chain: readonly ModelRef[],
  failed: ModelRef,
  available: ReadonlyMap<string, readonly string[]>,
  coolingUntil: (key: string) => number,
  now: number,
): ModelRef | undefined {
  for (const entry of chain) {
    const key = modelKey(entry);
    const variants = available.get(key);
    if (key === modelKey(failed) || variants === undefined || coolingUntil(key) > now) continue;
    if (entry.variant !== undefined && !variants.includes(entry.variant)) continue;
    const next: ModelRef = { providerID: entry.providerID, id: entry.id };
    const variant =
      entry.variant ??
      (failed.variant !== undefined && variants.includes(failed.variant)
        ? failed.variant
        : undefined);
    if (variant !== undefined) next.variant = variant;
    return next;
  }
  return undefined;
}
