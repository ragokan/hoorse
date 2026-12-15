export interface MacSignIdentity {
  hash: string;
  name: string;
  notAfter?: Date;
}

export const SIGN_IDENTITY_ENV: "HOORSE_MAC_SIGN_IDENTITY";
export function parseFindIdentity(output: string): Array<{ hash: string; name: string }>;
export function parseCertificateExpiry(output: string): Map<string, Date>;
export function pickMacSignIdentity(
  identities: MacSignIdentity[],
  override: string | undefined,
): MacSignIdentity;
export function resolveMacSignIdentity(env?: Record<string, string | undefined>): MacSignIdentity;
export function describeMacSignIdentity(identity: MacSignIdentity): string;
