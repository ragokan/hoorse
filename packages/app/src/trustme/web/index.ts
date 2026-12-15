// Trustme's web shell entry (reached only through src/trustme/index.ts as trustme.web, and only
// imported at run time on the web so native builds never load the JavaScript E2EE primitives).
export { adoptBootstrap, hostUrlForPage, WEB_HOST_LABEL, type AdoptBootstrapOptions } from "./host";
export { installWebE2ee, webE2eeCrypto } from "./e2ee";
export {
  BOOTSTRAP_PATH,
  BootstrapError,
  fetchBootstrap,
  parseBootstrap,
  type FetchBootstrapOptions,
  type TrustmeBootstrap,
  type TrustmePersonView,
} from "./bootstrap";
