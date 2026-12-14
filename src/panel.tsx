// IDE models for OpenCode in Orca: pick the default, set thinking and context, start a chat.
import {
  atom,
  Badge,
  Button,
  Callout,
  Card,
  EmptyState,
  Heading,
  IconButton,
  plugin,
  read,
  Row,
  Select,
  set,
  Spinner,
  Stack,
  Text,
  Textarea,
  type PanelContext
} from 'orca'
import type { IdeState, ModelRow } from './protocol'

const state = atom<IdeState | null>(null)
const busy = atom(false)
const failure = atom<string | null>(null)
const prompt = atom('prompt', '', { persist: 'plugin' })

const CONTEXT_STEPS = [8192, 16384, 32768, 65536, 131072, 262144]

async function run(work: () => Promise<IdeState | unknown>): Promise<void> {
  set(busy, true)
  set(failure, null)
  try {
    const answer = await work()
    if (answer && typeof answer === 'object' && 'models' in answer) set(state, answer as IdeState)
  } catch (error) {
    set(failure, error instanceof Error ? error.message : String(error))
  } finally {
    set(busy, false)
  }
}

const refresh = () => run(() => plugin.request('ide.state', undefined, { timeoutMs: 60_000 }))

export function setup(ctx: PanelContext): void {
  ctx.subscriptions.push(plugin.on('ide.changed', (payload) => set(state, payload)))
  void refresh()
}

function tokens(n: number): string {
  return n >= 1024 ? `${Math.round(n / 1024)}K` : String(n)
}

function ModelCard({ model }: { model: ModelRow }) {
  const disabled = read(busy)
  const thinkingOptions = [
    { value: 'default', label: "Model's default" },
    ...model.variants.map((name) => ({ value: name, label: name }))
  ]
  const contextOptions = CONTEXT_STEPS.filter((n) => n < model.maxContext)
    .concat(model.maxContext)
    .concat(CONTEXT_STEPS.includes(model.context) || model.context === model.maxContext ? [] : [model.context])
    .sort((a, b) => a - b)
    .map((n) => ({ value: String(n), label: n === model.maxContext ? `${tokens(n)} (full)` : tokens(n) }))
  return (
    <Card title={model.name} description={`ide/${model.id}`}>
      <Stack gap="sm">
        <Row gap="xs" wrap>
          {model.isDefault ? <Badge tone="accent">Default</Badge> : null}
          {model.thinking ? <Badge>thinking {model.thinking}</Badge> : null}
          <Badge>{tokens(model.context)} context</Badge>
        </Row>
        {model.variants.length ? (
          <Select
            label="Thinking"
            value={model.thinking ?? 'default'}
            options={thinkingOptions}
            disabled={disabled}
            onChange={(value) => run(() => plugin.request('ide.setThinking', { model: model.id, thinking: value === 'default' ? null : value }))}
          />
        ) : null}
        <Select
          label="Context size"
          value={String(model.context)}
          options={contextOptions}
          disabled={disabled}
          onChange={(value) => run(() => plugin.request('ide.setContext', { model: model.id, tokens: Number(value) }))}
        />
        <Row gap="xs">
          <Button
            icon="play"
            disabled={disabled}
            onPress={() => run(() => plugin.request('ide.launch', { model: model.id, prompt: read(prompt) }, { timeoutMs: 120_000 }))}
          >
            Start chat
          </Button>
          {model.isDefault ? null : (
            <Button variant="ghost" disabled={disabled} onPress={() => run(() => plugin.request('ide.setDefault', { model: model.id }))}>
              Make default
            </Button>
          )}
        </Row>
      </Stack>
    </Card>
  )
}

export default function Panel() {
  const current = read(state)
  const error = read(failure) ?? current?.error
  return (
    <Stack gap="md">
      <Row justify="between">
        <Heading>IDE models</Heading>
        <IconButton icon="refresh" label="Refresh models" disabled={read(busy)} onPress={refresh} />
      </Row>
      {error ? <Callout tone="danger" title="Something went wrong">{error}</Callout> : null}
      {current && !current.keySet ? (
        <Callout tone="warning" title="No API key">
          <Text>Orca has no IDE_API_KEY, so OpenCode cannot call IDE. Set it for your user and restart Orca.</Text>
        </Callout>
      ) : null}
      {current === null ? (
        <Spinner label="Reading IDE models" />
      ) : current.models.length === 0 && !error ? (
        <EmptyState title="No IDE models" icon="cloud" />
      ) : (
        <Stack gap="sm">
          <Textarea label="First message (optional)" value={read(prompt)} rows={2} onChange={(value) => set(prompt, value)} />
          {current.models.map((model) => (
            <ModelCard model={model} />
          ))}
        </Stack>
      )}
      <Text muted size="xs">
        {'Changes apply to new OpenCode sessions. Orca workers and automations take any model as --model ide/<id>.'}
      </Text>
    </Stack>
  )
}
