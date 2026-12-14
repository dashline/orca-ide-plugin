import { assert, mockHost, mount, test } from 'orca/testing'
import * as panel from './panel'
import type { IdeState } from './protocol'

const drawn = (view: { tree(): unknown }) => JSON.stringify(view.tree())

const base: IdeState = {
  keySet: true,
  configPath: 'opencode.json',
  models: [
    { id: 'qwen4-35b-a3b', name: 'Qwen4 35B A3B', context: 65536, maxContext: 65536, variants: ['none', 'low', 'high', 'xhigh'], thinking: 'xhigh', isDefault: true },
    { id: 'qwen3.6-35b-a3b', name: 'Qwen3.6 35B A3B', context: 262144, maxContext: 262144, variants: ['none', 'on'], thinking: null, isDefault: false }
  ]
}

test('lists models and makes another the default', async () => {
  let current = base
  const asked: unknown[] = []
  const host = mockHost({
    requests: {
      'ide.state': () => current,
      'ide.setDefault': ({ model }) => {
        asked.push(model)
        current = { ...current, models: current.models.map((row) => ({ ...row, isDefault: row.id === model })) }
        return current
      },
      'ide.launch': () => ({ launched: true })
    }
  })
  const view = await mount(panel, { host })
  assert.ok(drawn(view).includes('Qwen4 35B A3B'))
  assert.ok(view.find({ text: 'thinking xhigh' }))
  await view.press({ text: 'Make default' })
  assert.deepEqual(asked, ['qwen3.6-35b-a3b'])
  assert.equal(view.findAll({ text: 'Make default' }).length, 1)
  assert.deepEqual(view.errors, [])
  await view.unmount()
})

test('warns when Orca has no API key', async () => {
  const host = mockHost({ requests: { 'ide.state': () => ({ ...base, keySet: false }) } })
  const view = await mount(panel, { host })
  assert.ok(drawn(view).includes('No API key'))
  await view.unmount()
})
