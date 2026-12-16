/** One address of the Trustme server, in the order the app dials them. */
export interface TrustmeServerRoute {
  /** `host:port`. */
  endpoint: string;
  useTls: boolean;
}

/**
 * The Trustme server a build carries: its identity, its pinned encrypted-transport key and its addresses. The packaging step
 * writes it from a file kept on the build host (scripts/channel.mjs, TRUSTME_SERVER_FILE); the repo holds no real value.
 */
export interface TrustmeServer {
  serverId: string;
  /** The daemon's static key, in the pairing payload's encoded form. */
  e2eePublicKey: string;
  routes: readonly TrustmeServerRoute[];
}

/** A device the signed-in person has, as `trustme.devices.list` reports it. */
export interface TrustmeDevice {
  id: string;
  name: string;
  platform: string;
  createdAt: number;
  lastSeenAt?: number;
  /** The device asking. */
  current: boolean;
}

/** `trustme.devices.pair`: a code another device types or scans, until `expiresAt` (ms). */
export interface DevicePairing {
  code: string;
  expiresAt: number;
}
