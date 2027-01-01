// The waiting requests of one host: what each would do, read once and shared by the sidebar, the Dashboard and the chat, and
// the answers on their way, so a request is answered once however many places show it.
import { signal, untracked, type Signal } from "nsh";
import { ApiError, isAutomationWake, type FormInfo, type HostStore, type MessageInfo, type PermissionDecision, type PermissionRequest, type SessionInfo } from "../../core";
import { perHost } from "../../core/ext";
import { messageAuthor } from "../people/store";
import { readGoogle } from "../settings/rpc";

/** The tool call behind a request, and whose turn it is. */
export interface RequestContent {
  phase: "loading" | "ready" | "failed";
  /** The call's input; undefined when the request names no call. */
  input?: unknown;
  /** The person whose message started the turn: their Google account is the one used. Undefined: the one the helper's settings name. */
  author?: string;
  /** The turn's start was not found, so nobody can say here whose Google account is used. */
  authorUnknown?: boolean;
  /** The reader's own Google address, for an email. */
  address?: string;
}

const LOADING: RequestContent = { phase: "loading" };
const FAILED: RequestContent = { phase: "failed" };
/** How far back a turn's first message is looked for; an older one leaves the account unknown. */
const TURN_MESSAGES = 50;
/** A request can arrive a moment before its call is saved: one more look after this. */
const SAVE_MS = 1_000;
/** How many sessions up the author is looked for: the plugin's own limit. */
const MAX_PARENTS = 8;

export class TrustmeRequests {
  private readonly contents = new Map<string, Signal<RequestContent>>();
  /** The reads on their way, one for each content. */
  private readonly reads = new Map<Signal<RequestContent>, Promise<void>>();
  private readonly sending = signal<Readonly<Record<string, PermissionDecision>>>({});
  private recovering = false;
  private recoverAgain = false;

  constructor(private readonly host: HostStore) {}

  /** What the request would do (tracked); the first look starts the read. */
  content(request: PermissionRequest): RequestContent {
    let held = this.contents.get(request.id);
    if (!held) {
      held = signal<RequestContent>(LOADING);
      this.contents.set(request.id, held);
      void this.read(request, held);
    }
    return held();
  }

  /** The host's waiting requests (tracked). One that has left is forgotten: its id could come back for another call. */
  pending(): PermissionRequest[] {
    const requests = this.host.allPermissions();
    const ids = new Set(requests.map((request) => request.id));
    for (const id of this.contents.keys()) if (!ids.has(id)) this.contents.delete(id);
    return requests;
  }

  retry(request: PermissionRequest): void {
    const held = this.contents.get(request.id);
    if (!held || untracked(held).phase !== "failed") return;
    held.set(LOADING);
    void this.read(request, held);
  }

  /**
   * Reads again what failed (recover.tsx says when). The card keeps its words and Try again until the answer is there. The
   * list this device holds can be from before the host went away, so the host says first which requests still wait.
   */
  async recover(): Promise<void> {
    this.recoverAgain = true;
    if (this.recovering) return;
    this.recovering = true;
    try {
      while (this.recoverAgain) {
        this.recoverAgain = false;
        // One that is on its way can still fail for the same reason.
        await Promise.all(this.reads.values());
        const sessions = new Set(this.failed().map((request) => request.sessionID));
        await Promise.all([...sessions].map((sessionID) => this.recoverSession(sessionID)));
      }
    } finally {
      this.recovering = false;
    }
  }

  private async recoverSession(sessionID: string): Promise<void> {
    const waiting = await this.host.api.listPermissions(sessionID).catch(() => []);
    // One that was answered, or asked for with Try again, while the host was asked is no longer among the failed.
    const still = this.failed().filter((request) => request.sessionID === sessionID && waiting.some((entry) => entry.id === request.id));
    await Promise.all(still.map((request) => this.read(request, this.contents.get(request.id)!)));
  }

  /** The waiting requests whose last read failed, without those whose answer is on its way. */
  private failed(): PermissionRequest[] {
    return untracked(() => this.pending().filter((request) => this.contents.get(request.id)?.().phase === "failed" && !this.sending()[request.id]));
  }

  /** One read at a time for each content; it never throws. */
  private read(request: PermissionRequest, held: Signal<RequestContent>): Promise<void> {
    let read = this.reads.get(held);
    if (!read) {
      read = this.load(request, held).finally(() => this.reads.delete(held));
      this.reads.set(held, read);
    }
    return read;
  }

  private async load(request: PermissionRequest, held: Signal<RequestContent>): Promise<void> {
    const source = request.source;
    if (source?.type !== "tool") return held.set({ phase: "ready" });
    try {
      const [call, author, address] = await Promise.all([
        this.call(request.sessionID, source).then((found) => found ?? new Promise((done) => setTimeout(done, SAVE_MS)).then(() => this.call(request.sessionID, source))),
        this.author(request.sessionID, source.messageID),
        request.action.startsWith("gmail_") ? readGoogle(this.host.api).then((google) => google.connection?.email, () => undefined) : undefined,
      ]);
      held.set(call ? { phase: "ready", input: call.input, ...author, ...(address ? { address } : {}) } : FAILED);
    } catch (error) {
      console.warn("[trustme] a request could not be read", error);
      held.set(FAILED);
    }
  }

  /** The tool call the request names, or undefined while its message has none. */
  private async call(sessionID: string, source: { messageID: string; id: string }): Promise<{ input: unknown } | undefined> {
    const message = await this.host.api.getMessage(sessionID, source.messageID).catch((error: unknown) => {
      if (error instanceof ApiError && error.status === 404) return undefined;
      throw error;
    });
    const part = message?.type === "assistant" ? message.content.find((item) => item.type === "tool" && item.id === source.id) : undefined;
    return part?.type === "tool" ? { input: part.state.input } : undefined;
  }

  /**
   * The person who wrote the message the turn answers, as trustme/opencode-plugin/src/settings/author.ts finds it: a
   * subagent's turn is its parent's. That reads the whole context, this only its newest messages.
   */
  private async author(sessionID: string, before: string): Promise<Pick<RequestContent, "author" | "authorUnknown">> {
    let current: string | undefined = sessionID;
    let until = Infinity;
    for (let depth = 0; depth < MAX_PARENTS && current; depth++) {
      const [session, page]: [SessionInfo, { data: MessageInfo[] }] = await Promise.all([
        untracked(() => this.host.session(current!)) ?? this.host.api.getSession(current),
        this.host.api.listMessages(current, { limit: TURN_MESSAGES, order: "desc" }),
      ]);
      const at = page.data.findIndex((message) => (depth === 0 ? message.id === before : (message.time?.created ?? 0) <= until));
      const turn = at < 0 ? [] : page.data.slice(at);
      if (depth === 0) until = turn[0]?.time?.created ?? until;
      const first = turn.find((message) => message.type === "user" || message.type === "compaction" || isAutomationWake(message));
      const author = messageAuthor(first?.metadata);
      if (author) return { author };
      // Not among the newest messages, or summed up since: the plugin may still know, this app does not.
      if (first?.type === "compaction" || (!first && page.data.length >= TURN_MESSAGES) || (depth === 0 && at < 0)) return { authorUnknown: true };
      current = session.parentID;
    }
    return {};
  }

  /** The answer on its way for a request, or undefined (tracked). */
  answering(id: string): PermissionDecision | undefined {
    return this.sending()[id];
  }

  /** Sends the answer to this request, once; a second press while it is on its way does nothing. */
  async answer(request: PermissionRequest, decision: PermissionDecision): Promise<void> {
    if (untracked(this.sending)[request.id]) return;
    this.sending.set({ ...untracked(this.sending), [request.id]: decision });
    try {
      await this.host.replyPermission(request, decision);
    } finally {
      const { [request.id]: _sent, ...rest } = untracked(this.sending);
      this.sending.set(rest);
    }
  }
}

/** One store per host store. */
export const trustmeRequests = perHost((host: HostStore) => new TrustmeRequests(host));

/** A question's words, and what else it says about itself. OpenCode's own questions have a short heading for a title and ask in the description; others ask in the title. */
export function questionWords(form: FormInfo): { words: string; more?: string } {
  const field = form.fields[0];
  const title = field?.title ?? form.title;
  const description = field && "description" in field ? field.description : undefined;
  const [words, more] = !description || title?.trim().endsWith("?") ? [title, description] : [description, title];
  return { words: words ?? "It has a question for you.", ...(more && !words?.toLowerCase().includes(more.toLowerCase()) ? { more } : {}) };
}
