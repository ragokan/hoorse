// The waiting requests of one host: what each would do, read once and shared by the sidebar, the Dashboard and the chat, and
// the answers on their way, so a request is answered once however many places show it.
import { signal, untracked, type Signal } from "nsh";
import { ApiError, isAutomationWake, type FormInfo, type HostStore, type MessageInfo, type PermissionDecision, type PermissionRequest } from "../../core";
import { perHost } from "../../core/ext";
import { messageAuthor } from "../people/store";
import { readGoogle } from "../settings/rpc";

/** The tool call behind a request, and whose turn it is. */
export interface RequestContent {
  phase: "loading" | "ready" | "failed";
  /** The call's input; undefined when the request names no call. */
  input?: unknown;
  /** The person whose message started the turn: their Google account is the one used. Undefined when nobody's is known. */
  author?: string;
  /** The reader's own Google address, for an email. */
  address?: string;
}

const LOADING: RequestContent = { phase: "loading" };
/** How far back a turn's first message is looked for. */
const TURN_MESSAGES = 50;
/** A request can arrive a moment before its call is saved: one more look after this. */
const SAVE_MS = 1_000;

export class TrustmeRequests {
  private readonly contents = new Map<string, Signal<RequestContent>>();
  private readonly sending = signal<Readonly<Record<string, PermissionDecision>>>({});

  constructor(private readonly host: HostStore) {}

  /** What the request would do (tracked); the first look starts the read. */
  content(request: PermissionRequest): RequestContent {
    let held = this.contents.get(request.id);
    if (!held) {
      const pending = new Set(untracked(() => this.host.allPermissions()).map((entry) => entry.id));
      for (const id of this.contents.keys()) if (!pending.has(id)) this.contents.delete(id);
      held = signal<RequestContent>(LOADING);
      this.contents.set(request.id, held);
      void this.read(request, held);
    }
    return held();
  }

  retry(request: PermissionRequest): void {
    const held = this.contents.get(request.id);
    if (!held || untracked(held).phase !== "failed") return;
    held.set(LOADING);
    void this.read(request, held);
  }

  private async read(request: PermissionRequest, held: Signal<RequestContent>): Promise<void> {
    const source = request.source;
    if (source?.type !== "tool") return held.set({ phase: "ready" });
    try {
      const [call, author, address] = await Promise.all([
        this.call(request.sessionID, source).then((found) => found ?? new Promise((done) => setTimeout(done, SAVE_MS)).then(() => this.call(request.sessionID, source))),
        this.author(request.sessionID, source.messageID),
        request.action.startsWith("gmail_") ? readGoogle(this.host.api).then((google) => google.connection?.email, () => undefined) : undefined,
      ]);
      held.set(call ? { phase: "ready", input: call.input, ...(author ? { author } : {}), ...(address ? { address } : {}) } : { phase: "failed" });
    } catch (error) {
      console.warn("[trustme] a request could not be read", error);
      held.set({ phase: "failed" });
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

  /** The person who wrote the message the turn answers; as trustme/opencode-plugin/src/settings/author.ts finds it. */
  private async author(sessionID: string, before: string): Promise<string | undefined> {
    const page = await this.host.api.listMessages(sessionID, { limit: TURN_MESSAGES, order: "desc" });
    const at = page.data.findIndex((message) => message.id === before);
    const first = at < 0 ? undefined : page.data.slice(at).find((message: MessageInfo) => message.type === "user" || isAutomationWake(message));
    return messageAuthor(first?.metadata) ?? undefined;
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
