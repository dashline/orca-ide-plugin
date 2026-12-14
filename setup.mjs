#!/usr/bin/env node
// Adds IDE as a provider in OpenCode's config, so Orca can launch OpenCode on IDE models:
//   orca agent launch --agent opencode --model ide/<model-id>
//
// Usage: node setup.mjs [--thinking <level>] [--context <tokens>] ... (--help for all options)
// The key is never written to the config: OpenCode reads it from IDE_API_KEY at launch.

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const DEFAULT_BASE_URL = 'https://infer.industrialdata.ca/v1';
export const PROVIDER_ID = 'ide';
const DEFAULT_INPUT_TOKENS = 8192;
const DEFAULT_OUTPUT_TOKENS = 4096;

/** OpenCode's global config, `~/.config/opencode/opencode.json` on every platform. */
export function defaultConfigPath(env = process.env) {
  const base = env.XDG_CONFIG_HOME?.trim() || join(homedir(), '.config');
  return join(base, 'opencode', 'opencode.json');
}

export function normalizeBaseUrl(input) {
  const url = new URL((input ?? '').trim() || DEFAULT_BASE_URL);
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && local)) {
    throw new Error('The IDE base URL must use https.');
  }
  return `${url.origin}${url.pathname.replace(/\/+$/, '')}`;
}

/** Ready text models from GET /v1/models, the same reading as the VS Code extension's catalog. */
export function parseCatalog(body) {
  if (!body || !Array.isArray(body.data)) {
    throw new Error('The IDE model list did not contain a data array.');
  }
  const models = [];
  for (const row of body.data) {
    if (!row || typeof row.id !== 'string' || !row.id || row.is_ready === false) continue;
    const outputs = Array.isArray(row.output_modalities) ? row.output_modalities : undefined;
    const textOut = outputs?.find((m) => m?.type === 'text');
    if (outputs && !textOut) continue;
    const inputs = Array.isArray(row.input_modalities) ? row.input_modalities : [];
    const textIn = inputs.find((m) => m?.type === 'text');
    // A model that takes no text (speech-to-text) cannot run an agent.
    if (inputs.length > 0 && !textIn) continue;
    const params = textOut?.supported_parameters;
    const has = (name) => (params ? Object.prototype.hasOwnProperty.call(params, name) : undefined);
    models.push({
      id: row.id,
      name: typeof row.name === 'string' && row.name ? row.name : row.id,
      context: positive(textIn?.supported_inputs?.max_context_length?.value ?? textIn?.supported_inputs?.max_prompt_length?.value, DEFAULT_INPUT_TOKENS),
      output: positive(textOut?.max_length?.value, DEFAULT_OUTPUT_TOKENS),
      imageInput: inputs.some((m) => m?.type === 'image'),
      toolCalling: has('tools') ?? true,
      reasoning: (has('reasoning') || has('reasoning_effort')) ?? false,
      reasoningEffort: has('reasoning_effort') ?? false,
      // The levels the catalog lists, when it lists them as an enum (Qwen4: low, high, xhigh).
      effortLevels: Array.isArray(params?.reasoning_effort?.values) ? params.reasoning_effort.values.filter((v) => typeof v === 'string') : undefined,
      parameters: params ? Object.keys(params) : [],
      cost: pricing(textIn, textOut),
    });
  }
  return models;
}

function positive(value, fallback) {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.floor(value) : fallback;
}

/** USD per million tokens, OpenCode's unit, from the catalog's per-token prices. */
function pricing(textIn, textOut) {
  const price = (modality, type) => {
    const entry = Array.isArray(modality?.pricing) ? modality.pricing.find((p) => p?.type === type && p?.unit === 'token') : undefined;
    const value = Number(entry?.cost_usd);
    return Number.isFinite(value) && value >= 0 ? Math.round(value * 1e6 * 1e6) / 1e6 : undefined;
  };
  const input = price(textIn, 'prompt');
  const output = price(textOut, 'completion');
  const cacheRead = price(textIn, 'cached_prompt');
  if (input === undefined || output === undefined) return undefined;
  return { input, output, ...(cacheRead !== undefined ? { cache_read: cacheRead } : {}) };
}

/**
 * Effort levels each model's chat template reads, lowest first, as in the VS Code extension's
 * thinking.ts. The API passes `reasoning_effort` to the template as is, and these templates
 * reject other values. Qwen3.6 and Nemotron only switch thinking on or off.
 */
const TEMPLATE_LEVELS = [
  { match: /^qwen3\.8-/, levels: ['low', 'medium', 'xhigh'] }, // xhigh is the model's default
  { match: /^qwen4-/, levels: ['low', 'high', 'xhigh'] }, // high is the model's default
];

/** Qwen's sampler for answering without thinking, sent only where the catalog lists it. */
const QWEN_DIRECT_SAMPLING = { temperature: 0.7, top_p: 0.8, top_k: 20, min_p: 0 };

/**
 * OpenCode variants for a model's thinking, keyed by name (`none`, then each level; `on` for a
 * model that only switches). Pick one with Ctrl+T in OpenCode or `opencode run --variant <name>`.
 * Each one sets `reasoning` itself, so it wins over a default thinking level in the model's options.
 */
export function thinkingVariants(model) {
  if (!model.reasoning) return {};
  const none = { reasoning: { enabled: false } };
  if (/^qwen/i.test(model.id)) {
    for (const [name, value] of Object.entries(QWEN_DIRECT_SAMPLING)) {
      if (model.parameters?.includes(name)) none[name] = value;
    }
  }
  // A catalog that lists reasoning_effort wins: the API maps reasoning.effort to the model's levels.
  const template = model.reasoningEffort ? undefined : TEMPLATE_LEVELS.find((entry) => entry.match.test(model.id));
  // OpenCode sends `reasoningEffort` as `reasoning_effort`.
  const levels = template?.levels ?? (model.reasoningEffort ? (model.effortLevels?.length ? model.effortLevels : ['low', 'medium', 'high']) : undefined);
  if (!levels) return { none, on: { reasoning: { enabled: true } } };
  const variants = { none };
  for (const level of levels) {
    variants[level] = template
      ? { reasoning: { enabled: true }, reasoningEffort: level }
      : { reasoning: { enabled: true, effort: level } };
  }
  return variants;
}

/**
 * OpenCode sends the output limit as max_tokens and keeps that much of the context free for the
 * reply, so a limit near the window leaves little room for the conversation. A quarter of the
 * window, at most 32K, leaves most of it for the conversation and still fits long thinking.
 */
export function outputLimit(modelOutput, context) {
  return Math.min(modelOutput, 32768, Math.max(4096, Math.floor(context / 4)));
}

const EFFORT_ORDER = ['low', 'medium', 'high', 'xhigh'];

/**
 * The model's variant for a level asked of every model: the level itself, else the nearest level
 * it has (`high` on Qwen3.8 is its `xhigh`), else `on` for a model that only switches.
 */
export function nearestVariant(variants, level) {
  if (variants[level]) return level;
  const rank = EFFORT_ORDER.indexOf(level);
  if (rank < 0) return level === 'on' ? EFFORT_ORDER.find((name) => variants[name]) : undefined;
  if (variants.on) return 'on';
  let best;
  for (const name of EFFORT_ORDER) {
    if (variants[name] && (best === undefined || Math.abs(EFFORT_ORDER.indexOf(name) - rank) <= Math.abs(EFFORT_ORDER.indexOf(best) - rank))) best = name;
  }
  return best;
}

/**
 * The `provider.ide` entry for OpenCode.
 * `thinking`: the variant every model starts on, where it has one (else the model's own default).
 * `context`: tokens by model id (`*` for all), to keep each conversation smaller than the model's window.
 * `previous`: the entry already in the config; its context sizes and default thinking are kept.
 * `only`: the one model OpenCode may use; its thinking is locked to its default level (no other variants).
 */
export function providerEntry(models, { baseUrl = DEFAULT_BASE_URL, runOn = 'pool', thinking = {}, context = {}, previous, only } = {}) {
  const entries = {};
  for (const model of models) {
    if (only && model.id !== only) continue;
    const before = previous?.models?.[model.id];
    const variants = thinkingVariants(model);
    const asked = context[model.id] ?? context['*'] ?? before?.limit?.context;
    const tokens = Number.isFinite(asked) && asked >= 1024 ? Math.min(Math.floor(asked), model.context) : model.context;
    const kept = before?.options && Object.keys(variants).find((name) => JSON.stringify(variants[name]) === JSON.stringify(before.options));
    const choice = thinking[model.id] ?? thinking['*'];
    const level = choice === 'default' ? undefined : choice !== undefined ? nearestVariant(variants, choice) ?? kept : kept;
    const options = level ? variants[level] : undefined;
    // Locked: the default level is the only variant, so nothing can switch it.
    const offered = only && options ? { [level]: options } : variants;
    entries[model.id] = {
      name: model.name,
      tool_call: model.toolCalling,
      attachment: model.imageInput,
      reasoning: model.reasoning,
      limit: { context: tokens, output: outputLimit(model.output, tokens) },
      ...(model.cost ? { cost: model.cost } : {}),
      ...(options ? { options } : {}),
      ...(Object.keys(offered).length ? { variants: offered } : {}),
    };
  }
  return {
    npm: '@ai-sdk/openai-compatible',
    name: 'IDE',
    options: {
      baseURL: baseUrl,
      apiKey: '{env:IDE_API_KEY}',
      headers: {
        'User-Agent': 'IDE-Inference-Orca',
        // pool: run on the shared pool, never on your own Cores (the VS Code extension's default).
        ...(runOn === 'pool' ? { 'X-Ide-Exclude-Own-Cores': 'true' } : {}),
      },
    },
    ...(only ? { whitelist: [only] } : {}),
    models: entries,
  };
}

/** `existing` with `provider.ide` replaced; everything else in the config is kept. */
export function mergeConfig(existing, entry) {
  const config = existing && typeof existing === 'object' ? { ...existing } : {};
  config.$schema ??= 'https://opencode.ai/config.json';
  config.provider = { ...(config.provider ?? {}), [PROVIDER_ID]: entry };
  const only = entry.whitelist?.[0];
  if (only) {
    // Every session and small task (titles, summaries) on this model, and no other provider.
    config.model = config.small_model = `${PROVIDER_ID}/${only}`;
    config.enabled_providers = [PROVIDER_ID];
  } else if (existing?.provider?.[PROVIDER_ID]?.whitelist) {
    delete config.enabled_providers;
  }
  return config;
}

export async function fetchCatalog(baseUrl, apiKey, fetchImpl = globalThis.fetch) {
  const response = await fetchImpl(`${baseUrl}/models`, {
    headers: { Accept: 'application/json', 'User-Agent': 'IDE-Inference-Orca', ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}) },
    signal: AbortSignal.timeout(30_000),
  });
  if (!response.ok) {
    throw new Error(`IDE answered ${response.status} to GET /models.`);
  }
  return parseCatalog(await response.json());
}

const USAGE = `Usage: node setup.mjs [options]

  --thinking <level>           Default thinking for every model that has it: none, on, low, medium, high, xhigh,
                               or default (the model's own). <model>=<level> sets one model. Repeatable.
  --context <tokens>           Context size for every model (at most its window). <model>=<tokens> sets one. Repeatable.
  --print                      Print provider.ide instead of writing it.
  --config <path>              Config to write (default ~/.config/opencode/opencode.json).
  --base-url <url>             IDE endpoint (or IDE_BASE_URL).
  --only <model>               Use only this IDE model, for every session and small task, with no other provider,
                               and lock its thinking to its --thinking level. --only all undoes it.
  --run-on pool|key            pool (default) never runs on your own Cores; key lets the key decide.

Earlier --thinking, --context and --only choices are kept when you run it again.`;

/** `<model>=<value>` or a bare value for every model (`*`). */
function addChoice(map, raw, parse) {
  const at = raw.lastIndexOf('=');
  const [id, text] = at > 0 ? [raw.slice(0, at), raw.slice(at + 1)] : ['*', raw];
  map[id] = parse(text);
}

export function parseArgs(argv) {
  const args = { print: false, config: undefined, baseUrl: undefined, runOn: 'pool', thinking: {}, context: {} };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const value = () => {
      if (i + 1 >= argv.length) throw new Error(`${arg} needs a value.`);
      return argv[++i];
    };
    if (arg === '--print') args.print = true;
    else if (arg === '--config') args.config = value();
    else if (arg === '--base-url') args.baseUrl = value();
    else if (arg === '--run-on') args.runOn = value();
    else if (arg === '--thinking') addChoice(args.thinking, value(), (text) => text.trim().toLowerCase());
    else if (arg === '--only') args.only = value().trim();
    else if (arg === '--context')
      addChoice(args.context, value(), (text) => {
        const tokens = Number(text.trim().replace(/k$/i, '000'));
        if (!Number.isFinite(tokens) || tokens < 1024) throw new Error(`--context takes a token count of 1024 or more, not ${text}.`);
        return tokens;
      });
    else if (arg === '--help' || arg === '-h') args.help = true;
    else throw new Error(`Unknown option ${arg}. Run with --help.`);
  }
  if (args.runOn !== 'pool' && args.runOn !== 'key') {
    throw new Error('--run-on takes pool or key.');
  }
  return args;
}

export function readConfig(path) {
  if (!existsSync(path)) return undefined;
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    throw new Error(`${path} is not plain JSON (comments?). Run setup.mjs --print and paste provider.ide into it.`);
  }
}

/** The variant a written model starts on, or undefined for the model's own default. */
export function currentThinking(written) {
  const variants = written?.variants ?? {};
  return Object.keys(variants).find((name) => JSON.stringify(variants[name]) === JSON.stringify(written.options));
}

/**
 * Reads the live catalog and writes provider.ide into OpenCode's config, keeping earlier choices
 * and everything else in it. The setup.mjs command and the Orca plugin's worker both run this.
 * `defaultModel`: an IDE model id to make OpenCode's default.
 */
export async function apply({ path = defaultConfigPath(), baseUrl, runOn = 'pool', thinking = {}, context = {}, only, defaultModel, apiKey = process.env.IDE_API_KEY?.trim() || undefined, fetchImpl } = {}) {
  const url = normalizeBaseUrl(baseUrl ?? process.env.IDE_BASE_URL);
  const models = await fetchCatalog(url, apiKey, fetchImpl);
  if (models.length === 0) {
    throw new Error('IDE lists no ready text models right now. Try again later.');
  }
  if (existsSync(path.replace(/\.json$/, '.jsonc'))) {
    throw new Error(`${path.replace(/\.json$/, '.jsonc')} exists. Run setup.mjs --print and paste provider.ide into it.`);
  }
  const existing = readConfig(path);
  for (const id of [...Object.keys(thinking), ...Object.keys(context), ...(defaultModel ? [defaultModel] : [])]) {
    if (id !== '*' && !models.some((model) => model.id === id)) throw new Error(`IDE has no model ${id}.`);
  }
  const previous = existing?.provider?.[PROVIDER_ID];
  const locked = only === 'all' ? undefined : only ?? (previous?.whitelist?.length === 1 ? previous.whitelist[0] : undefined);
  if (locked && !models.some((model) => model.id === locked)) throw new Error(`IDE has no model ${locked}.`);
  if (locked && defaultModel && defaultModel !== locked) throw new Error(`Only ${locked} is allowed. Run setup.mjs --only all first.`);
  const entry = providerEntry(models, { baseUrl: url, runOn, thinking, context, previous, only: locked });
  const config = mergeConfig(existing, entry);
  if (defaultModel) config.model = `${PROVIDER_ID}/${defaultModel}`;
  mkdirSync(dirname(path), { recursive: true });
  const temp = `${path}.${process.pid}.tmp`;
  writeFileSync(temp, `${JSON.stringify(config, null, 2)}\n`);
  renameSync(temp, path);
  return { path, models, entry, config, only: locked };
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    console.log(USAGE);
    return;
  }
  if (args.print) {
    const baseUrl = normalizeBaseUrl(args.baseUrl ?? process.env.IDE_BASE_URL);
    const models = await fetchCatalog(baseUrl, process.env.IDE_API_KEY?.trim() || undefined);
    const entry = providerEntry(models, { baseUrl, runOn: args.runOn, thinking: args.thinking, context: args.context, only: args.only === 'all' ? undefined : args.only });
    console.log(JSON.stringify({ provider: { [PROVIDER_ID]: entry } }, null, 2));
    return;
  }
  const { path, models, entry, only } = await apply({ path: args.config, baseUrl: args.baseUrl, runOn: args.runOn, thinking: args.thinking, context: args.context, only: args.only });
  console.log(`Wrote ${Object.keys(entry.models).length} IDE model(s) to ${path}${only ? ` (only ${only})` : ''}:`);
  for (const model of models.filter((m) => entry.models[m.id])) {
    const written = entry.models[model.id];
    const variants = Object.keys(written.variants ?? {});
    console.log(`  ${PROVIDER_ID}/${model.id}  context ${written.limit.context}${variants.length ? `  thinking ${currentThinking(written) ?? 'model default'} (variants: ${variants.join(', ')})` : ''}`);
  }
  if (!process.env.IDE_API_KEY) {
    console.log('\nSet IDE_API_KEY to your ide_sk_ key where Orca can see it, then restart Orca.');
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  });
}
