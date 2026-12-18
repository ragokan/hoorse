// Every Hoorse program runs precompiled validators on arktype/runtime, never arktype's parser and
// compiler (docs/protocol-validation.md#bundle-guard). Each precompiling build resolves "arktype"
// to the runtime, the only entry exporting this flag. A program loaded without one fails here as it
// starts: Bun refuses the import outright, a CommonJS bundle reads undefined.
// @ts-expect-error arktype's own entry doesn't declare it; arktype/runtime does.
import { precompiledForArktype_3_0_10 } from "arktype";

export function assertPrecompiled(program: string): void {
  if (precompiledForArktype_3_0_10 !== true) {
    throw new Error(
      `${program} loaded arktype without its precompiler, which would compile validators as it runs`,
    );
  }
}
