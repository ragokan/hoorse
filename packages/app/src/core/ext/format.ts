// Number and date wording through the Intl NSH ships, always as "en-US": the app carries no locale data, so a
// device in another language would format as en-US anyway, and an English regional variant keeps month-first dates.
import { formatTimeOfDay } from "../time";

const LOCALE = "en-US";

const dateFormatters = new Map<string, Intl.DateTimeFormat>();

function dateFormatter(options: Intl.DateTimeFormatOptions): Intl.DateTimeFormat {
  const key = [options.weekday, options.month, options.day, options.year, options.hour, options.minute, options.second].join("|");
  let formatter = dateFormatters.get(key);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat(LOCALE, options);
    dateFormatters.set(key, formatter);
  }
  return formatter;
}

function formatDate(date: Date, options: Intl.DateTimeFormatOptions): string {
  return Number.isFinite(date.getTime()) ? dateFormatter(options).format(date) : String(date);
}

const numberFormatters = new Map<number, Intl.NumberFormat>();

/** `Intl.NumberFormat("en-US", { maximumFractionDigits })`: "1,234.5", "12". */
export function formatNumber(value: number, maximumFractionDigits = 3): string {
  let formatter = numberFormatters.get(maximumFractionDigits);
  if (!formatter) {
    formatter = new Intl.NumberFormat(LOCALE, { maximumFractionDigits });
    numberFormatters.set(maximumFractionDigits, formatter);
  }
  return formatter.format(value);
}

/** A whole percentage of a 0-100 value: "42%". */
export function formatPercent(value: number): string {
  return `${formatNumber(Math.round(value), 0)}%`;
}

/** A byte count in B, KB or MB with one decimal: "512 B", "1.5 KB", "2.0 MB". */
export function formatFileSize(size: number): string {
  if (size < 1024) return `${size} B`;
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`;
  return `${(size / (1024 * 1024)).toFixed(1)} MB`;
}

/** A dollar figure with cents, or four decimals under a cent: "$0.0042". */
export function formatUsd(amount: number): string {
  return "$" + (amount < 0.01 ? amount.toFixed(4) : amount.toFixed(2));
}

/** "Dec 7, 2026, 3:00:05 PM" in local time (the medium date-time without a time zone). */
export function formatDateTime(date: Date, seconds = false): string {
  return formatDate(date, {
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
    second: seconds ? "2-digit" : undefined,
  });
}

/** `notation: "compact", maximumFractionDigits: 1`: "999", "12.3K", "1.5M", "2B". */
export function formatCompact(value: number): string {
  const abs = Math.abs(value);
  const units: [number, string][] = [
    [1e12, "T"],
    [1e9, "B"],
    [1e6, "M"],
    [1e3, "K"],
  ];
  for (const [size, suffix] of units) {
    if (abs >= size) {
      const scaled = Math.round((abs / size) * 10) / 10;
      // 999.95K rounds to 1000K: Intl moves it up a unit.
      if (scaled >= 1000 && suffix !== "T") continue;
      return `${value < 0 ? "-" : ""}${formatNumber(scaled, 1)}${suffix}`;
    }
  }
  return formatNumber(Math.round(value * 10) / 10, 1);
}

export { formatTimeOfDay };
