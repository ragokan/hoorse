// The Trustme server of this build. scripts/channel.mjs overwrites this file at packaging time from the host-only file
// named by TRUSTME_SERVER_FILE (and the package scripts restore it); this committed copy names no server, so a build made
// without the file says so on its sign-in screen instead of dialling anything.
import type { TrustmeServer } from "./types";

export const buildServer: TrustmeServer = { serverId: "", e2eePublicKey: "", routes: [] };
