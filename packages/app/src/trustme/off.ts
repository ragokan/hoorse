// The app's `#trustme` import in Hoorse's and the beta's builds (package.json "imports"): no Trustme code. A Trustme
// build (the `hoorse-trustme` resolve condition) bundles index.ts in its place.
import type { TrustmeBuild } from "./types";

export const trustme: TrustmeBuild | null = null;