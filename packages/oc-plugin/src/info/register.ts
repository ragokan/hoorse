import { controlFolder } from "../shared/control-folder";

export function createInfoRpc() {
  return {
    methods: {
      "info.get": {
        input: { type: "object", additionalProperties: false },
        output: {
          type: "object",
          additionalProperties: false,
          required: ["controlFolder"],
          properties: { controlFolder: { type: "string" } },
        },
      },
    },
    handlers: {
      async "info.get"() {
        return { controlFolder: controlFolder() };
      },
    },
  };
}
