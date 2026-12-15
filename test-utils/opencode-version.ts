import { TESTED_OPENCODE_VERSION } from "../packages/protocol/src/opencode-version.js";

/** Keep newer-version fixtures newer when the runtime contract advances. */
export function newerThanTested() {
  const [major, minor] = TESTED_OPENCODE_VERSION.split(".").map(Number);
  return `${major}.${minor + 1}.0`;
}
