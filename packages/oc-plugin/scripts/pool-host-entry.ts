// The cc-proxy pool host Hoorse ships: cc-proxy's host plus the image budget the plugin gives a
// pool it runs itself (media/upstream.ts), so a pool in its own process sends the same upstream
// requests. scripts/pool-host.ts compiles it.
import { main } from "cc-proxy/host";
import { imageBudgetFetch } from "../src/media/upstream";

await main({ fetch: imageBudgetFetch() });
