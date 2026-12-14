# Orca

Orca does not call models itself. It runs agent CLIs (Claude Code, Codex, OpenCode, Pi and others) in worktrees. IDE gets into Orca through **OpenCode**, which takes an OpenAI-compatible provider and which Orca launches with a model id.

`setup.mjs` reads the live catalog from `GET /v1/models` and writes an `ide` provider into OpenCode's config (`~/.config/opencode/opencode.json`): every ready text model, with its context and output limits, image input, tool calling, reasoning, and prices. Everything else in the config is kept. The key is not written: OpenCode reads it from `IDE_API_KEY`.

## Orca plugin

This folder is also an Orca plugin, **Industrial Data Inference** (`orca-plugin.json`, `src/`). It runs the same `setup.mjs` code:

- **IDE models** panel (right sidebar): every IDE model with its thinking level and context size, **Make default**, and **Start chat**, which opens OpenCode on that model in the current workspace, with an optional first message.
- **Status bar**: the default model and its thinking level, e.g. `IDE: Qwen4 35B A3B · xhigh`. Click it to start OpenCode on the default model. It turns orange when the catalog can't be read or no `IDE_API_KEY` is set.
- **Command palette**: *IDE: Start OpenCode on the default model* and *IDE: Refresh models*. Opening the panel or running Refresh also adds models IDE has added since.

Install or update it from this folder (Orca asks you to approve it, because its worker runs as your user):

```bash
orca plugin install dashline/orca-ide-plugin
```

## Any IDE model from Orca's CLI, workers and automations

```bash
orca agent launch --agent opencode --model ide/qwen3.8-27b
orca worktree create --name fix-x --agent opencode --model ide/qwen4-35b-a3b --prompt "..."
orca orchestration worker-start --agent opencode --model ide/qwen4-35b-a3b ...
orca automations create --name "Nightly review" --trigger daily --prompt "..." --provider opencode --extra-agent-args="--model ide/qwen4-35b-a3b"
```

Leave out `--model` to use the default from the panel or `opencode.json`.

## Set up

1. Install OpenCode: `npm i -g opencode-ai`.
2. Create a key at <https://infer.industrialdata.ca/account> with **Internet: any Core** (or **Internet: my Cores**) turned on, and set it for your user:
   - Windows: `setx IDE_API_KEY ide_sk_...`
   - macOS/Linux: `export IDE_API_KEY=ide_sk_...` in your shell profile
3. Add the provider, from this folder (or a clone of [dashline/orca-ide-plugin](https://github.com/dashline/orca-ide-plugin)): `node setup.mjs`
4. Restart Orca, turn on OpenCode in **Settings → Agents**, and check it is there: `orca agent installed`.
5. Launch an agent on IDE:
   ```bash
   orca agent launch --agent opencode --model ide/qwen4-35b-a3b
   orca worktree create --name my-task --agent opencode --model ide/qwen4-35b-a3b --prompt "..."
   ```
   `orca agent models --agent opencode` lists the `ide/...` ids.

Run `setup.mjs` again when IDE adds models. It keeps the thinking and context choices below.

## Thinking and context size

Each model gets OpenCode **variants** for its thinking, from what its chat template accepts:

| Model | Variants |
| --- | --- |
| Qwen4 (catalog lists `reasoning_effort`: low, high, xhigh) | `none`, `low`, `high`, `xhigh` |
| Qwen3.8 | `none`, `low`, `medium`, `xhigh` (the model's default) |
| Qwen3.6, Nemotron | `none`, `on` |

`none` turns thinking off and, for Qwen, uses the model card's sampler for direct answers (temperature 0.7, top_p 0.8, top_k 20, min_p 0).

- **Switch while working**: Ctrl+T in OpenCode (an Orca terminal tab), or `opencode run --variant high`.
- **Set the default** for new sessions, including Orca chats:
  ```bash
  node setup.mjs --thinking none                    # every model
  node setup.mjs --thinking qwen4-35b-a3b=high      # one model
  node setup.mjs --thinking default                 # back to each model's own
  ```
  A level a model lacks maps to its nearest one (`high` on Qwen3.8 is `xhigh`; any level on an on/off model is `on`).
- **Context size**: `--context 32k` for every model, or `--context qwen3.6-35b-a3b=131072` for one. It can only be smaller than the model's window; OpenCode compacts the conversation when it fills. The output limit is a quarter of the context, at most 32K, because OpenCode keeps that much free for the reply.

## One model, one thinking level

```bash
node setup.mjs --only qwen4-35b-a3b --thinking qwen4-35b-a3b=xhigh
```

OpenCode then offers only that model (`whitelist`, and `enabled_providers: ["ide"]` hides every other provider), uses it for small tasks such as titles too (`model` and `small_model`), and keeps `xhigh` as its only variant, so Ctrl+T and `--variant` cannot change it. Every request carries `reasoning: { enabled: true, effort: "xhigh" }`. Running the script again keeps the lock; `--only all` removes it.

## Options

| Option | |
| --- | --- |
| `--print` | Print `provider.ide` instead of writing. Use it when your config is `opencode.jsonc` or has comments. |
| `--config <path>` | Write another config, such as a project's `opencode.json`. |
| `--base-url <url>` | Another IDE endpoint (or `IDE_BASE_URL`). Must be https, except on localhost. |
| `--thinking <level>` / `--context <tokens>` | See above. `<model>=<value>` for one model; repeatable. |
| `--run-on pool\|key` | `pool` (default) sends `X-Ide-Exclude-Own-Cores: true`, like the VS Code extension. `key` lets the key's Internet boxes decide. |

## Develop

```bash
npm install
npm test            # setup.mjs
npm run typecheck
npm run test:plugin # needs Orca: panel and worker tests, then a render with the live catalog
```
