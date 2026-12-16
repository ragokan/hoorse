import { Plugin, type Rpc } from "@opencode/plugin";
import type { RpcRegistration } from "@opencode/plugin/promise/rpc";
import { setup, type RpcContribution } from "../../../index";

export default Plugin.define({
  id: "opencode-improved",
  setup(ctx) {
    let first: RpcRegistration<Rpc.PortableDefinition> | null = null;
    function area(name: "alpha" | "beta"): RpcContribution {
      let registration: RpcRegistration<Rpc.PortableDefinition> | null = null;
      return {
        methods: { [`test.${name}`]: { input: { type: "null" }, output: {} } },
        events: {
          [`${name}.changed`]: {
            schema: {
              type: "object",
              properties: { area: { type: "string", enum: [name] } },
              required: ["area"],
              additionalProperties: false,
            },
          },
        },
        handlers: {
          [`test.${name}`]: async () => {
            if (!registration) throw new Error("The area has no event registration");
            await registration.events.emit(`${name}.changed`, { area: name });
            return { shared: registration === first };
          },
        },
        async onRegistered(value) {
          await Promise.resolve();
          registration = value;
          first ??= value;
        },
      };
    }
    return setup(ctx, { rpc: [area("alpha"), area("beta")] });
  },
});
