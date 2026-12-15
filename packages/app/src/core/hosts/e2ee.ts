// The encrypted routes' crypto, one check per run for every encrypted route in core: the backup and
// encrypted primary addresses (hosts/routes.ts `planRoute`, by default). The implementation is
// native/e2ee-primitives.ts: the `hoorse-crypto` nshm, the only one, once the app hands it over with
// `useNativeE2eeCrypto(HoorseCrypto)` and it gives every known answer; without it encrypted routes
// fail with `E2eeUnavailableError`. Re-exported here so features import it from core's hosts.
export {
  checkNativeE2eeCrypto,
  E2eeUnavailableError,
  e2eePrimitivesOrError,
  e2eeUnavailableIssue,
  type E2eeUnavailableReason,
  platformE2eePrimitives,
  useNativeE2eeCrypto,
  type NativeE2eeCrypto,
} from "../native/e2ee-primitives";
