// OpenCode hands TUI plugins its own @opentui/solid at runtime (a peer dependency, not installed
// here). These are the universal renderer's node functions that `sidebar.ts` builds with.
declare module "@opentui/solid" {
  export function createElement(tag: string): object;
  export function createTextNode(value: string): object;
  export function insertNode(parent: object, node: object, anchor?: object): void;
  export function setProp<Value>(node: object, name: string, value: Value, previous?: Value): Value;
}
