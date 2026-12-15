/**
 * What Hoorse's compiled executables read from the directory they start in: nothing. Bun's
 * defaults load that directory's bunfig.toml, .env, tsconfig.json and package.json, so a binary
 * started in a checkout would run its bunfig preload (ArkType's precompiler, which a binary can't
 * resolve) or take its environment. compiled-executable.test.ts starts a probe built with these.
 */
export const COMPILED_EXECUTABLE_AUTOLOAD = {
  autoloadDotenv: false,
  autoloadBunfig: false,
  autoloadTsconfig: false,
  autoloadPackageJson: false,
} as const;
