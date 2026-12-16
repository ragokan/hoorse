import { createCleanup as createOwner } from "cc-proxy/control";
import { reportFiberFailure } from "./fiber-failures";

/** cc-proxy's owner, reporting background failures as plugin problems and naming the plugin. */
export const createCleanup = () => createOwner(reportFiberFailure, "Plugin");
