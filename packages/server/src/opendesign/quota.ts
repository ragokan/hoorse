import type { OpenDesignQuota, OpenDesignWindow } from "@hoorse/protocol/opendesign";
import {
  fetchOpenDesignQuota as fetchQuota,
  type OpenDesignConfig,
  type OpenDesignQuota as Usage,
  type OpenDesignWindow as Window,
} from "hoorse-oc-plugin/opendesign-usage";

export { OpenDesignUnavailable, readOpenDesignConfig } from "hoorse-oc-plugin/opendesign-usage";

// The card reader leaves out a window it cannot read, so every window here is complete.
// The plugin owns that rule; quota.test.ts guards it through the card path.
function isComplete(window: Window): window is Window & OpenDesignWindow {
  return window.remaining !== null && window.resetsAt !== null;
}

function wireWindows(windows: readonly Window[]): OpenDesignWindow[] {
  return windows.filter(isComplete).slice(0, 8);
}

function wireQuota(quota: Usage): OpenDesignQuota {
  return { ...quota, windows: wireWindows(quota.windows) };
}

export async function fetchOpenDesignQuota(config: OpenDesignConfig): Promise<OpenDesignQuota> {
  return wireQuota(await fetchQuota(config));
}
