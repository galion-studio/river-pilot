import type { ModelOption, ProviderConfig } from './types';

/** Where the local llama-server on this computer listens (`models\start-local-llm.ps1`). */
export const LOCAL_LLM_URL = 'http://127.0.0.1:8090';

/** The provider the local server's models are offered under when no configured provider serves it. */
export const LOCAL_PROVIDER = 'local';

/** How long the picker waits for the local server to answer before calling it down. */
export const LOCAL_PROBE_TIMEOUT_MS = 800;

/**
 * Whether the picker asks the local server at all. The menu's own tests (vitest
 * runs with MODE `test`) render the picker with no local server and no say
 * over the port it would listen on, so there nothing is asked and no LOCAL
 * group is shown; in a real window and in the lab it is.
 */
export const LOCAL_PROBE_ENABLED = import.meta.env.MODE !== 'test';

/** The picker's group for the models that run on this computer's own GPU. */
export const LOCAL_GROUP = 'local';

/** That group's heading in the left list. */
export const LOCAL_GROUP_NAME = 'LOCAL';

/** The section `rankModels` gives the LOCAL group's rows. */
export const LOCAL_SECTION = `provider:${LOCAL_GROUP}`;

/** What the LOCAL heading says beside it. */
export const LOCAL_SUBTITLE = 'this computer · GPU';

/** The row the list shows in the LOCAL group while the local server does not answer. */
export const LOCAL_DOWN_ROW = 'Local models — start the local server (models\\start-local-llm.ps1)';

/** The window a locally served model is taken to run with when the server does not say. */
export const LOCAL_CONTEXT_WINDOW = 4096;

/**
 * One model the local llama-server serves: the id it answers to, how the
 * picker reads it, and where it is served.
 */
export type LocalModel = {
  id: string;
  name: string;
  url: string;
  provider: string;
  /** The window the server runs it with, when it says (`meta.n_ctx` of llama.cpp). */
  contextWindow?: number;
};

/** Whether the local server answered: `ok` with models to offer, else `down`. */
export type LocalState = 'ok' | 'down';

export function localStateOf(models: readonly LocalModel[]): LocalState {
  return models.length ? 'ok' : 'down';
}

/** The names the picker shows for locally served models, by the id the server gives them. */
const LOCAL_NAMES: Record<string, string> = {
  'qwen3.5-0.8b-mtp': 'Qwen3.5 0.8B MTP',
};

const FAMILY_NAMES: Record<string, string> = {
  qwen: 'Qwen',
  llama: 'Llama',
  gemma: 'Gemma',
  mistral: 'Mistral',
  phi: 'Phi',
  deepseek: 'DeepSeek',
  glm: 'GLM',
  gpt: 'GPT',
  kimi: 'Kimi',
  grok: 'Grok',
  granite: 'Granite',
  smollm: 'SmolLM',
  olmo: 'OLMo',
};

const WORD_NAMES: Record<string, string> = {
  mtp: 'MTP',
  gguf: 'GGUF',
  moe: 'MoE',
  vl: 'VL',
  instruct: 'Instruct',
  thinking: 'Thinking',
  reasoning: 'Reasoning',
  coder: 'Coder',
  chat: 'Chat',
  mini: 'Mini',
  tiny: 'Tiny',
  base: 'Base',
  it: 'IT',
};

/**
 * How the picker reads a model id the local server serves: `qwen3.5-0.8b-mtp`
 * reads "Qwen3.5 0.8B MTP (local)", and any other id reads alike from its
 * words (`llama-3.2-3b-instruct` -> "Llama 3.2 3B Instruct (local)").
 */
export function localDisplayName(id: string): string {
  return `${localName(id)} (local)`;
}

/** The name alone, without the "(local)" the picker's rows add (the right pane's heading). */
export function localName(id: string): string {
  const served = id.slice(id.lastIndexOf('/') + 1);
  const known = LOCAL_NAMES[served.toLowerCase()];
  if (known) return known;
  const words: string[] = [];
  for (const part of served.toLowerCase().split(/[-_:]+/)) {
    if (!part) continue;
    const family = part.match(/^([a-z]+)(\d[\d.]*[a-z]?)$/);
    const size = part.match(/^(\d+(?:\.\d+)?)([bm])$/);
    if (family && FAMILY_NAMES[family[1]])
      words.push(`${FAMILY_NAMES[family[1]]}${family[2].toUpperCase()}`);
    else if (FAMILY_NAMES[part]) words.push(FAMILY_NAMES[part]);
    else if (size) words.push(`${size[1]}${size[2].toUpperCase()}`);
    else if (WORD_NAMES[part]) words.push(WORD_NAMES[part]);
    else words.push(part.charAt(0).toUpperCase() + part.slice(1));
  }
  return words.join(' ') || id;
}

/**
 * Whether `query` reads as part of a local model's display name or its id:
 * the list's own search reads ids alike, and the display name ("Qwen3.5 0.8B
 * MTP (local)") is what the user sees, so each of its words finds the model.
 */
export function localNameMatches(id: string, query: string): boolean {
  const plain = (text: string) => text.toLowerCase().replace(/[^a-z0-9]+/g, '');
  const words = query.split(/\s+/).map(plain).filter(Boolean);
  if (!words.length) return false;
  const name = plain(localDisplayName(id));
  const reference = plain(id);
  return words.every((word) => name.includes(word) || reference.includes(word));
}

/**
 * The provider id the local server's models are offered under: the configured
 * provider that already serves `LOCAL_LLM_URL`, else `LOCAL_PROVIDER`. A thread
 * stores `<provider>/<model>` and the daemon routes it by that provider, so a
 * model offered here names the provider the configuration has for the server.
 */
export function localProvider(
  providers: readonly Pick<ProviderConfig, 'id' | 'baseUrl'>[],
): string {
  const local = new URL(LOCAL_LLM_URL);
  const loopback = (host: string) =>
    host === '127.0.0.1' || host === 'localhost' || host === '[::1]';
  for (const provider of providers) {
    try {
      const url = new URL(provider.baseUrl);
      if (url.port === local.port && (url.hostname === local.hostname || loopback(url.hostname)))
        return provider.id;
    } catch {
      // A base URL that does not parse serves nothing here.
    }
  }
  return LOCAL_PROVIDER;
}

/**
 * The picker's entry for a locally served model: `<provider>/<served>` as a
 * thread stores it, under the LOCAL heading, taking no reasoning effort
 * (llama-server has none) and the server's own window as its only one.
 */
export function localModelOption(model: LocalModel, provider = model.provider): ModelOption {
  return {
    id: `${provider}/${model.id}`,
    model: model.id,
    provider,
    providerName: 'Local',
    group: LOCAL_GROUP,
    groupName: LOCAL_GROUP_NAME,
    api: 'chat',
    efforts: [],
    defaultContextWindow: model.contextWindow ?? LOCAL_CONTEXT_WINDOW,
  };
}

/** Whether `model` is one of the LOCAL section's entries. */
export function isLocalModel(model: { group?: string } | null | undefined): boolean {
  return model?.group === LOCAL_GROUP;
}

type LocalListing = {
  /** The OpenAI shape `GET /v1/models` answers in: `data: [{ id }]`. */
  data?: unknown[];
  /** The older llama.cpp shape: `models: [{ name | model }]`. */
  models?: unknown[];
};

function listedModels(body: LocalListing): { id: string; contextWindow?: number }[] {
  const entries = Array.isArray(body.data)
    ? body.data
    : Array.isArray(body.models)
      ? body.models
      : [];
  const found: { id: string; contextWindow?: number }[] = [];
  for (const raw of entries) {
    if (!raw || typeof raw !== 'object') continue;
    const entry = raw as {
      id?: unknown;
      model?: unknown;
      name?: unknown;
      meta?: { n_ctx?: unknown };
    };
    const id = [entry.id, entry.model, entry.name].find(
      (value): value is string => typeof value === 'string' && value.trim() !== '',
    );
    if (!id || found.some((model) => model.id === id)) continue;
    const nCtx = entry.meta?.n_ctx;
    found.push({
      id,
      contextWindow: typeof nCtx === 'number' && nCtx > 0 ? nCtx : undefined,
    });
  }
  return found;
}

/**
 * Asks the local llama-server on this computer (`LOCAL_LLM_URL`) which models
 * it serves, waiting no longer than `LOCAL_PROBE_TIMEOUT_MS`. Never throws: a
 * server that is not running, or does not answer in time, is `[]` (`down`).
 */
export async function probeLocalModels(): Promise<LocalModel[]> {
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), LOCAL_PROBE_TIMEOUT_MS);
  try {
    const response = await fetch(`${LOCAL_LLM_URL}/v1/models`, { signal: abort.signal });
    if (!response.ok) return [];
    const listed = listedModels((await response.json()) as LocalListing);
    return listed.map(({ id, contextWindow }) => ({
      id,
      name: localDisplayName(id),
      url: `${LOCAL_LLM_URL}/v1`,
      provider: LOCAL_PROVIDER,
      ...(contextWindow ? { contextWindow } : {}),
    }));
  } catch {
    return [];
  } finally {
    clearTimeout(timer);
  }
}
