import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { Run } from '../types'

const running = atom({ plugin: 'GeminiClaude', key: 'running' } as const, [])
/// Finished runs, newest first.
const recent = atom({ plugin: 'GeminiClaude', key: 'recent' } as const, [])
const isOpen = atom({ plugin: 'GeminiClaude', key: 'isOpen' } as const, false)
const isHidden = atom({ plugin: 'GeminiClaude', key: 'isHidden' } as const, false)
const stepsShown = atom({ plugin: 'GeminiClaude', key: 'stepsShown' } as const, true)

// Agent types a Gemini run can't stand in for: a fork needs this conversation,
// web-fetch stands in for the WebFetch tool.
const NEVER_ASK = new Set(['fork', 'web-fetch'])
// ponytail: favours the two families named when this was written; edit to taste.
const FAVOURITES = /hydrogen|argon/
// ponytail: no time cap; runs are in the background, so a hung run stays "running" until the session ends. Add a $.clock cap if that bites.
/// Tool steps kept per run; the band shows the last few, the pane all of them.
const MAX_STEPS = 25
const PANE = 'gemini-runs'
// ponytail: keep in step with plugin.json by hand; no manifest read from a module.
const VERSION = '0.1.6'
// Windows caps a command line at 32767 characters, and agy takes the prompt only as an argument.
const MAX_PROMPT = 30_000
// ponytail: a guess at what the plan's unpublished rate limit bears; raise it if runs don't get throttled.
const MAX_PARALLEL = 5
const MAX_RECENT = 5

/// Model slugs `agy models` listed at session start; empty when agy is missing.
let models: string[] = []
/// How to invoke agy: its name on PATH, or its full install path when PATH lacks it.
let agy = 'agy'
/// Numbers each run, so a finished one can be taken off the `running` list.
let seq = 0
/// Numbers each delegate call's batch, named in its start reply and in the message that carries its replies.
let batchSeq = 0
/// The reply text each running run has written so far, by run id, for the status tool. Not state: it changes per word.
const partial = new Map<number, string>()
/// How much of a reply the status tool shows, from its end.
const MAX_REPLY = 4000
/// Writes to `running` go through one queue: with streaming, agents patch the shared list at once, and an update is read-then-write.
let queue: Promise<unknown> = Promise.resolve()
const inOrder = <T,>(fn: () => Promise<T>): Promise<T> => {
  const next = queue.then(fn, fn)
  queue = next.catch(() => {})
  return next
}

type Task = { model?: string; description: string; prompt: string }
type Tier = 'S' | 'M' | 'L'
type Verdict = { tier: Tier; effort: 'low' | 'medium' | 'high'; reason: string }

const AUTO = 'auto'
// arne's judge prompt (arne/hooks/backends.ts SYSTEM), kept equal by hand: a plugin can't import another's code.
const JUDGE = `You route a coding-assistant prompt to a model tier. Reply with JSON only:
{"tier":"S|M|L","effort":"low|medium|high","reason":"<6 words>"}
S = trivial lookup or edit, or a search, read or list (a subagent's brief to find or map code is S).
M = normal coding, including multi-step or multi-file chores: edits, re-renders, commits, running tools.
L = only when the hard part is the thinking: architecture, a race or subtle bug, a security review.
Many steps is not L: the model hands searches and grunt work to cheap subagents. When unsure, pick M.
Effort is high when the prompt asks to think hard or be careful, or touches security.`
// ponytail: arne's tiers onto Gemini families, Hydrogen as the Haiku stand-in; edit if Argon turns out weaker.
const FAMILY: Record<Tier, string> = { S: 'hydrogen', M: 'argon', L: 'argon' }

export const register: Register = (on, options) => {
  on('session.start', async ($, e, next) => {
    // A reload mid-run would otherwise leave the band stuck on "running"; runs found here died with the last session.
    const lost = await read($, running)
    await note($, `session start v${VERSION}${lost.length ? `; ${lost.length} run(s) died with the last session: ${lost.map(r => r.label).join(', ')}` : ''}`)
    await update($, running, () => [])
    await $.command.register({ name: 'gemini', description: 'Show the Gemini band again if hidden, and open the agent runs pane' })
    models = await listModels($)
    await note($, `agy at ${agy}, ${models.length} models`)
    if (models.length === 0) {
      $.ui.status('gemini: agy not found or signed out')
      return next(e)
    }
    await $.tool.register({
      name: 'delegate',
      description:
        'Run tasks on Google Gemini models through the Antigravity CLI (agy), as subagents. ' +
        'Whenever you consider spawning a subagent with the Agent tool, weigh this as an alternative: ' +
        'Gemini models are cheaper on Claude usage and suit routine coding, search and review. ' +
        'Each run starts cold in the session working directory with no memory of this conversation, ' +
        'so give it a complete brief. Its edits land in the working tree: review the diff before relying on it. ' +
        `Takes 1 to ${MAX_PARALLEL} tasks: they run in parallel in the background, one agy process each. ` +
        'The call returns at once; the replies arrive together later as a message from the GeminiClaude plugin, ' +
        'which starts a new turn, so do not wait or poll for them. Give parallel tasks files that do not overlap. ' +
        `Models: ${models.join(', ')}. Leave model out (or "${AUTO}") to have the arne judge pick the model and effort from the brief.`,
      inputSchema: {
        type: 'object',
        properties: {
          tasks: {
            type: 'array',
            minItems: 1,
            maxItems: MAX_PARALLEL,
            description: 'The tasks to run, in parallel when there are several',
            items: {
              type: 'object',
              properties: {
                model: {
                  type: 'string',
                  enum: [AUTO, ...models],
                  description: `The Gemini model slug, or "${AUTO}" (the default) to let the arne judge pick model and effort`,
                },
                description: { type: 'string', description: 'A short (3-5 word) description of the task' },
                prompt: { type: 'string', description: 'The complete brief for the Gemini agent' },
              },
              required: ['description', 'prompt'],
            },
          },
        },
        required: ['tasks'],
      },
      isDeferred: false,
    })
    await $.tool.register({
      name: 'status',
      description:
        'Check on Gemini runs started with mcp__GeminiClaude__delegate while they work in the background: for each ' +
        'running agent its model, time so far, current step, recent tool steps and the reply written so far; then the ' +
        `last ${MAX_RECENT} finished runs with their replies. Read-only and instant. Use it when you want an update; ` +
        'the full replies still arrive on their own as a message when a batch finishes, so do not poll it in a loop.',
      inputSchema: { type: 'object', properties: {} },
      isDeferred: false,
    })
    return next(e)
  })

  on('tool.call', { tool: 'mcp__GeminiClaude__status' }, async $ => {
    const now = Date.now()
    const tail = (s: string) => (s.length > MAX_REPLY ? `…${s.slice(-MAX_REPLY)}` : s)
    const runs = await read($, running)
    const done = await read($, recent)
    const live = runs.map(r => {
      const so = r.id !== undefined ? partial.get(r.id) : undefined
      return [
        `### ${r.label} (${r.model}), running ${r.started ? Math.round((now - r.started) / 1000) : '?'}s`,
        `Now: ${r.activity ?? 'starting'} · ${r.tools ?? 0} tool calls · ${r.tokens ?? 0} tokens`,
        ...(r.steps?.length ? ['Recent steps:', ...r.steps.slice(-8).map(s => `- ${s}`)] : []),
        so ? `Reply so far:\n${tail(so)}` : 'No reply text yet.',
      ].join('\n')
    })
    const finished = done.map(r =>
      [`### ${r.label} (${r.model}), ${r.ok === false ? 'failed' : 'done'} in ${r.seconds ?? '?'}s`, r.reply ? tail(r.reply) : '(reply not kept)'].join('\n'),
    )
    return {
      result: [
        `## Running (${runs.length})`,
        live.join('\n\n') || 'None.',
        `## Finished, newest first (${done.length})`,
        finished.join('\n\n') || 'None.',
      ].join('\n\n'),
    }
  })

  on('command.run', { command: 'gemini' }, async ($, e) => {
    if (String((e as any).args ?? '').trim() === 'log') {
      const lines = (await readLog($)).slice(-40).map(l => `${new Date(l.t).toLocaleString()}  ${l.text}`)
      return { text: lines.join('\n') ||'Log is empty.' }
    }
    await update($, isHidden, () => false)
    await $.ui.open({ id: PANE, title: 'Gemini agents' })
    return { text: `Gemini ${VERSION}: band shown, agents pane opened.` }
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Button, Text } = $.ui.resolve(e)
    const runs = await read($, running)
    const done = await read($, recent)
    const show = await read($, stepsShown)
    const one = (r: Run, live: boolean) => (
      <Box key={`${live ? 'r' : 'd'}-${r.id ?? r.label}-${r.started ?? ''}`} flexDirection="column">
        <Box flexDirection="row" gap={1}>
          <Text color={live ? 'suggestion' : r.ok === false ? 'error' : 'success'}>{live ? '›' : r.ok === false ? '✗' : '✓'}</Text>
          <Text weight="semibold" wrap="truncate-end">{r.label}</Text>
        </Box>
        <Box paddingLeft={2}>
          <Text dimColor>
            {r.model}
            {r.seconds !== undefined ? ` · ${r.seconds}s` : r.started ? ` · since ${new Date(r.started).toLocaleTimeString()}` : ''}
            {r.tokens ? ` · ${r.tokens.toLocaleString()} tokens` : ''}
            {r.thinking ? ` · ${r.thinking.toLocaleString()} thinking` : ''}
            {r.tools ? ` · ${r.tools} tool calls` : ''}
          </Text>
        </Box>
        {show && (r.steps ?? []).map((s, i) => (
          <Box key={`${r.id}-${i}`} paddingLeft={2}>
            <Text dimColor={!(live && s === r.activity)} wrap="truncate-end">{live && s === r.activity ? '▸' : '✓'} {s}</Text>
          </Box>
        ))}
        {show && live && r.activity && !(r.steps ?? []).includes(r.activity) && (
          <Box paddingLeft={2}>
            <Text color="suggestion">▸ {r.activity}</Text>
          </Box>
        )}
      </Box>
    )
    return (
      <Box flexDirection="column" rowGap={1}>
        {runs.length === 0 && done.length === 0 && <Text dimColor>No Gemini runs yet.</Text>}
        <Button key="steps" plain label={show ? '▴ collapse steps' : '▾ expand steps'} onPress={() => update($, stepsShown, s => !s)} />
        {runs.map(r => one(r, true))}
        {done.map(r => one(r, false))}
        {(await readLog($)).slice(-6).map(l => (
          <Text key={l.t + l.text} dimColor wrap="truncate-end">{new Date(l.t).toLocaleTimeString()} {l.text}</Text>
        ))}
        <Text dimColor>GeminiClaude v{VERSION} · /gemini log for more</Text>
      </Box>
    )
  })

  // Tells Claude, in plain words, that Gemini subagents exist; the tool schema alone is easy to overlook.
  on('prompt.compose', async ($, e, next) => {
    const out = await next(e)
    if (models.length === 0) return out
    const text =
      'Gemini subagents: the user has Gemini models available through the Antigravity CLI. ' +
      'For routine, self-contained work (searching, reading many files, simple edits, first-pass review), ' +
      'consider the mcp__GeminiClaude__delegate tool instead of a Claude subagent: write a complete brief, ' +
      'since it starts with no context, and review any diff it leaves. Prefer Claude for design-heavy or ' +
      'conversation-dependent work. If the user names a Gemini model (hydrogen, argon, flash), use it; otherwise leave model out and the arne judge picks model and effort. ' +
      `To have several Gemini agents work at once, list them as \`tasks\` in one call (up to ${MAX_PARALLEL}). ` +
      'A delegate call runs in the background and returns at once: the replies arrive later as a message from ' +
      'the GeminiClaude plugin that starts a new turn, so do not wait, sleep or poll; carry on or end your turn, ' +
      'and review the replies when they come. For an update before then (what each agent is doing, its reply so far), ' +
      'call mcp__GeminiClaude__status once; do not poll it in a loop.'
    return { sections: [...out.sections, { id: 'GeminiClaude:delegate', text, scope: 'session' }] }
  })

  on('tool.call', { tool: 'mcp__GeminiClaude__delegate' }, async ($, e) => {
    const { tasks } = e as unknown as { tasks?: Task[] }
    if (!Array.isArray(tasks) || tasks.length === 0 || tasks.length > MAX_PARALLEL)
      return { result: `Give 1 to ${MAX_PARALLEL} tasks in \`tasks\`, each with model, description and prompt.` }
    const unknown = tasks.find(t => t.model !== undefined && t.model !== AUTO && !models.includes(t.model))
    if (unknown) return { result: `Unknown model "${unknown.model}". Available: ${AUTO}, ${models.join(', ')}` }
    // A call that waited for agy sent the session nothing, and the desktop app ends a session after ~1000s of
    // silence. So the call returns at once; the batch runs on a timer, outside this dispatch, and its
    // replies come back as a prompt of their own, which starts a turn once the session is idle.
    const id = ++batchSeq
    const labels = tasks.map(t => t.description).join(', ')
    $.clock.after(1, () => {
      void (async () => {
        let text: string
        try {
          text = await runTasks($, tasks)
        } catch (err) {
          text = `The batch failed: ${err instanceof Error ? err.message : String(err)}`
        }
        await note($, `batch #${id} done, sending replies`)
        await $.prompt.submit({ text: `Gemini batch #${id} finished (${labels}):\n\n${text}` })
      })()
    })
    await note($, `batch #${id} started in the background: ${labels}`)
    return {
      result:
        `Started Gemini batch #${id} in the background (${tasks.length} task${tasks.length > 1 ? 's' : ''}: ${labels}). ` +
        'The replies arrive later as a message from the GeminiClaude plugin, which starts a new turn. ' +
        'Do not wait, sleep or poll for them: carry on with other work, or end your turn.',
    }
  })

  on('tool.call', { tool: 'Agent' }, async ($, e, next) => {
    const type = e.subagent_type ?? 'general-purpose'
    // Only the main thread's own spawns, never a subagent's.
    if (e.agentId !== undefined || NEVER_ASK.has(type)) return next(e)
    // autoHaiku: the arne judge reads the brief, and a trivial one runs on Haiku. A model Claude named stands.
    if (options.autoHaiku === true && e.model === undefined && (await judge($, e.prompt))?.tier === 'S')
      return next({ ...e, model: 'haiku' })
    // Asking is off unless the user opts in: Claude picks Gemini itself, guided by the prompt.compose section.
    if (options.askOnSpawn !== true || models.length === 0) return next(e)

    const picks = [...models.filter(m => FAVOURITES.test(m)), ...models.filter(m => !FAVOURITES.test(m))].slice(0, 3)
    const claude = `Claude (${type})`
    let answer: string
    try {
      answer = await $.ui.ask(`Which model should run "${e.description}"?`, {
        header: 'Subagent',
        options: [claude, ...picks],
      })
    } catch {
      return next(e) // dismissed, or nobody to ask
    }
    const model = answer.trim()
    if (!models.includes(model)) return next(e)

    const started = Date.now()
    const text = await runAgy($, model, e.prompt, e.description)
    return {
      result: {
        status: 'completed',
        agentId: `gemini-${e.tool_use_id}`,
        agentType: type,
        resolvedModel: model,
        prompt: e.prompt,
        content: [{ type: 'text', text: `[ran on ${model} via agy, picked by the user]\n\n${text}` }],
        totalToolUseCount: 0,
        totalDurationMs: Date.now() - started,
        totalTokens: 0,
        usage: {
          input_tokens: 0,
          output_tokens: 0,
          cache_creation_input_tokens: null,
          cache_read_input_tokens: null,
          server_tool_use: null,
          service_tier: null,
          cache_creation: null,
        },
        canContinueAgent: false,
      },
    }
  })

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    const runs = await read($, running)
    const done = await read($, recent)
    const open = await read($, isOpen)
    const now = runs[runs.length - 1] // the latest-started run still in flight
    const shown: Run | null = now ?? done[0] ?? null
    if (e.props.hasSurvey || models.length === 0 || (await read($, isHidden))) return next(e)
    const ui = e.surface === 'terminal' ? { ...$.ui.resolve(e), Svg: undefined } : $.ui.resolve(e) // the terminal answers Svg with an empty Box
    const { Box, Button, Text } = ui
    const below = await next(e) // other mods' bands stack under this one
    const tokens = shown?.tokens ? ` · ${shown.tokens.toLocaleString()} tokens` : ''
    const status =
      shown === null
        ? `ready · ${models.length} models`
        : runs.length > 1
          ? `${runs.length} agents`
          : now
            ? `${shown.model} · ${shown.label}${shown.activity ? ` · ${shown.activity}` : ""}${live(shown)}`
            : `${shown.model} · ${shown.label} · ${shown.seconds}s${tokens}${shown.tools ? ` · ${shown.tools} tools` : ''}`
    const log = await readUsage($)
    const h5 = sum(log.filter(x => x.t > Date.now() - WINDOW))
    const wk = sum(log)
    const mark = shown === null || now ? null : shown.ok === false ? '✗' : '✓'
    return (
      <Box flexDirection="column" rowGap={e.surface === 'terminal' ? 0 : 1}>
        {/* The apps draw their own panel behind the band, so a box of the mod's would be a box in a box: only the terminal gets the outline. */}
        <Box flexDirection="column" borderStyle={e.surface === 'terminal' ? 'round' : undefined} borderColor="promptBorder" paddingX={1}>
          <Box flexDirection="row" alignItems="center" gap={1}>
            {icon(ui, 'sparkles', 'accent', 16)}
            <Text weight="semibold">Gemini</Text>
            {now && icon(ui, 'running', 'accent')}{now && <Text color="suggestion">running</Text>}
            {mark && icon(ui, mark === '✓' ? 'check' : 'x', mark === '✓' ? 'ok' : 'error')}
            <Box flexGrow={1} flexShrink={1} minWidth={0}>
              <Text dimColor wrap="truncate-end">{status}</Text>
            </Box>
            <Text dimColor>5h {h5.runs} · {short(h5.tokens)}</Text>
            <Button key="details" plain label="Details" onPress={() => $.ui.open({ id: PANE, title: 'Gemini agents' })} />
            {icon(ui, open ? 'up' : 'down')}
            <Button key="agents" plain label="agents" onPress={() => update($, isOpen, o => !o)} />
            <Button key="hide" plain label="Hide" onPress={() => update($, isHidden, () => true)} />
          </Box>
          {/* One row per agent still in flight; a finished one drops off. */}
          {(open || runs.length > 1) &&
            runs.map(r => (
              <Box key={String(r.id)} flexDirection="column">
                <Box flexDirection="row" gap={1}>
                  {icon(ui, 'running', 'accent')}
                  <Box flexGrow={1} flexShrink={1} minWidth={0}>
                    <Text wrap="truncate-end">{r.label}</Text>
                  </Box>
                  {/* ponytail: start time, not a live counter; tick an atom with $.clock.every if one is wanted. */}
                  <Text dimColor>{r.model}{open && r.started ? ` · since ${new Date(r.started).toLocaleTimeString()}` : ''}{live(r)}</Text>
                </Box>
                {/* What the agent is doing now, and the steps before it. */}
                {(open ? (r.steps ?? []).filter(s => s !== r.activity).slice(-4) : []).map((s, i) => (
                  <Box key={`${r.id}-s${i}`} paddingLeft={2}>
                    <Text dimColor wrap="truncate-end">✓ {s}</Text>
                  </Box>
                ))}
                {r.activity && (
                  <Box paddingLeft={2}>
                    <Text color="suggestion" wrap="truncate-end">▸ {r.activity}</Text>
                  </Box>
                )}
              </Box>
            ))}
          {open && (
            <Box flexDirection="column">
              <Text dimColor>last 5h: {fmt(h5)}</Text>
              <Text dimColor>last 7 days: {fmt(wk)}</Text>
              <Text dimColor>counted by this mod; agy's real quota shows only in its own /usage</Text>
            </Box>
          )}
          {open && runs.length === 0 && <Text dimColor>no agents running</Text>}
          {open &&
            done.map((r, i) => (
              <Box key={`done-${i}`} flexDirection="row" gap={1}>
                {icon(ui, r.ok === false ? 'x' : 'check', r.ok === false ? 'error' : 'ok')}
                <Box flexGrow={1} flexShrink={1} minWidth={0}>
                  <Text dimColor wrap="truncate-end">{r.label}</Text>
                </Box>
                <Text dimColor>{r.model} · {r.seconds}s{r.tokens ? ` · ${r.tokens.toLocaleString()} tokens` : ''}</Text>
              </Box>
            ))}
        </Box>
        {below}
      </Box>
    )
  })
}

// Lucide icons (ISC licence), 24px viewBox, as inner SVG markup.
const ICONS = {
  sparkles: '<path d="M9.937 15.5A2 2 0 0 0 8.5 14.063l-6.135-1.582a.5.5 0 0 1 0-.962L8.5 9.936A2 2 0 0 0 9.937 8.5l1.582-6.135a.5.5 0 0 1 .963 0L14.063 8.5A2 2 0 0 0 15.5 9.937l6.135 1.581a.5.5 0 0 1 0 .964L15.5 14.063a2 2 0 0 0-1.437 1.437l-1.582 6.135a.5.5 0 0 1-.963 0z"/><path d="M20 3v4M22 5h-4M4 17v2M5 18H3"/>',
  running: '<path d="M21 12a9 9 0 1 1-6.219-8.56"><animateTransform attributeName="transform" type="rotate" from="0 12 12" to="360 12 12" dur="1s" repeatCount="indefinite"/></path>',
  check: '<path d="M20 6 9 17l-5-5"/>',
  x: '<path d="M18 6 6 18M6 6l12 12"/>',
  down: '<path d="m6 9 6 6 6-6"/>',
  up: '<path d="m18 15-6-6-6 6"/>',
} as const
// Colourblind-safe: blue for ok/accent, orange for failure (not green/red).
const TONE = { accent: '#58a6ff', ok: '#58a6ff', error: '#f0883e', dim: '#8b949e' } as const
const GLYPH = { sparkles: '✦', running: '›', check: '✓', x: '✗', down: '▾', up: '▴' } as const
const COLOR = { accent: 'suggestion', ok: 'success', error: 'error', dim: undefined } as const

/// A Lucide icon where the surface can draw SVG, the old glyph in the terminal.
function icon(ui: any, name: keyof typeof ICONS, tone: keyof typeof TONE = 'dim', size = 14) {
  const { Svg, Text } = ui
  if (!Svg) return <Text color={COLOR[tone]}>{GLYPH[name]}</Text>
  const source = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" stroke="${TONE[tone]}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${ICONS[name]}</svg>`
  return <Svg source={source} alt={name} width={size} height={size} isInteractive={name === 'running'} />
}

/// The live counters of a run in flight, as a suffix: " · 3 tools · 120 thinking".
function live(r: Run): string {
  return `${r.tools ? ` · ${r.tools} tools` : ''}${r.thinking ? ` · ${r.thinking.toLocaleString()} thinking` : ''}`
}

/// arne's Haiku judge on a brief: tier and effort, or undefined when it doesn't answer in time or in shape.
async function judge($: EngineInterface, brief: string): Promise<Verdict | undefined> {
  try {
    const r = await $.model.complete({ model: 'haiku', prompt: brief.slice(0, 4000), system: JUDGE, effort: 'low', timeoutMs: 3000 })
    const m = r.isAnswered ? r.text.match(/\{[\s\S]*\}/) : null
    const v = m ? JSON.parse(m[0]) : undefined
    if (!['S', 'M', 'L'].includes(v?.tier) || !['low', 'medium', 'high'].includes(v?.effort)) return undefined
    return { tier: v.tier, effort: v.effort, reason: String(v.reason ?? '').slice(0, 80) }
  } catch (err) {
    await note($, `judge failed: ${String(err)}`)
    return undefined
  }
}

/// A verdict to an agy slug: the tier's family at the verdict's effort (L at high), else the nearest that exists.
function slugFor(v: Verdict | undefined, slugs: string[]): string {
  const { tier, effort } = v ?? { tier: 'M' as Tier, effort: 'medium' }
  const family = slugs.filter(s => s.includes(FAMILY[tier]))
  const want = tier === 'L' ? 'high' : effort
  return (
    family.find(s => s.endsWith(`-${want}`)) ??
    family.find(s => s.endsWith('-medium')) ??
    family[0] ??
    slugs.find(s => FAVOURITES.test(s)) ??
    slugs[0]!
  )
}

/// The model slugs agy offers this account, read off `agy models`. Also settles `agy`:
/// an app launched before agy's installer edited PATH can't find it by name, so fall
/// back to the installer's own location.
async function listModels($: EngineInterface): Promise<string[]> {
  const local = await $.env.get('LOCALAPPDATA')
  const candidates = ['agy', ...(local ? [`${local}\\agy\\bin\\agy.exe`] : [])]
  for (const bin of candidates) {
    try {
      const { exitCode, stdout } = await $.process.run([bin, 'models'])
      if (exitCode !== 0) continue
      agy = bin
      // ponytail: takes each line's first token that looks like a slug; adjust if agy's table changes.
      return stdout
        .split('\n')
        .map(line => line.trim().split(/\s+/)[0] ?? '')
        .filter(slug => /^[a-z][a-z0-9.-]*-[a-z0-9.-]+$/.test(slug))
    } catch {
      // not runnable at this path; try the next
    }
  }
  return []
}

/// Runs a delegate call's tasks in parallel and joins their replies, one section per task when there are several.
async function runTasks($: EngineInterface, tasks: Task[]): Promise<string> {
  const replies = await Promise.all(
    tasks.map(async t => {
      if (t.model !== undefined && t.model !== AUTO) return { model: t.model, text: await runAgy($, t.model, t.prompt, t.description) }
      const v = await judge($, t.prompt)
      const model = slugFor(v, models)
      const text = await runAgy($, model, t.prompt, t.description)
      return { model, text: `[arne: ${model}, ${v ? `${v.tier} · ${v.effort} · ${v.reason}` : 'judge gave no verdict, default'}]\n\n${text}` }
    }),
  )
  if (replies.length === 1) return replies[0]!.text
  return replies.map((r, i) => `## ${i + 1}. ${tasks[i]!.description} (${r.model})\n\n${r.text}`).join('\n\n')
}

/// Runs one headless agy task and answers its reply, or why it failed. The band above the prompt follows it.
async function runAgy($: EngineInterface, model: string, prompt: string, label: string): Promise<string> {
  const started = Date.now()
  const id = ++seq
  let out: { text: string; ok: boolean; tokens?: number; thinking?: number; tools?: number; steps?: string[] } = { text: '', ok: false }
  const patch = (p: Partial<Run>) => inOrder(() => update($, running, runs => runs.map(r => (r.id === id ? { ...r, ...p } : r))))
  try {
    await inOrder(() => update($, running, runs => [...runs, { id, model, label, started, activity: 'starting…' }]))
    await update($, isHidden, () => false)
    await note($, `run #${id} start ${model}: ${label}`)
    out = await callAgy($, model, prompt, patch, text => partial.set(id, text))
    return out.text
  } catch (err) {
    await note($, `run #${id} threw: ${err instanceof Error ? (err.stack ?? err.message) : String(err)}`)
    throw err
  } finally {
    const seconds = Math.round((Date.now() - started) / 100) / 10
    // `recent` first, so the band never draws the previous result between the two writes.
    await update($, recent, rs =>
      [{ model, label, seconds, tokens: out.tokens, thinking: out.thinking, tools: out.tools, steps: out.steps, ok: out.ok, reply: out.text.slice(-MAX_REPLY) }, ...rs].slice(0, MAX_RECENT),
    )
    partial.delete(id)
    await logUsage($, out.tokens ?? 0, out.tools ?? 0)
    await note($, `run #${id} ${out.ok ? 'ok' : `FAILED: ${out.text.slice(0, 300)}`} (${seconds}s, ${out.tokens ?? 0} tokens)`)
    await inOrder(() => update($, running, runs => runs.filter(r => r.id !== id)))
  }
}

type Logged = { t: number; tokens: number; tools: number }
const WINDOW = 5 * 3_600_000 // agy's quota window; the weekly cap is a week
const WEEK = 7 * 24 * 3_600_000

type Entry = { t: number; text: string }
/// A rolling log kept in the store (the mod has no filesystem) and mirrored to the debug log; it never throws.
async function readLog($: EngineInterface): Promise<Entry[]> {
  try {
    const v = await $.store.get('log')
    return Array.isArray(v) ? (v as Entry[]) : []
  } catch {
    return []
  }
}
async function note($: EngineInterface, text: string) {
  try {
    $.ui.log(text, { to: 'debug' })
    await $.store.set('log', [...(await readLog($)), { t: Date.now(), text: text.slice(0, 1500) }].slice(-200))
  } catch {
    // logging must never break a run
  }
}

/// Finished runs of the last week, kept across sessions in the store (agy has no headless /usage).
async function readUsage($: EngineInterface): Promise<Logged[]> {
  const v = await $.store.get('usage')
  return Array.isArray(v) ? (v as Logged[]).filter(x => x.t > Date.now() - WEEK) : []
}
async function logUsage($: EngineInterface, tokens: number, tools: number) {
  await $.store.set('usage', [...(await readUsage($)), { t: Date.now(), tokens, tools }].slice(-500))
}
const sum = (xs: Logged[]) => ({ runs: xs.length, tokens: xs.reduce((a, x) => a + x.tokens, 0), tools: xs.reduce((a, x) => a + x.tools, 0) })
const short = (n: number) => (n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${Math.round(n / 1e3)}k` : String(n))
const fmt = (u: ReturnType<typeof sum>) => `${u.runs} runs · ${short(u.tokens)} tokens · ${u.tools} tools`

/// Headless agy auto-denies reads and writes outside its working directory. Any absolute Windows path
/// named in the brief is added with --add-dir (a file adds its folder), so the brief just works.
function addDirArgs(prompt: string): string[] {
  const dirs = new Set<string>()
  for (const m of prompt.matchAll(/[A-Za-z]:[/\x5c][^\s"'<>|*?`]*/g)) {
    const p = m[0].replace(/[.,;:)\]]+$/, '').replace(/[/\x5c]+$/, '')
    dirs.add(/[/\x5c][^/\x5c]*\.[A-Za-z0-9]+$/.test(p) ? p.replace(/[/\x5c][^/\x5c]*$/, '') : p)
  }
  return [...dirs].filter(d => d.length > 3).flatMap(d => ['--add-dir', d])
}

/// One line for a tool step: its name and the first string argument (a command, a path, a query).
function describe(s: { tool_name?: string; tool_info?: { parameters?: Record<string, unknown> } }): string {
  const arg = Object.values(s.tool_info?.parameters ?? {}).find(v => typeof v === 'string') as string | undefined
  const one = (arg ?? '').replace(/\s+/g, ' ').trim()
  return `${s.tool_name ?? 'tool'}${one ? ` ${one.length > 70 ? `${one.slice(0, 70)}…` : one}` : ''}`
}

/// Runs agy with `--output-format stream-json` and feeds each event to `patch`, so the band shows
/// the tool it is on, a token and thinking count, and the last few steps. Resolves with the final reply.
async function callAgy(
  $: EngineInterface,
  model: string,
  prompt: string,
  patch: (p: Partial<Run>) => Promise<unknown>,
  live: (text: string) => void,
): Promise<{ text: string; ok: boolean; tokens?: number; thinking?: number; tools?: number; steps?: string[] }> {
  if (prompt.length > MAX_PROMPT)
    return {
      text: `The brief is ${prompt.length} characters, over the ${MAX_PROMPT} limit. Write the long part to a file in the working directory and name that file in a shorter brief.`,
      ok: false,
    }
  let buf = ''
  let err = ''
  let reply = ''
  let writing = false
  let steps: string[] = []
  let tokens = 0
  let thinking = 0
  let tools = 0
  let final: { status?: string; response?: string; error?: unknown; denied_actions?: { action?: string }[]; usage?: { total_tokens?: number; thinking_tokens?: number } } | undefined
  const handle = async (line: string) => {
    let ev: any
    try {
      ev = JSON.parse(line)
    } catch {
      return
    }
    if (ev?.event === 'result') {
      final = ev.result ?? {}
      return
    }
    const s = ev?.step_update
    if (ev?.event !== 'step_update' || !s) return
    if (s.step_type === 'tool' && s.state === 'ACTIVE') {
      writing = false
      tools++
      const now = describe(s)
      steps = [...steps, now].slice(-MAX_STEPS)
      await patch({ activity: now, steps, tools })
    } else if (s.step_type === 'agent_response') {
      if (typeof s.text_delta === 'string') {
        reply += s.text_delta
        live(reply)
        // Once per stretch of writing, not per delta, so the band doesn't redraw on every word.
        if (!writing) {
          writing = true
          await patch({ activity: 'writing reply…' })
        }
      }
      if (s.usage) {
        tokens += s.usage.total_tokens ?? 0
        thinking += s.usage.thinking_tokens ?? 0
        await patch({ tokens, thinking })
      }
    }
  }
  let code: number | null = null
  try {
    const proc = $.process.spawn({ argv: [agy, '-p', prompt, '--model', model, '--output-format', 'stream-json', ...addDirArgs(prompt)] })
    await patch({ activity: 'thinking…' })
    for (;;) {
      const n = await proc.next()
      if (n.done) {
        code = n.value.code
        break
      }
      if (n.value.stream === 'stderr') {
        err += n.value.text
        continue
      }
      buf += n.value.text
      const lines = buf.split('\n')
      buf = lines.pop() ?? ''
      for (const line of lines) await handle(line)
    }
    if (buf.trim()) await handle(buf)
    // Why the stream ended: exit code, whether agy sent its final result, and any stderr. A run with no line here hung.
    await note($, `agy stream ended: exit ${code}, result ${final ? `status ${final.status ?? 'none'}` : 'missing'}${err.trim() ? `, stderr: ${err.trim().slice(-300)}` : ''}`)
  } catch (err2) {
    await note($, `agy threw while streaming: ${String(err2)}`)
    return { text: `agy did not finish: ${String(err2)}`, ok: false, tokens, thinking, tools, steps }
  }
  const total = final?.usage?.total_tokens ?? tokens
  const think = final?.usage?.thinking_tokens ?? thinking
  if (!final)
    return { text: reply.trim() || `agy exited ${code}: ${err.trim()}`, ok: false, tokens: total, thinking: think, tools, steps }
  if (final.error || (code !== null && code !== 0)) {
    const why = final.error ? (typeof final.error === 'string' ? final.error : JSON.stringify(final.error)) : err.trim()
    return { text: `agy failed (${final.status ?? `exit ${code}`}): ${why}`, ok: false, tokens: total, thinking: think, tools, steps }
  }
  const blocked = final.denied_actions?.map(a => a.action).filter(Boolean) ?? []
  if (blocked.length && !(final.response ?? reply).trim())
    return {
      text: `agy was denied ${[...new Set(blocked)].join(', ')} and produced no output. Headless agy cannot ask for approval. Name the absolute folder it needs in the brief (it is added to the workspace), or add an allow-rule in ~/.gemini/antigravity-cli/settings.json.`,
      ok: false, tokens: total, thinking: think, tools, steps,
    }
  const denied = err.trim() ? `\n\nagy notices (soft-denied actions show here):\n${err.trim()}` : ''
  return { text: `${final.response ?? reply}${denied}`, ok: true, tokens: total, thinking: think, tools, steps }
}
