import { controlFolder } from "../shared/control-folder";

export function createInfoRpc() {
  return {
    methods: {
      "info.get": {
        input: { type: "object", additionalProperties: false },
        output: {
          type: "object",
          additionalProperties: false,
          required: ["controlFolder", "problems"],
          properties: {
            controlFolder: { type: "string" },
            // Always empty. Older Hoorse daemons require the field; drop it once they are gone.
            problems: { type: "array", maxItems: 0 },
          },
        },
      },
    },
    handlers: {
      async "info.get"() {
        return {
          controlFolder: controlFolder(),
          problems: [],
        };
      },
    },
  };
}
