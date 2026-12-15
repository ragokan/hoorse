// The shared protocol re-exports opencode-improved's version source. Its unused
// comparator calls Bun.semver. Type just that dependency: Bun's ambient types
// would replace NSH's process, filesystem and timer types.
declare const Bun: { semver: { order(left: string, right: string): number } };
