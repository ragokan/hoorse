// What core builds on the app's nshms (native/): the loader App.tsx calls at launch, the encrypted
// routes' crypto and the secure store. See README.md in this folder. App.tsx imports the loader from
// here; core's barrel (src/core) re-exports only the crypto, through hosts/e2ee.ts.
export {
  checkNativeE2eeCrypto,
  E2eeUnavailableError,
  e2eePrimitivesOrError,
  e2eeUnavailableIssue,
  type E2eeUnavailableReason,
  platformE2eePrimitives,
  useNativeE2eeCrypto,
  type NativeE2eeCrypto,
} from "./e2ee-primitives";
export {
  APP_CHANNEL,
  BETA_DATA_DIR_NAME,
  channelOfDataDir,
  type AppChannel,
} from "./app-channel";
export {
  channelSecureStore,
  HOST_PASSWORDS_ITEM,
  ROUTE_HEADERS_ITEM,
  SECURE_SERVICE,
  secureStoreFor,
  secureTokenStore,
  storageTokenStore,
  type PlatformSecureStoreModule,
  type SecureItem,
  type SecureStoreModule,
  type TokenStore,
} from "./secure-token-store";
export {
  loadLocalDaemonNativeModule,
  loadNativeModules,
  type NativeModules,
} from "./native-modules";
