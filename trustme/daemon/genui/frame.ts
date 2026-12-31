// The sealed widget frame page served at /genui/frame on the Trustme tunnel host (GET/HEAD,
// behind its Access check). The page has its own sealed CSP: inline code only, no
// network, opaque origin through sandbox allow-scripts, embeddable only by the app's own origin.
import {
  GENUI_FRAME_PATH,
  WIDGET_FRAME_POLICY,
  widgetFramePage,
} from "../../../packages/protocol/src/trustme/genui";

export { GENUI_FRAME_PATH, WIDGET_FRAME_POLICY };

export const widgetFrameHeaders: Record<string, string> = {
  "content-security-policy": WIDGET_FRAME_POLICY,
  "referrer-policy": "no-referrer",
  "x-content-type-options": "nosniff",
  "x-dns-prefetch-control": "off",
  "x-frame-options": "SAMEORIGIN",
  "cross-origin-resource-policy": "same-origin",
  // no-transform: Cloudflare's Rocket Loader would rewrite the widget's script into one the frame's CSP refuses to run.
  "cache-control": "private, no-cache, no-transform",
  "permissions-policy":
    "camera=(), microphone=(), geolocation=(), display-capture=(), usb=(), serial=(), hid=(), bluetooth=(), payment=(), publickey-credentials-get=()",
};

/** The frame's response; call it after the tunnel host's Access JWT check. HEAD gets empty body. */
export function genuiFrameResponse(method = "GET"): Response {
  return new Response(method === "HEAD" ? null : widgetFramePage(), {
    status: 200,
    headers: { ...widgetFrameHeaders, "content-type": "text/html; charset=utf-8" },
  });
}
