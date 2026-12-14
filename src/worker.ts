// Keeps IDE models in OpenCode's config and starts OpenCode on them in Orca. The catalog
// and config logic is setup.mjs, the same code `node setup.mjs` runs.
import { execFile, execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type { OrcaWorkerApi } from 'orca/worker'
import type { IdeState } from './protocol'
// @ts-expect-error setup.mjs is plain JavaScript without type declarations.
import { apply, currentThinking } from '../setup.mjs'

interface Written {
  name: string
  limit: { context: number }
  options?: unknown
  variants?: Record<string, unknown>
}

type ApplyOptions = { thinking?: Record<string, string>; context?: Record<string, number>; defaultModel?: string }

/**
 * Whether agents Orca starts will have IDE_API_KEY. Orca gives them the user's current
 * environment, which on Windows can be newer than this worker's (a `setx` after Orca started).
 */
export function keySet(env = process.env, platform = process.platform): boolean {
  if (env.IDE_API_KEY?.trim()) return true
  if (platform !== 'win32') return false
  try {
    // Asks only whether the value exists; its text is not read into this process's output.
    execFileSync('reg', ['query', 'HKCU\\Environment', '/v', 'IDE_API_KEY'], { stdio: 'ignore', windowsHide: true })
    return true
  } catch {
    return false
  }
}

/** Runs setup.mjs's apply and describes the result for the panel. */
export async function state(options: ApplyOptions = {}, run = apply): Promise<IdeState> {
  const hasKey = keySet()
  try {
    const { path, models, entry, config } = await run(options)
    const defaultModel = typeof config.model === 'string' && config.model.startsWith('ide/') ? config.model.slice(4) : undefined
    const rows = models
      .filter((model: { id: string }) => entry.models[model.id])
      .map((model: { id: string; name: string; context: number }) => {
        const written: Written = entry.models[model.id]
        return {
          id: model.id,
          name: written.name,
          context: written.limit.context,
          maxContext: model.context,
          variants: Object.keys(written.variants ?? {}),
          thinking: currentThinking(written) ?? null,
          isDefault: model.id === defaultModel
        }
      })
    // The default first.
    rows.sort((a: { isDefault: boolean }, b: { isDefault: boolean }) => Number(b.isDefault) - Number(a.isDefault))
    return { models: rows, keySet: hasKey, configPath: path }
  } catch (error) {
    return { models: [], keySet: hasKey, configPath: '', error: error instanceof Error ? error.message : String(error) }
  }
}

/** The orca CLI that ships with this Orca, else the one on PATH. */
function orcaCli(): string {
  const exe = process.platform === 'win32' ? 'orca.exe' : 'orca'
  const installed = process.env.LOCALAPPDATA ? [join(process.env.LOCALAPPDATA, 'Programs', 'orca', 'resources', 'bin')] : []
  for (const dir of [join(dirname(process.execPath), 'resources', 'bin'), join(dirname(process.execPath), 'bin'), ...installed]) {
    if (existsSync(join(dir, exe))) return join(dir, exe)
  }
  return 'orca'
}

/** `orca agent launch` takes a model id, which the plugin API's agent.launch does not. */
export function launchArgs(model: string, prompt?: string): string[] {
  const args = ['agent', 'launch', '--agent', 'opencode', '--model', `ide/${model}`, '--worktree', 'active', '--focus', '--json']
  if (prompt?.trim()) args.push('--prompt', prompt.trim())
  return args
}

function launch(model: string, prompt?: string): Promise<void> {
  return new Promise((resolve, reject) => {
    execFile(orcaCli(), launchArgs(model, prompt), { timeout: 120_000, windowsHide: true }, (error, stdout) => {
      if (!error) return resolve()
      let message = error.message
      try {
        message = JSON.parse(stdout)?.error?.message ?? message
      } catch {}
      reject(new Error(`Orca could not start OpenCode: ${message}`))
    })
  })
}

function label(current: IdeState): string {
  const model = current.models.find((row) => row.isDefault)
  if (!model) return 'IDE'
  return `IDE: ${model.name}${model.thinking ? ` · ${model.thinking}` : ''}`
}

export default function activate(orca: OrcaWorkerApi): void {
  const changed = async (options: ApplyOptions): Promise<IdeState> => {
    const current = await state(options)
    orca.panels.post('ide.changed', current)
    await orca.host.call('statusBar.update', {
      id: 'ide-model',
      text: label(current),
      tone: current.error || !current.keySet ? 'warning' : 'neutral',
      tooltip: current.error ?? (current.keySet ? 'Start OpenCode on this model' : 'Orca has no IDE_API_KEY: set it and restart Orca')
    })
    return current
  }

  orca.panels.handle('ide.state', () => changed({}))
  orca.panels.handle('ide.setDefault', ({ model }) => changed({ defaultModel: model }))
  orca.panels.handle('ide.setThinking', ({ model, thinking }) => changed({ thinking: { [model]: thinking ?? 'default' } }))
  orca.panels.handle('ide.setContext', ({ model, tokens }) => changed({ context: { [model]: tokens } }))
  orca.panels.handle('ide.launch', async ({ model, prompt }) => {
    await launch(model, prompt)
    return { launched: true as const }
  })

  orca.commands.register('ide.launchDefault', async () => {
    const current = await changed({})
    const model = current.models.find((row) => row.isDefault) ?? current.models[0]
    if (!model) throw new Error(current.error ?? 'IDE lists no models.')
    await launch(model.id)
    return `Started OpenCode on ide/${model.id}`
  })
  orca.commands.register('ide.refresh', async () => {
    const current = await changed({})
    // Orca shows a command's string result.
    return current.error ?? `${current.models.length} IDE models in OpenCode: ${current.models.map((row) => row.id).join(', ')}`
  })

  void changed({}).catch(() => undefined)
}
