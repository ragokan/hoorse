import { recentDiagnostics, type Diagnostic } from "../diagnostics";
import { recentProblems, type Problem } from "../problems";

/** Clears this process's recent problems and returns a reader for the ones reported after. */
export function captureProblems(): () => Problem[] {
  Reflect.set(globalThis, Symbol.for("opencode-improved.problems.v2"), []);
  return () => recentProblems() as Problem[];
}

/** Clears this process's recent diagnostics and returns a reader for the ones recorded after. */
export function captureDiagnostics(): () => Diagnostic[] {
  Reflect.set(globalThis, Symbol.for("opencode-improved.diagnostics.v2"), []);
  return () => recentDiagnostics() as Diagnostic[];
}
