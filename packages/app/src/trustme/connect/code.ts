// The code that signs a device in: 10 characters of Crockford base32 (50 bits) the daemon shows in Settings → Devices.
// Typed any way a person reads it: either case, an optional dash or spaces, and Crockford's look-alikes (O for 0, I and L for 1).
const ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
export const CODE_LENGTH = 10;

/** The code in its canonical form (10 uppercase characters, no dash), or null when it can't be one. */
export function normalizeCode(input: string): string | null {
  const text = input
    .toUpperCase()
    .replace(/[\s-]/g, "")
    .replace(/O/g, "0")
    .replace(/[IL]/g, "1");
  if (text.length !== CODE_LENGTH) return null;
  for (const char of text) if (!ALPHABET.includes(char)) return null;
  return text;
}

/** What the field shows while a code is typed: canonical characters, at most 10, a dash after the fifth. */
export function formatCodeInput(input: string): string {
  const text = input
    .toUpperCase()
    .replace(/O/g, "0")
    .replace(/[IL]/g, "1")
    .replace(/[^0-9A-Z]/g, "")
    .split("")
    .filter((char) => ALPHABET.includes(char))
    .slice(0, CODE_LENGTH)
    .join("");
  return text.length > 5 ? `${text.slice(0, 5)}-${text.slice(5)}` : text;
}

/** `ABCDE-FGHJK`: how a code is shown to be read out or typed. */
export function displayCode(code: string): string {
  return formatCodeInput(code);
}
