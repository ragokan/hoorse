// Settings → Providers (`trustme.providers.list`, `trustme.provider.update`, `trustme.provider.test`): the model
// providers the household pays per use, Neon (OpenCode's `google` provider) and the image models (`bifrost`, the host's
// model gateway). Anyone in the household may set a key; nobody reads one back: no reply, error or log line carries one.
//
// A key lives where the instance reads it: <root>/providers.json (host config the instance generator reads, 0600) and the
// instance's opencode.json (`providers.<id>.settings.apiKey`), which OpenCode reloads when it changes. Every other field of
// both files stays as it is. The image provider's address is host config: a key alone can't set it up.
//
// A test costs nothing: Neon lists its models; the image provider gets a request without a prompt, which it refuses with
// 400 when it is reachable and takes the key, 401/403 when it refuses the key (the gateway holds the upstream keys itself
// and takes any key). The last result per provider is kept in <root>/daemon/provider-tests.json, and forgotten when the
// key changes.
import { join } from "node:path";
import { readJson, record, writeJson, type Json } from "./agent-settings-files";
import { AgentError } from "./agents";

const GEMINI_MODELS = "https://generativelanguage.googleapis.com/v1beta/models?pageSize=1";
const TEST_TIMEOUT_MS = 20_000;
const KEY_MIN = 8;
const KEY_MAX = 512;
const ERROR_MAX = 200;
export const PROVIDER_IDS = ["google", "bifrost"] as const;
export type ProviderId = (typeof PROVIDER_IDS)[number];

export interface ProviderTestResult {
  ok: boolean;
  error?: string;
}

export interface ProviderView {
  id: ProviderId;
  configured: boolean;
  costsMoney: boolean;
  lastTest?: { ok: boolean; at: number; error?: string };
}

export interface ProvidersOptions {
  root: string;
  fetch?: typeof fetch;
  now?: () => number;
}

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
function answerText(text: string, key: string): string {
  return text.split(key).join("…").replace(/\s+/g, " ").trim().slice(0, ERROR_MAX);
}

async function errorOf(response: Response, key: string): Promise<string> {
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
    const url = this.entry("bifrost").baseURL;
    return typeof url === "string" && /^https?:\/\//.test(url)
      ? url.replace(/\/+$/, "")
      : undefined;
  }

  private configured(id: ProviderId): boolean {
    return !!this.keyOf(id) && (id !== "bifrost" || !!this.baseUrl());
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
    const key = parseKey(value.apiKey);
    if (id === "bifrost" && !this.baseUrl())
      throw new AgentError("The image provider's address isn't set on this host yet");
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

  /** The instance's config with the key, keeping everything else; Neon's entry is added when the instance has none yet. */
  private instanceWithKey(id: ProviderId, key: string): Json {
    const config = readJson(this.instanceFile);
    if (Object.keys(config).length === 0)
      throw new AgentError("This host's instance isn't set up yet");
    const providers = { ...record(config.providers) };
    const current = record(providers[id]);
    if (!current && id === "bifrost")
      throw new AgentError("The image provider isn't set up in this host's instance yet");
    const entry = current ?? { name: "Neon" };
    providers[id] = { ...entry, settings: { ...record(entry.settings), apiKey: key } };
    return { ...config, providers };
  }

  async test(input: unknown): Promise<ProviderTestResult> {
    const id = record(input)?.id;
    if (!isProviderId(id)) throw new AgentError("No such provider");
    const key = this.keyOf(id);
    const result = key
      ? await this.probe(id, key).catch((error: unknown) => ({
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

  private async probe(id: ProviderId, key: string): Promise<ProviderTestResult> {
    const signal = AbortSignal.timeout(TEST_TIMEOUT_MS);
    if (id === "google") {
      const response = await this.fetch(GEMINI_MODELS, {
        headers: { "x-goog-api-key": key },
        signal,
        redirect: "error",
      });
      return response.ok ? { ok: true } : { ok: false, error: await errorOf(response, key) };
    }
    const base = this.baseUrl();
    if (!base) return { ok: false, error: "The image provider's address isn't set on this host" };
    // No prompt: the provider checks the key first and then refuses the request, so nothing is generated or billed.
    const response = await this.fetch(base + "/images/generations", {
      method: "POST",
      headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
      body: "{}",
      signal,
      redirect: "error",
    });
    if (response.status === 401 || response.status === 403)
      return { ok: false, error: await errorOf(response, key) };
    if (response.status === 400 || response.status === 422 || response.ok) return { ok: true };
    return { ok: false, error: await errorOf(response, key) };
  }
}
