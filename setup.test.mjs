import assert from 'node:assert/strict';
import { test } from 'node:test';
import { defaultConfigPath, mergeConfig, nearestVariant, normalizeBaseUrl, outputLimit, parseArgs, parseCatalog, providerEntry, thinkingVariants } from './setup.mjs';

const catalog = {
  data: [
    {
      id: 'qwen4-35b-a3b',
      name: 'Qwen4 35B A3B',
      is_ready: true,
      input_modalities: [
        {
          type: 'text',
          supported_inputs: { max_context_length: { value: 262144 } },
          pricing: [
            { type: 'prompt', unit: 'token', cost_usd: '0.000000264' },
            { type: 'cached_prompt', unit: 'token', cost_usd: '0.000000238' },
          ],
        },
        { type: 'image' },
      ],
      output_modalities: [
        {
          type: 'text',
          max_length: { value: 131072 },
          pricing: [{ type: 'completion', unit: 'token', cost_usd: '0.00000198' }],
          supported_parameters: { tools: {}, reasoning_effort: { type: 'enum', values: ['low', 'high', 'xhigh'] } },
        },
      ],
    },
    { id: 'not-ready', is_ready: false },
    { id: 'asr', input_modalities: [{ type: 'audio' }], output_modalities: [{ type: 'text' }] },
    { id: 'embed', output_modalities: [{ type: 'embedding' }] },
    { id: 'plain' },
  ],
};

test('reads ready text models with limits, capabilities and per-million prices', () => {
  const [model, plain, ...rest] = parseCatalog(catalog);
  assert.equal(rest.length, 0);
  assert.deepEqual(model, {
    id: 'qwen4-35b-a3b',
    name: 'Qwen4 35B A3B',
    context: 262144,
    output: 131072,
    imageInput: true,
    toolCalling: true,
    reasoning: true,
    reasoningEffort: true,
    effortLevels: ['low', 'high', 'xhigh'],
    parameters: ['tools', 'reasoning_effort'],
    cost: { input: 0.264, output: 1.98, cache_read: 0.238 },
  });
  assert.equal(plain.id, 'plain');
  assert.equal(plain.context, 8192);
  assert.equal(plain.toolCalling, true);
  assert.equal(plain.cost, undefined);
});

test('rejects a body without a data array', () => {
  assert.throws(() => parseCatalog({}), /data array/);
});

test('provider entry reads the key from the environment and never holds it', () => {
  const entry = providerEntry(parseCatalog(catalog));
  assert.equal(entry.npm, '@ai-sdk/openai-compatible');
  assert.equal(entry.options.apiKey, '{env:IDE_API_KEY}');
  assert.equal(entry.options.headers['X-Ide-Exclude-Own-Cores'], 'true');
  assert.deepEqual(entry.models['qwen4-35b-a3b'].limit, { context: 262144, output: 32768 });
  assert.equal(providerEntry([], { runOn: 'key' }).options.headers['X-Ide-Exclude-Own-Cores'], undefined);
});

test('merge replaces provider.ide and keeps everything else', () => {
  const existing = { $schema: 'x', theme: 'dark', provider: { other: { name: 'Other' }, ide: { name: 'old' } } };
  const merged = mergeConfig(existing, { name: 'IDE' });
  assert.deepEqual(merged, { $schema: 'x', theme: 'dark', provider: { other: { name: 'Other' }, ide: { name: 'IDE' } } });
  assert.equal(existing.provider.ide.name, 'old');
  assert.equal(mergeConfig(undefined, {}).$schema, 'https://opencode.ai/config.json');
});

test('base URL must be https unless local', () => {
  assert.equal(normalizeBaseUrl(''), 'https://infer.industrialdata.ca/v1');
  assert.equal(normalizeBaseUrl('https://example.com/v1/'), 'https://example.com/v1');
  assert.equal(normalizeBaseUrl('http://localhost:8080/v1'), 'http://localhost:8080/v1');
  assert.throws(() => normalizeBaseUrl('http://example.com/v1'), /https/);
});

test('config path follows XDG_CONFIG_HOME', () => {
  assert.match(defaultConfigPath({ XDG_CONFIG_HOME: '/x' }), /[\\/]x[\\/]opencode[\\/]opencode\.json$/);
});

const model = (id, extra = {}) => ({ id, name: id, context: 262144, output: 131072, imageInput: false, toolCalling: true, reasoning: true, reasoningEffort: false, parameters: ['temperature', 'top_p', 'top_k', 'min_p', 'tools', 'reasoning'], ...extra });

test('thinking variants follow each model template', () => {
  const qwen4 = thinkingVariants(model('qwen4-35b-a3b'));
  assert.deepEqual(Object.keys(qwen4), ['none', 'low', 'high', 'xhigh']);
  assert.deepEqual(qwen4.none, { reasoning: { enabled: false }, temperature: 0.7, top_p: 0.8, top_k: 20, min_p: 0 });
  assert.deepEqual(qwen4.xhigh, { reasoning: { enabled: true }, reasoningEffort: 'xhigh' });
  assert.deepEqual(Object.keys(thinkingVariants(model('qwen3.8-27b'))), ['none', 'low', 'medium', 'xhigh']);
  assert.deepEqual(thinkingVariants(model('nemotron-3.5-lightning')), { none: { reasoning: { enabled: false } }, on: { reasoning: { enabled: true } } });
  assert.deepEqual(Object.keys(thinkingVariants(model('other', { reasoningEffort: true }))), ['none', 'low', 'medium', 'high']);
  assert.deepEqual(thinkingVariants(model('plain', { reasoning: false })), {});
});

test('a level asked of every model maps to the nearest one each has', () => {
  const qwen38 = thinkingVariants(model('qwen3.8-27b'));
  const qwen4 = thinkingVariants(model('qwen4-35b-a3b'));
  const onOff = thinkingVariants(model('qwen3.6-35b-a3b'));
  assert.equal(nearestVariant(qwen38, 'high'), 'xhigh');
  assert.equal(nearestVariant(qwen4, 'medium'), 'high');
  assert.equal(nearestVariant(onOff, 'xhigh'), 'on');
  assert.equal(nearestVariant(qwen4, 'on'), 'low');
  assert.equal(nearestVariant(onOff, 'none'), 'none');
  assert.equal(nearestVariant(qwen4, 'bogus'), undefined);
});

test('thinking and context choices are written, then kept on the next run', () => {
  const models = [model('qwen4-35b-a3b'), model('qwen3.6-35b-a3b')];
  const first = providerEntry(models, { thinking: { '*': 'none', 'qwen4-35b-a3b': 'xhigh' }, context: { '*': 65536 } });
  assert.deepEqual(first.models['qwen4-35b-a3b'].options, { reasoning: { enabled: true }, reasoningEffort: 'xhigh' });
  assert.deepEqual(first.models['qwen3.6-35b-a3b'].options.reasoning, { enabled: false });
  assert.deepEqual(first.models['qwen4-35b-a3b'].limit, { context: 65536, output: 16384 });
  const again = providerEntry(models, { previous: first });
  assert.deepEqual(again.models, first.models);
  const reset = providerEntry(models, { previous: first, thinking: { '*': 'default' }, context: { 'qwen4-35b-a3b': 10_000_000 } });
  assert.equal(reset.models['qwen4-35b-a3b'].options, undefined);
  assert.equal(reset.models['qwen4-35b-a3b'].limit.context, 262144);
  assert.equal(reset.models['qwen3.6-35b-a3b'].limit.context, 65536);
});

test('command line takes per-model and every-model choices', () => {
  const args = parseArgs(['--thinking', 'low', '--thinking', 'qwen4-35b-a3b=xhigh', '--context', '128k', '--context', 'qwen3.8-27b=32768']);
  assert.deepEqual(args.thinking, { '*': 'low', 'qwen4-35b-a3b': 'xhigh' });
  assert.deepEqual(args.context, { '*': 128000, 'qwen3.8-27b': 32768 });
  assert.throws(() => parseArgs(['--context', '12']), /1024/);
});

test("output limit leaves most of the window for the conversation", () => {
  assert.equal(outputLimit(131072, 65536), 16384);
  assert.equal(outputLimit(131072, 262144), 32768);
  assert.equal(outputLimit(8192, 65536), 8192);
  assert.equal(outputLimit(131072, 8192), 4096);
});

test('catalog effort levels are the variants when the catalog lists them', () => {
  const qwen4 = model('qwen4-35b-a3b', { reasoningEffort: true, effortLevels: ['low', 'high', 'xhigh'] });
  const variants = thinkingVariants(qwen4);
  assert.deepEqual(Object.keys(variants), ['none', 'low', 'high', 'xhigh']);
  assert.deepEqual(variants.xhigh, { reasoning: { enabled: true, effort: 'xhigh' } });
});

test('--only keeps one model, locks its thinking, and makes it every default', () => {
  const qwen4 = model('qwen4-35b-a3b', { reasoningEffort: true, effortLevels: ['low', 'high', 'xhigh'] });
  const entry = providerEntry([qwen4, model('qwen3.6-35b-a3b')], { only: 'qwen4-35b-a3b', thinking: { 'qwen4-35b-a3b': 'xhigh' } });
  assert.deepEqual(Object.keys(entry.models), ['qwen4-35b-a3b']);
  assert.deepEqual(entry.whitelist, ['qwen4-35b-a3b']);
  assert.deepEqual(entry.models['qwen4-35b-a3b'].variants, { xhigh: { reasoning: { enabled: true, effort: 'xhigh' } } });
  assert.deepEqual(entry.models['qwen4-35b-a3b'].options, { reasoning: { enabled: true, effort: 'xhigh' } });
  const config = mergeConfig({ model: 'opencode/big-pickle', plugin: ['x'] }, entry);
  assert.equal(config.model, 'ide/qwen4-35b-a3b');
  assert.equal(config.small_model, 'ide/qwen4-35b-a3b');
  assert.deepEqual(config.enabled_providers, ['ide']);
  assert.deepEqual(config.plugin, ['x']);
  const kept = providerEntry([qwen4], { only: 'qwen4-35b-a3b', previous: entry });
  assert.deepEqual(kept.models, entry.models);
  const undone = mergeConfig(config, providerEntry([qwen4], { previous: entry }));
  assert.equal(undone.enabled_providers, undefined);
});
