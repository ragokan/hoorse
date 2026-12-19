import type { Plugin } from "@opencode/plugin";
import { ownService, type OwnServiceClient } from "../runtime/own-service";
import { AnnotationError } from "./policy";
import { isRecord } from "../shared/record";
import { mkdir } from "node:fs/promises";
import { controlFolder } from "../shared/control-folder";
import { pluginService } from "../runtime/service";
import { serviceSubscription } from "../runtime/subscription";
import { diagnosticReason, reportProblemOnce } from "../runtime/problems";
import { Effect } from "effect";
import { scanEntries } from "../delegation/storage-scan";

const ownersPrefix = "annotations/side-chat-owners/";
// OpenCode's native router caps decoded params at 100 UTF-16 code units. A unit can
// take up to nine characters in an encoded path segment.
const maxSessionIDLength = 100;
const maxEncodedSessionIDLength = maxSessionIDLength * 9;
const forkPrefix = (forkID: string) => ownersPrefix + encodeURIComponent(forkID) + "/";
const ownerKey = (forkID: string, ownerID: string) =>
  forkPrefix(forkID) + encodeURIComponent(ownerID);
const serviceKey = Symbol.for("opencode-improved.side-chats.v1");
const globals = globalThis as typeof globalThis & { [serviceKey]?: { ready?: Promise<void> } };
const shared = (globals[serviceKey] ??= {});

function isRegistrationTime(value: unknown): value is number {
  // Previously inferred entries had a zero timestamp.
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

function isSessionID(value: unknown): value is string {
  // Native IDs start with "ses" and can contain characters that require encoding.
  return (
    typeof value === "string" &&
    value.startsWith("ses") &&
    value.length <= maxSessionIDLength &&
    !/[\uD800-\uDFFF]/u.test(value) &&
    encodeURIComponent(value).length <= maxEncodedSessionIDLength
  );
}

function parseOwnerKey(key: string) {
  const [fork, owner, extra] = key.slice(ownersPrefix.length).split("/");
  if (
    !fork ||
    !owner ||
    extra !== undefined ||
    fork.length > maxEncodedSessionIDLength ||
    owner.length > maxEncodedSessionIDLength
  )
    return undefined;
  try {
    const forkID = decodeURIComponent(fork);
    const ownerID = decodeURIComponent(owner);
    if (!isSessionID(forkID) || !isSessionID(ownerID)) return undefined;
    if (ownerKey(forkID, ownerID) === key) return { forkID, ownerID };
  } catch (error) {
    if (!(error instanceof URIError)) throw error;
  }
  return undefined;
}

async function watchSideChats(client: OwnServiceClient) {
  if (pluginService().closed) throw new Error("Side chat lifecycle service is closed");
  const directory = controlFolder();
  // Keep only service-owned handles: callbacks enter a fresh Location after idle eviction.
  shared.ready ??= serviceSubscription(
    pluginService(),
    async (signal, subscription) => {
      const reconcile = (input: { sessionID?: string; eventTime?: number }) =>
        client.rpc.call(
          {
            rpcID: "opencode-improved",
            method: "annotations.reconcile_side_chats",
            input,
            location: { directory },
          },
          { signal },
        );
      for await (const event of client.event.subscribe({
        types: ["session.archived", "session.deleted"],
        signal,
      })) {
        if (event.type === "server.connected") {
          subscription.ready();
          await reconcile({});
          subscription.reconciled();
        } else if (typeof event.data.sessionID === "string") {
          await reconcile({
            sessionID: event.data.sessionID,
            ...(typeof event.created === "number" ? { eventTime: event.created } : {}),
          });
        }
      }
    },
    {
      label: "Side chat lifecycle",
      delay: 1000,
      prepare: async () => {
        await mkdir(directory, { recursive: true });
      },
    },
  ).catch((error: unknown) => {
    shared.ready = undefined;
    throw error;
  });
  await shared.ready;
}

/** Each owner has a durable edge so writes across Locations cannot overwrite another owner. */
export function createSideChats(
  ctx: Plugin.Context,
  closeTab: (
    ownerID: string,
    forkID: string,
    signal: AbortSignal,
    shouldClose: () => Promise<boolean>,
  ) => Promise<unknown>,
) {
  async function* registrations(prefix: string, signal?: AbortSignal, onMalformed?: () => void) {
    for await (const { key, value } of scanEntries(ctx, prefix, { signal })) {
      const owners = isRegistrationTime(value) ? parseOwnerKey(key) : undefined;
      if (owners) yield { key, ...owners };
      else onMalformed?.();
    }
  }

  async function* ownersOf(forkID: string) {
    for await (const { ownerID } of registrations(forkPrefix(forkID))) yield ownerID;
  }

  function read(client: OwnServiceClient, sessionID: string, signal: AbortSignal) {
    return client.session.get({ sessionID }, { signal }).catch((error: unknown) => {
      if (!isRecord(error) || error._tag !== "SessionNotFoundError") throw error;
      return undefined;
    });
  }

  return {
    ownersOf,
    async resume() {
      const saved = await ctx.storage.scan({ prefix: ownersPrefix, limit: 1 });
      if (!saved.entries.length) return;
      void ownService()
        .then(watchSideChats)
        .catch((error: unknown) => {
          Effect.runSync(
            Effect.logWarning({ code: "side_chat.watch_failed", reason: diagnosticReason(error) }),
          );
        });
    },
    async open(parentID: string, forkID: string, signal: AbortSignal) {
      const openedAt = Date.now();
      const client = await ownService();
      const fork = await read(client, forkID, signal);
      if (!fork?.fork || fork.time.archived !== undefined)
        throw new AnnotationError("invalid_side_chat");
      let sourceID: string | undefined = fork.fork.sessionID;
      const seen = new Set<string>();
      while (sourceID !== parentID) {
        if (!sourceID || seen.has(sourceID)) throw new AnnotationError("invalid_side_chat");
        seen.add(sourceID);
        sourceID = (await read(client, sourceID, signal))?.parentID;
      }
      // Track before watching/committing so an archive racing the write is found by the first scan.
      await ctx.storage.set(ownerKey(forkID, parentID), openedAt);
      await watchSideChats(client);
    },
    async remove(ownerID: string, forkID: string) {
      await ctx.storage.remove(ownerKey(forkID, ownerID));
    },
    async reconcile(input: unknown, signal: AbortSignal) {
      const forkID =
        isRecord(input) && typeof input.sessionID === "string" ? input.sessionID : undefined;
      if (forkID !== undefined && !isSessionID(forkID)) return {};
      const eventTime =
        isRecord(input) && typeof input.eventTime === "number" ? input.eventTime : undefined;
      const client = await ownService();
      let reportedMalformed = false;
      function reportMalformed() {
        if (reportedMalformed) return;
        reportedMalformed = true;
        // Never retain the malformed IDs.
        reportProblemOnce(
          {
            code: "side_chat.invalid_reference",
            message: "Skipped a malformed stored Side chat reference.",
          },
          10 * 60_000,
        );
      }
      async function shouldClose(target: string, openedAt?: number) {
        // Close on the observed event even if restore has since landed, but leave a
        // newer explicit registration alone. This check runs under the owner's write lock.
        if (eventTime !== undefined) return openedAt === undefined || openedAt <= eventTime;
        const session = await read(client, target, signal);
        return !session || session.time.archived !== undefined;
      }
      const prefix = forkID === undefined ? ownersPrefix : forkPrefix(forkID);
      for await (const { key, forkID: target, ownerID } of registrations(
        prefix,
        signal,
        reportMalformed,
      )) {
        await closeTab(ownerID, target, signal, async () => {
          const openedAt = await ctx.storage.get(key);
          return isRegistrationTime(openedAt) && shouldClose(target, openedAt);
        });
      }
      return {};
    },
  };
}
