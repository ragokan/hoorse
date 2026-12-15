import type { Probe } from "../probe";
import { configProbes } from "./config";
import { delegationProbes } from "./delegation";
import { handlerProbes } from "./handlers";
import { runtimeProbes } from "./runtime";
import { storageProbes } from "./storage";

export const probes: Record<string, Probe> = {
  ...storageProbes,
  ...delegationProbes,
  ...configProbes,
  ...runtimeProbes,
  ...handlerProbes,
};
