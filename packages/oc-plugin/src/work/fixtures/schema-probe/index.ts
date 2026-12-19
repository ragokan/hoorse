import { Plugin } from "@opencode/plugin";
import { isRecord } from "../../../shared/record";
import { workStateMethods } from "../../rpc";
import { schemaProbeResponses } from "./responses";

/**
 * A plugin that answers `work.state` with the fixed maximal responses in ./responses.ts, using the
 * real method definition (output schema included). The e2e test drives it over the real RPC path to
 * prove the strict output schema accepts every shape `work.state` can answer with.
 */
export default Plugin.define({
  id: "opencode-improved",
  async setup(ctx) {
    await ctx.rpc.register(
      {
        id: "opencode-improved",
        methods: { "work.state": workStateMethods["work.state"] },
        events: {},
      },
      {
        async "work.state"(input) {
          if (!isRecord(input) || typeof input.sessionID !== "string")
            throw new TypeError("work.state needs a sessionID");
          const { sessionID } = input;
          // A declared shape with an undeclared field: the strict schema must refuse it.
          if (sessionID === "ses_extra") return { ...schemaProbeResponses.ses_none, extra: true };
          return schemaProbeResponses[sessionID] ?? schemaProbeResponses.ses_none;
        },
      },
    );
  },
});
