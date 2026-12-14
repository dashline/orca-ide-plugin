// Runs src/worker.ts over a mock host; setup.mjs's own logic is tested in setup.test.mjs.
import { assert, test } from 'orca/testing'
import { keySet, launchArgs, state } from './worker'

const written = {
  path: '/home/me/.config/opencode/opencode.json',
  models: [
    { id: 'qwen4-35b-a3b', name: 'Qwen4 35B A3B', context: 65536 },
    { id: 'gone', name: 'Not written', context: 1 }
  ],
  entry: {
    models: {
      'qwen4-35b-a3b': {
        name: 'Qwen4 35B A3B',
        limit: { context: 32768 },
        options: { reasoning: { enabled: true, effort: 'xhigh' } },
        variants: { none: { reasoning: { enabled: false } }, xhigh: { reasoning: { enabled: true, effort: 'xhigh' } } }
      }
    }
  },
  config: { model: 'ide/qwen4-35b-a3b' }
}

test('describes the written models for the panel', async () => {
  const answer = await state({}, async () => written)
  assert.deepEqual(answer.models, [
    { id: 'qwen4-35b-a3b', name: 'Qwen4 35B A3B', context: 32768, maxContext: 65536, variants: ['none', 'xhigh'], thinking: 'xhigh', isDefault: true }
  ])
  assert.equal(answer.configPath, written.path)
})

test('reports a failure instead of throwing', async () => {
  const answer = await state({}, async () => {
    throw new Error('IDE answered 503 to GET /models.')
  })
  assert.deepEqual(answer.models, [])
  assert.equal(answer.error, 'IDE answered 503 to GET /models.')
})

test('launches OpenCode on the IDE model in the active workspace', () => {
  assert.deepEqual(launchArgs('qwen4-35b-a3b', ' fix it '), ['agent', 'launch', '--agent', 'opencode', '--model', 'ide/qwen4-35b-a3b', '--worktree', 'active', '--focus', '--json', '--prompt', 'fix it'])
  assert.equal(launchArgs('x').includes('--prompt'), false)
})

test('finds the key in the environment, else nowhere off Windows', () => {
  assert.equal(keySet({ IDE_API_KEY: 'ide_sk_x' }, 'linux'), true)
  assert.equal(keySet({ IDE_API_KEY: ' ' }, 'linux'), false)
})
