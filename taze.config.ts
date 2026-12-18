import { defineConfig } from "taze";

export default defineConfig({
  recursive: true,
  includeLocked: true,
  ignorePaths: ["**/.dev-home/**", "**/.tmp/**", "**/dist/**"],
  depFields: { overrides: true, packageManager: false },
  githubActions: false,
  nodeVersion: false,
  exclude: [
    "@opencode/client", // Matches the tested OpenCode runtime.
    "cc-proxy", // The plugin pins the reviewed cc-proxy commit.
    "react-native@>=0.89", // Allow patches on Expo SDK 58's React Native 0.88 line.
    "react-native-enriched-markdown", // Stable replaced the MD4C parser and codegen our patch uses.
    "effect", // @opencode/plugin and @opencode/client 2.6.4 pin effect 4.1.0, and the plugin shares the host's copy.
    "lucide", // 1.94 redraws `send`; the app's icons are generated from this version (src/ui/icons/generate-icons.mjs).
    "solid-js@>=2", // @opencode/client 2.4.4 imports the Solid 1 solid-js/store entry point.
    "typescript-6", // An alias of TypeScript 6 for `ark emit`, which reads the JS compiler API (docs/protocol-validation.md#precompiling).
    "@types/bun", // Pin to the CI runtime in scripts/bun-version.txt.
  ],
  packageMode: {
    // Metro's resolver comes from Expo's toolchain through context.resolveRequest.
    "/^(expo($|-)|@expo\\/|babel-preset-expo$)/": "minor",
    "@types/node": "minor", // Stay on Node 22 for tooling and Node 24 for Electron.
    "*": "major",
  },
});
