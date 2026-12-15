import { afterAll, setDefaultTimeout } from "bun:test";
import { applyServerTestEnv } from "./test-env.js";

afterAll(applyServerTestEnv());
setDefaultTimeout(30_000);
