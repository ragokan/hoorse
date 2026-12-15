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
    "opencode-improved", // Matches the reviewed OpenCode plugin commit.
    "react-native@>=0.89", // Allow patches on Expo SDK 58's React Native 0.88 line.
    "react-native-enriched-markdown", // Stable replaced the MD4C parser and codegen our patch uses.
    "solid-js@>=2", // @opencode/client 2.4.4 imports the Solid 1 solid-js/store entry point.
    "typescript@>=7", // AST and transpilation regressions use the TypeScript JS compiler API.
    "@types/bun", // Pin to the CI runtime in scripts/bun-version.txt.
  ],
  packageMode: {
    // Metro's resolver comes from Expo's toolchain through context.resolveRequest.
    "/^(expo($|-)|@expo\\/|babel-preset-expo$)/": "minor",
    "@types/node": "minor", // Stay on Node 22 for tooling and Node 24 for Electron.
    "*": "major",
  },
});
