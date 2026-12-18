// Trustme's GenUI build, registered at runtime: Trustme's index.ts registers it when it loads (a Trustme build), and
// its dev entries when they start. Hoorse registers none, so the timeline keeps its standard tool rows. Shared code
// reads the registry instead of importing #trustme, so a Hoorse bundle keeps no Trustme module.
import { signal } from "nsh";
import type { GenuiBuild } from "../../../trustme/genui/contract";

const registry = signal<GenuiBuild | null>(null);

/** Registers the GenUI build the tool rows and the grouping read; the returned function unregisters it. */
export function registerGenui(build: GenuiBuild): () => void {
  registry.set(build);
  return () => registry.set(null);
}

/** The registered GenUI build, or null (Hoorse). */
export function genuiBuild(): GenuiBuild | null {
  return registry();
}
