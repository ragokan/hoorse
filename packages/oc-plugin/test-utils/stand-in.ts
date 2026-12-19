// A test stand-in for what OpenCode hands a plugin: a wide interface of branded ids and Effect services that only
// `effect` and `@opencode/schema` can build, and the plugin's runtime imports reach neither. A test names the members
// the code under test reads; their names are checked against the real interface, their values are not.
export function standIn<T>(members: { [K in keyof T]?: unknown }): T {
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- a partial stand-in for an interface a test cannot build
  return members as T;
}
