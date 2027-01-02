import { join } from "node:path";
import { startOpenCode } from "../../../../test-utils/opencode";
import { startFakeModel } from "../../../../test-utils/opencode-model";

export async function startTransientRecovery() {
  const original = Promise.withResolvers<void>();
  const success = Promise.withResolvers<void>();
  const model = startFakeModel({
    turns: Array.from({ length: 4 }, () => ({ text: "Parent finished" })),
    scripts: {
      worker: [
        {
          responseGate: original.promise,
          error: { message: "Private seeded pool refusal", status: 400 },
        },
        { responseGate: success.promise, text: "Recovered at the final native success event" },
      ],
    },
  });
  try {
    const service = await startOpenCode({
      plain: {},
      config: model.config,
      plugins: [{ package: join(import.meta.dir, "transient/plugin") }],
    });
    return {
      ...service,
      model,
      original,
      success,
      async close() {
        original.resolve();
        success.resolve();
        try {
          await service.stop();
        } finally {
          await model.stop();
        }
      },
      // Replaces the spread service's, which leaves the model running.
      [Symbol.asyncDispose]() {
        return this.close();
      },
    };
  } catch (error) {
    original.resolve();
    success.resolve();
    await model.stop();
    throw error;
  }
}
