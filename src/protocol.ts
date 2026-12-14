// The panel <-> worker contract, declared once: src/panel.tsx and src/worker.ts both read it.
export {}

export interface ModelRow {
  id: string
  name: string
  /** Context OpenCode uses, and the most the model takes. */
  context: number
  maxContext: number
  /** Thinking variants, in order; empty for a model that does not think. */
  variants: string[]
  /** The variant new sessions start on; null for the model's own default. */
  thinking: string | null
  /** OpenCode's default model. */
  isDefault: boolean
}

export interface IdeState {
  models: ModelRow[]
  /** False when Orca was started without IDE_API_KEY: OpenCode cannot call IDE. */
  keySet: boolean
  configPath: string
  /** Set when the catalog or the config could not be read. */
  error?: string
}

declare module 'orca' {
  interface PluginRequests {
    /** The IDE models in OpenCode's config and their settings, after reading the live catalog. */
    'ide.state': { output: IdeState }
    'ide.setDefault': { input: { model: string }; output: IdeState }
    /** `thinking` null: the model's own default. */
    'ide.setThinking': { input: { model: string; thinking: string | null }; output: IdeState }
    'ide.setContext': { input: { model: string; tokens: number }; output: IdeState }
    /** Opens OpenCode on the model in the focused workspace. */
    'ide.launch': { input: { model: string; prompt?: string }; output: { launched: true } }
  }
  interface PluginPanelEvents {
    'ide.changed': IdeState
  }
}
