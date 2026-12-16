import "../../arktype.config.ts";
import { type } from "arktype";

const REFERENCE = /^[^/#\s]+\/[^#\s]+(?:#[^#\s]+)?$/;
/** `provider/model`, with an optional `#variant`. */
const Reference = type("string").narrow((s) => REFERENCE.test(s));

/** `modelFallback` in the plugin options: chains of interchangeable models, each in preference order. */
export const FallbackOptions = type({
  chains: Reference.array().atLeastLength(2).array(),
  "cooldownSeconds?": "number.integer > 0",
});
