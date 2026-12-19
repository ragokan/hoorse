import type { Diagnostic } from "../diagnostics";
import type { Problem } from "../problems";

/** Clears this process's recent problems and returns a reader for the ones reported after. */
export function captureProblems(): () => Problem[] {
  const problems: Problem[] = [];
  Reflect.set(globalThis, Symbol.for("opencode-improved.problems.v2"), problems);
  return () => problems;
}

/** Clears this process's recent diagnostics and returns a reader for the ones recorded after. */
export function captureDiagnostics(): () => Diagnostic[] {
  const diagnostics: Diagnostic[] = [];
  Reflect.set(globalThis, Symbol.for("opencode-improved.diagnostics.v2"), diagnostics);
  return () => diagnostics;
}
