// Settings → Providers (`trustme.providers.list`, `trustme.provider.update`, `trustme.provider.test`): the model
// providers the household pays per use, Gemini AI (OpenCode's `google` provider) and the image models (`aigateway`, the host's
// AI Gateway). Anyone in the household may set Gemini AI's key; nobody reads one back: no reply, error or log line carries
// one. The gateway holds the upstream keys itself and takes any key, so it needs none: it is set up once the host has its
// address, and the household can't set a key for it.
//
// A key lives where the instance reads it: <root>/providers.json (host config the instance generator reads, 0600) and the
// instance's opencode.json (`providers.<id>.settings.apiKey`), which OpenCode reloads when it changes. Every other field of
// both files stays as it is. The image provider's address is host config.
//
// A test costs nothing: Gemini AI lists its models; the image provider gets a request without a prompt, which it refuses with
// 400 when it is reachable, 401/403 when it refuses the request (with the host's own key for it, if the host has one).
// The last result per provider is kept in <root>/daemon/provider-tests.json, and forgotten when the key changes.
import { join } from "node:path";
import { readJson, record, writeJson, type Json } from "./agent-settings-files";
import { AgentError } from "./agents";
import { GEMINI_AI_PROVIDER } from "../instance/config";

const GEMINI_MODELS = "https://generativelanguage.googleapis.com/v1beta/models?pageSize=1";
const TEST_TIMEOUT_MS = 20_000;
const KEY_MIN = 8;
const KEY_MAX = 512;
const ERROR_MAX = 200;
export const PROVIDER_IDS = ["google", "aigateway"] as const;
export type ProviderId = (typeof PROVIDER_IDS)[number];

export interface ProviderTestResult {
  ok: boolean;
  error?: string;
}

export interface ProviderView {
  id: ProviderId;
  /** Ready to use: Gemini AI's key is saved; the gateway's address is set. */
  configured: boolean;
  /** The household sets a key for it (Gemini AI); the gateway takes none. */
  needsKey: boolean;
  costsMoney: boolean;
  lastTest?: { ok: boolean; at: number; error?: string };
}

export interface ProvidersOptions {
  root: string;
  fetch?: typeof fetch;
  now?: () => number;
}

/** The gateway holds the upstream keys itself and takes any key: only Gemini AI needs one from the household. */
const needsKey = (id: ProviderId): boolean => id !== "aigateway";

const isProviderId = (value: unknown): value is ProviderId =>
  typeof value === "string" && (PROVIDER_IDS as readonly string[]).includes(value);

function parseKey(value: unknown): string {
  if (typeof value !== "string") throw new AgentError("Paste the key");
  const key = value.trim();
  if (!key) throw new AgentError("Paste the key");
  if (key.length < KEY_MIN || key.length > KEY_MAX || /\s/.test(key))
    throw new AgentError("That doesn't look like a key: check what was pasted");
  return key;
}

/** Text from a provider's answer, with the key cut out in case it echoes it. */
function answerText(text: string, key: string | undefined): string {
  return (key ? text.split(key).join("…") : text).replace(/\s+/g, " ").trim().slice(0, ERROR_MAX);
}

async function errorOf(response: Response, key: string | undefined): Promise<string> {
  const body = await response.text().catch(() => "");
  let message = "";
  try {
    const error = record(record(JSON.parse(body))?.error);
    message = typeof error?.message === "string" ? error.message : "";
  } catch {
    message = "";
  }
  const said = message ? `: ${answerText(message, key)}` : "";
  return `The provider answered ${response.status}${said}`;
}

export class Providers {
  private readonly configFile: string;
  private readonly instanceFile: string;
  private readonly testsFile: string;
  private readonly fetch: typeof fetch;
  private readonly now: () => number;

  constructor(options: ProvidersOptions) {
    this.configFile = join(options.root, "providers.json");
    this.instanceFile = join(options.root, "opencode", "config", "opencode", "opencode.json");
    this.testsFile = join(options.root, "daemon", "provider-tests.json");
    this.fetch = options.fetch ?? fetch;
    this.now = options.now ?? Date.now;
  }

  private entry(id: ProviderId): Json {
    return record(readJson(this.configFile)[id]) ?? {};
  }

  private keyOf(id: ProviderId): string | undefined {
    const key = this.entry(id).apiKey;
    return typeof key === "string" && key ? key : undefined;
  }

  private baseUrl(): string | undefined {
    const url = this.entry("aigateway").baseURL;
    return typeof url === "string" && /^https?:\/\//.test(url)
      ? url.replace(/\/+$/, "")
      : undefined;
  }

  private configured(id: ProviderId): boolean {
    return needsKey(id) ? !!this.keyOf(id) : !!this.baseUrl();
  }

  view(id: ProviderId): ProviderView {
    const last = record(readJson(this.testsFile)[id]);
    const lastTest =
      last && typeof last.at === "number"
        ? {
            ok: last.ok === true,
            at: last.at,
            ...(typeof last.error === "string" && last.error ? { error: last.error } : {}),
          }
        : undefined;
    return {
      id,
      configured: this.configured(id),
      needsKey: needsKey(id),
      costsMoney: false,
      ...(lastTest ? { lastTest } : {}),
    };
  }

  list(): { providers: ProviderView[] } {
    return { providers: PROVIDER_IDS.map((id) => this.view(id)) };
  }

  update(input: unknown): { provider: ProviderView } {
    const value = record(input) ?? {};
    if (!isProviderId(value.id)) throw new AgentError("No such provider");
    const id = value.id;
    if (!needsKey(id))
      throw new AgentError("AI Gateway needs no key: it holds the provider keys on this host");
    const key = parseKey(value.apiKey);
    // The instance's copy is checked first: a key the instance can't take is not saved anywhere.
    const instance = this.instanceWithKey(id, key);
    const config = readJson(this.configFile);
    writeJson(this.configFile, { ...config, [id]: { ...record(config[id]), apiKey: key } });
    writeJson(this.instanceFile, instance);
    const tests = readJson(this.testsFile);
    if (id in tests) {
      delete tests[id];
      writeJson(this.testsFile, tests);
    }
    return { provider: this.view(id) };
  }

  /** The instance's config with the key, keeping everything else; the Gemini AI entry is added when the instance has none yet. */
  private instanceWithKey(id: ProviderId, key: string): Json {
    const config = readJson(this.instanceFile);
    if (Object.keys(config).length === 0)
      throw new AgentError("This host's instance isn't set up yet");
    const providers = { ...record(config.providers) };
    const entry: Json = record(providers[id]) ?? GEMINI_AI_PROVIDER;
    providers[id] = { ...entry, settings: { ...record(entry.settings), apiKey: key } };
    return { ...config, providers };
  }

  async test(input: unknown): Promise<ProviderTestResult> {
    const id = record(input)?.id;
    if (!isProviderId(id)) throw new AgentError("No such provider");
    const key = this.keyOf(id);
    const probe = id === "google" ? key && this.probeNeon(key) : this.probeGateway(key);
    const result = probe
      ? await probe.catch((error: unknown) => ({
          ok: false,
          error: answerText(
            `The provider could not be reached: ${error instanceof Error ? error.message : String(error)}`,
            key,
          ),
        }))
      : { ok: false, error: "No key is saved for this provider" };
    const tests = readJson(this.testsFile);
    writeJson(this.testsFile, { ...tests, [id]: { ...result, at: this.now() } });
    return result;
  }

  private async probeNeon(key: string): Promise<ProviderTestResult> {
    const response = await this.fetch(GEMINI_MODELS, {
      headers: { "x-goog-api-key": key },
      signal: AbortSignal.timeout(TEST_TIMEOUT_MS),
      redirect: "error",
    });
    return response.ok ? { ok: true } : { ok: false, error: await errorOf(response, key) };
  }

  /** The gateway needs no key; a key the host has for it anyway goes along, as the instance sends it. */
  private async probeGateway(key: string | undefined): Promise<ProviderTestResult> {
    const base = this.baseUrl();
    if (!base) return { ok: false, error: "The image provider's address isn't set on this host" };
    // No prompt: the provider refuses the request, so nothing is generated or billed.
    const response = await this.fetch(base + "/images/generations", {
      method: "POST",
      headers: key
        ? { Authorization: `Bearer ${key}`, "Content-Type": "application/json" }
        : { "Content-Type": "application/json" },
      body: "{}",
      signal: AbortSignal.timeout(TEST_TIMEOUT_MS),
      redirect: "error",
    });
    if (response.status === 401 || response.status === 403)
      return { ok: false, error: await errorOf(response, key) };
    if (response.status === 400 || response.status === 422 || response.ok) return { ok: true };
    return { ok: false, error: await errorOf(response, key) };
  }
}
