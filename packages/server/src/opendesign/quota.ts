import type { OpenDesignQuota, OpenDesignWindow } from "@hoorse/protocol/opendesign";
import {
  fetchOpenDesignQuota as fetchQuota,
  type OpenDesignConfig,
  type OpenDesignQuota as Usage,
  type OpenDesignWindow as Window,
} from "opencode-improved/opendesign-usage";

export { OpenDesignUnavailable, readOpenDesignConfig } from "opencode-improved/opendesign-usage";

// The card reader leaves out a window it cannot read, so every window here is complete.
// The plugin owns that rule; quota.test.ts guards it through the card path.
function wireWindows(windows: readonly Window[]): OpenDesignWindow[] {
  return windows.slice(0, 8) as OpenDesignWindow[];
}

function wireQuota(quota: Usage): OpenDesignQuota {
  return { ...quota, windows: wireWindows(quota.windows) };
}

export async function fetchOpenDesignQuota(config: OpenDesignConfig): Promise<OpenDesignQuota> {
  return wireQuota(await fetchQuota(config));
}
