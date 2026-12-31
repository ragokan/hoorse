import type { Rpc } from "@opencode/plugin";
import type { RpcHandlers } from "@opencode/plugin/promise/rpc";
import type { RpcContribution } from "../index";

/** The part of a Standard Schema that OpenCode reads, carrying a TypeScript type. */
interface Typed<T> {
  readonly "~standard": {
    readonly version: 1;
    readonly vendor: string;
    readonly validate: (value: unknown) => { readonly value: T };
    readonly types?: { readonly input: T; readonly output: T };
  };
}

/** A method's input: OpenCode checks it against `schema` before the handler runs, and drops what the schema doesn't name. */
export function input<T>(schema: Record<string, unknown>): Typed<T> {
  // SAFETY: only the type is claimed. OpenCode reads `schema` as the JSON schema it is.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion
  return schema as unknown as Typed<T>;
}

/**
 * A method's answer, with its TypeScript type as the only contract: the handler is checked against it and OpenCode
 * sends the value as it is. A JSON schema would be a second copy of the type, and OpenCode drops any field the copy
 * forgets without an error. So build the answer field by field: nothing removes an extra one. Answers read from
 * config, accounts or the model catalog keep a schema, which also holds secrets back.
 */
export function answer<T>(): Typed<T> {
  return {
    "~standard": {
      version: 1,
      vendor: "opencode-improved",
      // SAFETY: the handler's return type is T.
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion
      validate: (value) => ({ value: value as T }),
    },
  };
}

/** One area's methods with handlers typed by them, for the plugin's single registration. */
export function area<const M extends Rpc.PortableDefinition["methods"]>(
  methods: M,
  handlers: RpcHandlers<{ id: "opencode-improved"; methods: M; events: {} }>,
): Pick<RpcContribution, "methods" | "handlers"> {
  return { methods, handlers };
}
