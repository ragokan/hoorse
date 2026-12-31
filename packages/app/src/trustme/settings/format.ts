// Settings copy and small formatting: the providers' titles and purposes (the old Models copy), and times.
import type { ProviderView } from "@hoorse/protocol/trustme/views";

export const PROVIDER_COPY: Record<string, { title: string; purpose: string }> = {
  google: {
    title: "Gemini AI",
    purpose: "Runs Gemini 4 Neon, Gemini Helium and Gemini 4 Hydrogen, pay-per-use models. Helpers choose one in their settings.",
  },
  aigateway: {
    title: "AI Gateway",
    purpose:
      "Image generation: draws new pictures with MAI Image and edits them with GPT Image, for helpers that have it switched on. Pay per image.",
  },
};

/** A provider's title and purpose; one this build does not know shows its id. */
export const providerCopy = (id: string) => PROVIDER_COPY[id] ?? { title: id, purpose: "" };

const relative = new Intl.RelativeTimeFormat("en", { numeric: "auto" });

/** "5 minutes ago", "yesterday": how long ago a time was. */
export function formatAgo(at: number, now = Date.now()): string {
  const seconds = Math.round((at - now) / 1000);
  const units: [Intl.RelativeTimeFormatUnit, number][] = [
    ["year", 31_536_000],
    ["month", 2_592_000],
    ["day", 86_400],
    ["hour", 3_600],
    ["minute", 60],
  ];
  for (const [unit, size] of units) {
    if (Math.abs(seconds) >= size) return relative.format(Math.round(seconds / size), unit);
  }
  return "just now";
}

/** A date and time, for "since" and "archived" lines. */
export function formatWhen(at: number): string {
  return new Date(at).toLocaleString("en", { dateStyle: "medium", timeStyle: "short" });
}

/** A test id part for a folder: letters and digits, dashes between them. */
export const slugOf = (text: string): string => text.replace(/[^a-zA-Z0-9]+/g, "-").replace(/^-|-$/g, "");

/** What the last test said, for the line under a provider. */
export function lastTestLine(test: ProviderView["lastTest"], now = Date.now()): string {
  if (!test) return "Not tested yet.";
  const when = formatAgo(test.at, now);
  return test.ok ? `Last test passed ${when}.` : `Last test failed ${when}: ${test.error ?? "no reason given"}`;
}