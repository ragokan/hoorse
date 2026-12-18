import { afterEach, beforeEach, describe, expect, test } from "nsh/test";
import { ArkErrors, TraversalError } from "arktype/runtime";
import { adler32, COMPRESSED_TEXT_OPCODE } from "@hoorse/protocol/binary-frames/compressed-text";
import { parseServerInfoStatusPayload, WSHelloMessageSchema } from "@hoorse/protocol/messages";
import { assertPrecompiled } from "@hoorse/protocol/precompiled";
import { validateWSOutboundMessage } from "@hoorse/protocol/validation/ws-outbound";
import { clientInfoOf, helloClientInfo, platformLabel, setMachineNameReader } from "./client-info";
import { HoorseCrypto } from "hoorse-crypto";
import { textFrameReaders, useNativeTextFrames } from "./text-frames";
import { parseFolderPolicy } from "../ext/mcp/folder-policy";
import { parseOpenCodeUsage } from "../ext/usage/opencode";
import { parseUsagePreferences } from "../ext/usage/preferences";
import { parseSideChatArchived, readSideChats } from "../model/side-chat";
import { signature, suites } from "../schema-parity.cases";
import { jobUpdate } from "../stores/background-jobs";
import type { SessionInfo } from "../types";

describe("client wire", () => {
  afterEach(() => setMachineNameReader(null));

  describe("the wire validators on QuickJS", () => {
    test("hello and server_info preserve optional fields and apply their own validation rules", () => {
      assertPrecompiled("Hoorse wire test");
      const hello = { type: "hello", protocolVersion: 2, clientId: "phone", clientType: "mobile" };
      const checked = WSHelloMessageSchema.assert({ ...hello, check: undefined, extra: true });
      expect(Object.hasOwn(checked, "check")).toBe(true);
      expect(Object.hasOwn(checked, "extra")).toBe(false);
      expect(() => WSHelloMessageSchema.assert({ ...hello, clientId: "" })).toThrow(TraversalError);

      const payload = {
        status: "server_info",
        serverId: "  srv-fixture ",
        version: " 0.9.1 ",
        permissions: ["daemon.read"],
        deleteMovesToTrash: true,
      };
      expect(parseServerInfoStatusPayload(payload)).toEqual({
        ...payload,
        serverId: "srv-fixture",
        version: "0.9.1",
      });
      expect(parseServerInfoStatusPayload({ ...payload, serverId: " " })).toBeNull();
      expect(parseServerInfoStatusPayload({ ...payload, deleteMovesToTrash: "yes" })).toBeNull();
      // An optional field the daemon omits is not added, and the payload still parses.
      expect(
        parseServerInfoStatusPayload({
          status: "server_info",
          serverId: "srv-minimal",
          permissions: ["files.read"],
        }),
      ).toEqual({
        status: "server_info",
        serverId: "srv-minimal",
        permissions: ["files.read"],
      });
      // A hostname or version of another type is a malformed server_info, not a null.
      expect(parseServerInfoStatusPayload({ ...payload, hostname: 7 })).toBeNull();
    });

    test("session messages keep native data and report invalid fields as ArkErrors", () => {
      const data = { nativeField: { details: ["kept as sent"] } };
      const response = {
        type: "opencode.call.response",
        payload: { requestId: "call-1", status: 200, headers: {}, body: { encoding: "json", data }, error: null },
      };
      const frame = { type: "session", message: response };
      const native = validateWSOutboundMessage(frame);
      if (!native.success) throw native.error;
      expect(native.data).toEqual(frame);
      if (
        native.data.type !== "session" ||
        native.data.message.type !== "opencode.call.response" ||
        native.data.message.payload.body.encoding !== "json"
      ) throw new Error("Expected a native JSON response");
      expect(native.data.message.payload.body.data).toBe(data);

      const payload = { requestId: "dirs-1", directories: ["/work"], error: null };
      const directories = {
        type: "session",
        extra: true,
        message: { type: "directory_suggestions_response", payload },
      };
      const parsed = validateWSOutboundMessage(directories);
      if (!parsed.success) throw parsed.error;
      expect(parsed.data).toEqual({
        type: "session",
        message: { type: "directory_suggestions_response", payload: { ...payload, entries: [] } },
      });
      expect(Object.hasOwn(payload, "entries")).toBe(false);

      const invalid = validateWSOutboundMessage({
        ...frame,
        message: { ...response, payload: { ...response.payload, status: "200" } },
      });
      if (invalid.success) throw new Error("Accepted a string response status");
      expect(invalid.error instanceof ArkErrors).toBe(true);
      expect(invalid.error.issues[0]?.path.join(".")).toBe("message.payload.status");
      expect(validateWSOutboundMessage({ ...frame, message: { ...response, type: "invalid" } }).success).toBe(false);
    });
  });

  describe("hello clientInfo", () => {
    test("the desktop app names itself by its machine and OS version, a phone by its kind", async () => {
      expect(platformLabel("studio", { os: "macos", version: "26.1", idiom: "desktop" })).toEqual({
        deviceName: "studio",
        platform: "desktop",
        osVersion: "macOS 26.1",
      });
      expect(platformLabel(null, { os: "ios", version: "18.2", idiom: "pad" })).toEqual({ deviceName: "iPad", platform: "ios", osVersion: "18.2" });
      expect(platformLabel("ignored", { os: "ios", version: "18.2", idiom: "phone" }).deviceName).toBe("iPhone");
      // NSH gives Android's API level; the label says the release.
      expect(platformLabel(null, { os: "android", version: "35", idiom: "phone" })).toEqual({ deviceName: null, platform: "android", osVersion: "15" });
      expect(platformLabel(null, { os: "android", version: "40", idiom: "pad" }).osVersion).toBe("40");
      let reads = 0;
      setMachineNameReader(async () => {
        reads++;
        return "studio";
      });
      // This device's label, whatever `nsh test` runs as.
      expect(await helloClientInfo()).toEqual(clientInfoOf(platformLabel("studio")));
      // Read once per run.
      await helloClientInfo();
      expect(reads).toBe(1);
    });

    test("a failed read names the device by its platform only, and every field is clamped", async () => {
      setMachineNameReader(async () => {
        throw new Error("osascript is not allowed");
      });
      expect(await helloClientInfo()).toEqual(clientInfoOf(platformLabel(null)));
      const long = clientInfoOf({ deviceName: "x".repeat(300), platform: "p".repeat(100), osVersion: "v".repeat(200) });
      expect([long.name?.length, long.platform?.length, long.osVersion?.length]).toEqual([128, 64, 128]);
      expect(platformLabel("  ", { os: "macos", version: "26.1", idiom: "desktop" }).deviceName).toBe(null);
    });
  });

  /** A compressed text frame of stored (uncompressed) DEFLATE blocks, ending in a sync flush. */
  function storedFrame(text: string): Uint8Array {
    const bytes = new TextEncoder().encode(text);
    const checksum = adler32(bytes);
    const frame = new Uint8Array(9 + 5 + bytes.length + 1);
    const view = new DataView(frame.buffer);
    frame[0] = COMPRESSED_TEXT_OPCODE;
    view.setUint32(1, bytes.length);
    view.setUint32(5, checksum);
    // A stored block that isn't the last: BFINAL 0, BTYPE 00, then LEN and NLEN little-endian.
    frame[9] = 0;
    view.setUint16(10, bytes.length, true);
    view.setUint16(12, ~bytes.length & 0xffff, true);
    frame.set(bytes, 14);
    // The sync flush's empty stored block, without its last four bytes (SYNC_FLUSH_TAIL).
    frame[14 + bytes.length] = 0;
    return frame;
  }

  /**
   * Two frames of one socket as the daemon's TextFrameCompressor writes them (node:zlib's raw deflate, a sync flush, the first
   * frame's text as the second's dictionary): hex of header and blocks, for `DAEMON_TEXTS`.
   */
  const DAEMON_FRAMES = [
    "2000000118042368a8aa562aa92c4855b2522a4e2d2ececccfd32b49ad28d14b49cd294954d25182d0564a39f945a9b90a9905c5a5b90a2381ad540b00",
    "20000001968e2a9a3daa1e0d1785c1131f87577e983fa341a91600",
  ].map((hex) => Uint8Array.from(hex.match(/../g)!, (byte) => parseInt(byte, 16)));
  const DAEMON_TEXTS = ["lorem ipsum ".repeat(20), "lorem ipsum ".repeat(30) + "é😀"].map((delta) => JSON.stringify({ type: "session.text.delta", delta }));

  describe("compressed text frames", () => {
    beforeEach(() => useNativeTextFrames(HoorseCrypto));
    afterEach(() => useNativeTextFrames(null));

    test("a connection offers no reader without the native module", () => {
      useNativeTextFrames(null);
      expect(textFrameReaders()).toBeUndefined();
    });

    test("frames the daemon deflated read back over the connection's window", async () => {
      const reader = textFrameReaders()!();
      expect(await reader.read(DAEMON_FRAMES[0]!)).toBe(DAEMON_TEXTS[0]!);
      expect(await reader.read(DAEMON_FRAMES[1]!)).toBe(DAEMON_TEXTS[1]!);
      // The second frame points back into the first's text, so a new connection can't read it first.
      expect(() => textFrameReaders()!().read(DAEMON_FRAMES[1]!)).toThrow();
    });

    test("a connection's reader returns each frame's text, UTF-8 included", async () => {
      const reader = textFrameReaders()!();
      expect(await reader.read(storedFrame('{"type":"session.text.delta","delta":"héllo"}'))).toBe('{"type":"session.text.delta","delta":"héllo"}');
      expect(await reader.read(storedFrame("second ✓"))).toBe("second ✓");
    });

    test("a frame it can't read fails, and so does every frame after it", async () => {
      const reader = textFrameReaders()!();
      const bad = storedFrame("tampered");
      bad[5] ^= 0xff;
      expect(() => reader.read(bad)).toThrow("Compressed text checksum mismatch");
      expect(() => reader.read(storedFrame("fine"))).toThrow("An earlier frame on this socket failed");
      // A new connection starts a new reader.
      expect(await textFrameReaders()!().read(storedFrame("fine"))).toBe("fine");
    });
  });
});

describe("schema parity", () => {
  const REJECT = "reject";

  /** What parsing `input` gives, as a signature, or "reject". */
  const subjects: Record<string, (input: unknown) => string> = {
    job: (data) => {
      const info = jobUpdate({ type: "experimental.job.updated", data });
      return info === undefined ? REJECT : signature(info);
    },
    usage: (reply) => {
      try {
        return signature(parseOpenCodeUsage(reply));
      } catch {
        return REJECT;
      }
    },
    preferences: (stored) => signature(parseUsagePreferences(stored)),
    folder: (policy) => {
      try {
        return signature(parseFolderPolicy(policy));
      } catch {
        return REJECT;
      }
    },
    annotation: (annotation) => {
      const session = { id: "s", metadata: { "opencode-improved": annotation } } as unknown as SessionInfo;
      const state = readSideChats(session, "s");
      return state.phase === "error" ? REJECT : signature(state.data);
    },
    archived: (reply) => {
      try {
        return signature(parseSideChatArchived(reply));
      } catch {
        return REJECT;
      }
    },
  };

  for (const [name, cases] of Object.entries(suites)) {
    describe(name, () => {
      for (const [label, input, expected] of cases) {
        test(label, () => {
          expect(subjects[name]!(input())).toBe(expected);
        });
      }
    });
  }

  // The cases carry `__proto__` keys whose values hold `polluted`: a parse must not have taken them for a
  // prototype, here or on a result (a result's own prototype shows as "class" in its signature).
  test("no parse reached Object.prototype", () => {
    expect(Object.keys(Object.prototype)).toEqual([]);
    expect(({} as Record<string, unknown>)["polluted"]).toBeUndefined();
  });
});
