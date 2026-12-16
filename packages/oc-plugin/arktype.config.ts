import { configure } from "arktype/config";

// Hoorse and opencode-improved configure the same settings. OpenCode loads this package and the
// plugin into one process, where ArkType refuses a second, different configure().
configure({ onUndeclaredKey: "delete", exactOptionalPropertyTypes: false });
