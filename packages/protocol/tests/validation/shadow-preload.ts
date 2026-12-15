// ws-outbound-shadow.ts's preload: ArkType's precompiler in shadow mode (docs/protocol-validation.md).
import { precompile } from "@ark/aot/bun";

Bun.plugin(precompile({ shadow: true }));
