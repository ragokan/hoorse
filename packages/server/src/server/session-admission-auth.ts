import type { DaemonPermission, WSHelloMessage } from "@hoorse/protocol/messages";
import { OWNER_PERMISSIONS } from "./authorization/index.js";
import { matchesLocalCredential } from "./local-credential.js";
import type { PasswordCheck } from "./password-check.js";
export interface SessionAdmission {
  principalId: string;
  permissions: readonly DaemonPermission[];
}

/** `busy`: the password went unchecked because too many checks already wait. */
export type AdmissionFailure = "password_required" | "incorrect_password" | "busy";

type AdmissionResolution = { admission: SessionAdmission } | { rejection: AdmissionFailure };

export async function resolveSessionAdmission(input: {
  credential: WSHelloMessage["auth"];
  /** Null when the daemon has no password. */
  passwordCheck: PasswordCheck | null;
  localCredential: string | null;
  /** The remote address, or `local` for a Unix socket. */
  peer: string;
}): Promise<AdmissionResolution> {
  const { credential, passwordCheck, localCredential, peer } = input;
  if (!passwordCheck) {
    return { admission: { principalId: "owner", permissions: OWNER_PERMISSIONS } };
  }
  if (!credential) {
    return { rejection: "password_required" };
  }
  if (credential.kind === "localCredential") {
    if (localCredential && matchesLocalCredential(localCredential, credential.token)) {
      return { admission: { principalId: "owner", permissions: OWNER_PERMISSIONS } };
    }
    return { rejection: "incorrect_password" };
  }
  const outcome = await passwordCheck.check({ password: credential.password, peer });
  if (outcome === "accepted") {
    return { admission: { principalId: "owner", permissions: OWNER_PERMISSIONS } };
  }
  return { rejection: outcome === "busy" ? "busy" : "incorrect_password" };
}
