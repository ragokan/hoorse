export interface BuildTrustmeWebOptions {
  /** Output directory; default packages/app/artifacts/web/trustme. "~" expands to the user's home. */
  out?: string;
  /** The app checkout (default packages/app). */
  appDir?: string;
  /** Environment for the nsh child process (default process.env). */
  env?: Record<string, string | undefined>;
}

export interface TrustmeWebManifest {
  id: string;
  name: string;
  short_name: string;
  start_url: string;
  scope: string;
  display: string;
  background_color: string;
  theme_color: string;
  description: string;
  icons: Array<{ src: string; sizes: string; type: string; purpose: "any" | "maskable" }>;
}

export const WEB_COLORS: { background: string; foreground: string; accent: string };
export const TRUSTME_MARKER: string;
export function finishSite(siteDir: string): TrustmeWebManifest;
export function buildTrustmeWeb(
  options?: BuildTrustmeWebOptions,
): Promise<{ out: string; manifest: TrustmeWebManifest; files: string[] }>;
