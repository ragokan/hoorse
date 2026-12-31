// Times as text in the host's time zone, the household's.
export const two = (value: number) => String(value).padStart(2, "0");

/** A day: "2026-12-29". */
export function dayOf(at: Date | number): string {
  const date = new Date(at);
  return `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}`;
}

/** A time for a file's name: "20261229-174005". */
export function stampOf(date: Date): string {
  const day = dayOf(date).replaceAll("-", "");
  return `${day}-${two(date.getHours())}${two(date.getMinutes())}${two(date.getSeconds())}`;
}
