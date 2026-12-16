import { Plugin, type Rpc } from "@opencode/plugin";
import type { RpcHandlers } from "@opencode/plugin/promise/rpc";
import { setup } from "../../../index";

export default Plugin.define({
  id: "opencode-improved",
  setup(ctx) {
    const rpc = new Proxy(ctx.rpc, {
      get(target, property, receiver) {
        if (property !== "register") return Reflect.get(target, property, receiver);
        return (
          definition: Rpc.PortableDefinition,
          handlers: RpcHandlers<Rpc.PortableDefinition>,
        ) => {
          const names = Object.keys(definition.methods);
          return target.register(
            {
              ...definition,
              methods: Object.assign({}, definition.methods, {
                "test.rpc.methods": {
                  input: { type: "null" },
                  output: { type: "array", items: { type: "string" } },
                },
              }),
            },
            { ...handlers, "test.rpc.methods": async () => names },
          );
        };
      },
    });
    return setup({ ...ctx, rpc });
  },
});
