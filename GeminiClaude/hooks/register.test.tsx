import { expect, mock, test } from 'claude-code/testing'

// The test runner has timers; the mod's own type-check config (no DOM, no node types) does not declare them.
declare const setTimeout: (fn: (value?: unknown) => void, ms: number) => unknown

// `agy models` as agy 1.6.1 prints it. Refresh it when the families change: routing picks from these names.
const MODELS = `gemini-4-neon-high\tGemini Neon (High)
gemini-4-neon-xhigh\tGemini Neon (XHigh)
gemini-4-neon-medium\tGemini Neon (Medium)
gemini-4-neon-low\tGemini Neon (Low)
gemini-4-carbon-medium\tGemini Carbon (Medium)
gemini-4-carbon-high\tGemini Carbon (High)
gemini-4-carbon-low\tGemini Carbon (Low)
gemini-helium-high\tGemini Helium (High)
gemini-helium-xhigh\tGemini Helium (XHigh)
gemini-helium-medium\tGemini Helium (Medium)
gemini-helium-low\tGemini Helium (Low)
gemini-4-hydrogen-high\tGemini Hydrogen (High)
gemini-4-hydrogen-xhigh\tGemini Hydrogen (XHigh)
gemini-4-hydrogen-medium\tGemini Hydrogen (Medium)
gemini-4-hydrogen-low\tGemini Hydrogen (Low)
gemini-pro-orchestrator-neon\tOrchestrator (Neon)
gemini-pro-orchestrator\tOrchestrator (Carbon)
claude-opus-5-5-low\tClaude Opus 5.5 (Low)
claude-opus-5-5-medium\tClaude Opus 5.5 (Medium)
claude-opus-5-5-high\tClaude Opus 5.5 (High)
claude-sonnet-5-5-low\tClaude Sonnet 5.5 (Low)
claude-sonnet-5-5-medium\tClaude Sonnet 5.5 (Medium)
claude-sonnet-5-5-high\tClaude Sonnet 5.5 (High)
`
const SLUGS = [
  'gemini-4-neon-high',
  'gemini-4-neon-xhigh',
  'gemini-4-neon-medium',
  'gemini-4-neon-low',
  'gemini-4-carbon-medium',
  'gemini-4-carbon-high',
  'gemini-4-carbon-low',
  'gemini-helium-high',
  'gemini-helium-xhigh',
  'gemini-helium-medium',
  'gemini-helium-low',
  'gemini-4-hydrogen-high',
  'gemini-4-hydrogen-xhigh',
  'gemini-4-hydrogen-medium',
  'gemini-4-hydrogen-low',
  'gemini-pro-orchestrator-neon',
  'gemini-pro-orchestrator',
  'claude-opus-5-5-low',
  'claude-opus-5-5-medium',
  'claude-opus-5-5-high',
  'claude-sonnet-5-5-low',
  'claude-sonnet-5-5-medium',
  'claude-sonnet-5-5-high',
]
const OK = {
  exitCode: 0,
  stderr: '',
  stdout:
    '{"conversation_id":"cbb68b52","status":"SUCCESS","response":"pong\\n","duration_seconds":2.57,"num_turns":1,"usage":{"input_tokens":12263,"output_tokens":1,"thinking_tokens":0,"cache_read_tokens":0,"total_tokens":12264}}',
}
const FAIL = {
  exitCode: 1,
  stderr: 'error: boom happened',
  stdout:
    '{"conversation_id":"","status":"ERROR","response":"","error":"boom happened","duration_seconds":0,"num_turns":0,"usage":{"input_tokens":0,"output_tokens":0,"thinking_tokens":0,"cache_read_tokens":0,"total_tokens":0},"finished_reason":"error"}',
}
type Run = { exitCode: number; stdout: string; stderr: string; chunks?: string[] }
const MODEL = 'gemini-4-hydrogen-low'
const LOCAL = 'C:\\L'
const BAND = (surface: 'terminal' | 'desktop') =>
  ({
    plugin: 'GeminiClaude',
    component: 'AbovePrompt',
    surface,
    props: {
      hasSurvey: false,
      isCollapsed: false,
      isWorking: false,
      maxRows: 20,
      bodyColumns: 80,
      scroll: { offset: 0, bodyRows: 20 },
      view: {},
    },
  }) as const

/** Installs engine stubs and starts the session. `agyRun` answers each run's brief; every run's argv and brief are recorded. */
async function boot(
  $: any,
  on: any,
  agyRun: (brief: string) => Run | Promise<Run> = () => OK,
  models: Run | 'missing' = { exitCode: 0, stdout: MODELS, stderr: '' },
) {
  const spawned: { argv: string[]; brief: string }[] = []
  const tools: any[] = []
  const status: (string | undefined)[] = []
  on('env.get', (_: any, e: any) => ({ value: e.name === 'HOME' || e.name === 'USERPROFILE' ? '/home/me' : LOCAL }))
  /** The person's answer to a folder question, and the questions put to them. */
  const person = { answer: 'Allow', asked: [] as string[], submitFails: false }
  // Windows adds a drive and backslashes to these POSIX fixtures; take them off again.
  const posix = (p: string) => p.replace(/^[A-Za-z]:(?=[\\/])/, '').replace(/\\/g, '/')
  on('fs.stat', (_: any, e: any) => ({ value: { kind: 'dir', size: 0, mtimeMs: 0, isLink: false, realPath: posix(e.path).replace('/link-home', '/home/me') } }))
  on('tool.call', { tool: 'AskUserQuestion' }, (_: any, e: any) => {
    const q = e.questions[0].question
    person.asked.push(q)
    return { result: { questions: e.questions, answers: { [q]: person.answer } } }
  })
  on('fs.read', () => ({ value: '{"version":"9.9.9"}' }))
  mock.store(on)
  on('command.register', () => ({ value: undefined }))
  on('tool.register', (_: any, e: any) => {
    tools.push(e)
    return { value: { tool: e.name } }
  })
  on('ui.log', () => ({ value: undefined }))
  on('ui.status', (_: any, e: any) => {
    status.push(e.text)
    return { value: undefined }
  })
  on('process.run', async () => {
    if (models === 'missing') throw new Error('ENOENT')
    return { value: models }
  })
  // agyRun still answers with the old one-shot envelope; the stub replays it as agy's stream: the envelope as the `result` event.
  on('process.spawn', async function* (_: any, e: any) {
    const brief = JSON.parse(e.input).message.content
    spawned.push({ argv: [...e.argv], brief })
    const r = await agyRun(brief)
    if (r.chunks) {
      for (const text of r.chunks) yield { stream: 'stdout', text }
      return { value: { code: r.exitCode, signal: null } }
    }
    let env: any
    try {
      env = JSON.parse(r.stdout)
    } catch {}
    if (env && typeof env === 'object') yield { stream: 'stdout', text: JSON.stringify({ event: 'result', result: env }) + '\n' }
    else if (r.stdout.trim()) yield { stream: 'stdout', text: r.stdout }
    if (r.stderr) yield { stream: 'stderr', text: r.stderr }
    return { value: { code: r.exitCode, signal: null } }
  })
  const clock = mock.clock(on)
  const submitted: string[] = []
  on('prompt.submit', (_: any, e: any) => (person.submitFails ? { drop: 'busy' } : (submitted.push(e.text), { text: e.text })))
  on('session.start', (_: any, e: any) => ({ cwd: e.cwd }))
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  /** Calls delegate. A started batch runs on the clock; this answers the replies its message carries, header cut. */
  const call = async (tasks: unknown[]) => {
    const r = await $.tool.call({ tool: 'mcp__GeminiClaude__delegate', tasks })
    const started = /^Started Gemini batch #(\d+)/.exec(text(r))
    if (!started) return r
    await clock.advance(1)
    const head = `Gemini batch #${started[1]} finished`
    let msg: string | undefined
    while (!(msg = submitted.find(s => s.startsWith(head)))) await new Promise(res => setTimeout(res, 5))
    return { result: msg.slice(msg.indexOf(':\n\n') + 3) }
  }
  const delegate = (model: string, prompt: string, description = 'd') => call([{ model, description, prompt }])
  const batch = (tasks: { model?: string; description: string; prompt: string; addDirs?: string[] }[]) => call(tasks)
  const runs = () => spawned
  return { tools, status, delegate, batch, runs, submitted, person, call, clock }
}
const log = async ($: any): Promise<string> => (await $.command.run({ command: 'gemini', args: 'log' })).text
const text = (r: any): string => String(r?.result?.result ?? r?.result ?? '')

test('1 model enum is the listed slugs in order', async ($, on) => {
  const t = await boot($, on)
  expect(t.tools.map((x: any) => x.name)).toEqual(['delegate', 'status'])
  expect(t.tools[0].inputSchema.properties.tasks.items.properties.model.enum).toEqual(['auto', ...SLUGS])
})

test('2 agy missing: no tool, status says so', async ($, on) => {
  const t = await boot($, on, undefined, 'missing')
  expect(t.tools.length).toBe(0)
  expect(t.status.some(s => s?.includes('agy not found'))).toBe(true)
})

test('3 success returns pong with exact argv', async ($, on) => {
  const t = await boot($, on)
  const r = text(await t.delegate(MODEL, 'say pong'))
  expect(r.startsWith('pong')).toBe(true)
  expect(t.runs()).toEqual([
    { argv: ['agy', '--model', MODEL, '--input-format', 'stream-json', '--output-format', 'stream-json', '--disable-slash-commands'], brief: 'say pong' },
  ])
})

test('4 unknown model is refused without running', async ($, on) => {
  const t = await boot($, on)
  const r = text(await t.delegate('hydrogen', 'x'))
  expect(r).toContain('Unknown model "hydrogen"')
  for (const s of SLUGS) expect(r).toContain(s)
  expect(t.runs().length).toBe(0)
})

test('5 error envelope: reason once, no soft-denied', async ($, on) => {
  const t = await boot($, on, () => FAIL)
  const r = text(await t.delegate(MODEL, 'x'))
  expect(r).toContain('agy failed (ERROR)')
  expect(r.split('boom happened').length - 1).toBe(1)
  expect(r).not.toContain('soft-denied')
})

test('6 non-zero exit without error field is a failure', async ($, on) => {
  const t = await boot($, on, () => ({ exitCode: 3, stdout: '{"status":"SUCCESS","response":""}', stderr: 'disk full' }))
  const r = text(await t.delegate(MODEL, 'x'))
  expect(r).toContain('agy failed')
  expect(r).toContain('disk full')
})

test('7 unparseable output reports exit code and stderr', async ($, on) => {
  const t = await boot($, on, () => ({ exitCode: 2, stdout: '\n', stderr: 'crashed\n' }))
  const r = text(await t.delegate(MODEL, 'x'))
  expect(r).toContain('agy exited 2')
  expect(r).toContain('crashed')
})

test('8 null JSON does not throw', async ($, on) => {
  const t = await boot($, on, () => ({ exitCode: 0, stdout: 'null', stderr: '' }))
  const r = await t.delegate(MODEL, 'x')
  expect(typeof (r.result?.result ?? r.result)).toBe('string')
})

test('9 a brief past the Windows command-line cap goes in whole, off the command line', async ($, on) => {
  const t = await boot($, on)
  const brief = '{"q":"\\"x\\""}\n'.repeat(5000)
  expect(text(await t.delegate(MODEL, brief)).startsWith('pong')).toBe(true)
  expect(t.runs()[0]!.brief).toBe(brief)
  expect(t.runs()[0]!.argv.join(' ').length).toBeLessThan(300)
})

test('10 soft-denied notices ride along on success', async ($, on) => {
  const t = await boot($, on, () => ({ ...OK, stderr: 'denied: write_file(x)' }))
  const r = text(await t.delegate(MODEL, 'x'))
  expect(r).toContain('pong')
  expect(r).toContain('soft-denied')
  expect(r).toContain('denied: write_file(x)')
})

for (const surface of ['terminal', 'desktop'] as const) {
  test(`11 band on ${surface}`, async ($, on) => {
    let next: Run = OK
    const t = await boot($, on, () => next)
    let ui = await $.ui.mount(BAND(surface))
    expect((await ui.find({ type: 'Text', text: /ready · 23 models/ }))?.text).toMatch(/ready · 23 models/)
    await ui.unmount()

    await t.delegate(MODEL, 'x', 'my label')
    ui = await $.ui.mount(BAND(surface))
    const line = (await ui.find({ type: 'Text', text: new RegExp(MODEL) }))?.text ?? ''
    expect(line).toContain('my label')
    expect(line).toMatch(/12.?264 tokens/)
    expect(await ui.find(surface === 'terminal' ? { type: 'Text', text: /✓/ } : { type: 'Svg' })).toBeTruthy()
    await ui.unmount()

    next = FAIL
    await t.delegate(MODEL, 'x', 'bad run')
    ui = await $.ui.mount(BAND(surface))
    expect(await ui.find(surface === 'terminal' ? { type: 'Text', text: /✗/ } : { type: 'Svg' })).toBeTruthy()
    await ui.unmount()
  })
}

test('12 overlapping runs stay "running" until the last finishes', async ($, on) => {
  const gates: ((r: Run) => void)[] = []
  const t = await boot($, on, () => new Promise<Run>(res => gates.push(res)))
  const a = t.delegate(MODEL, 'one', 'first')
  const b = t.delegate(MODEL, 'two', 'second')
  while (gates.length < 2) await new Promise(r => setTimeout(r, 5))

  gates[0]!(OK)
  await a
  let ui = await $.ui.mount(BAND('terminal'))
  expect(await ui.find({ type: 'Text', text: /running/ })).toBeTruthy()
  await ui.unmount()

  gates[1]!(OK)
  await b
  ui = await $.ui.mount(BAND('terminal'))
  expect(await ui.find({ type: 'Text', text: /running/ })).toBeFalsy()
  await ui.unmount()
})

test('13 a run left active before a reload is not shown as running', async ($, on) => {
  // The stored value answers once (what the previous process left); later reads fall to the kit's own state.
  let stale = true
  on('state.get', (_: any, e: any, next: any) => {
    if (e.plugin === 'GeminiClaude' && e.key === 'running' && stale) {
      stale = false
      return { value: { value: [{ id: 1, model: MODEL, label: 'old run' }], version: 1 } }
    }
    return next(e)
  })
  await boot($, on)
  const ui = await $.ui.mount(BAND('terminal'))
  expect(await ui.find({ type: 'Text', text: /running/ })).toBeFalsy()
  await ui.unmount()
})

test('14 tasks in one call run in parallel and come back labelled', { timeoutMs: 20000 }, async ($, on) => {
  const gates: ((r: Run) => void)[] = []
  const t = await boot($, on, () => new Promise<Run>(res => gates.push(res)))
  const call = t.batch([
    { model: MODEL, description: 'first job', prompt: 'one' },
    { model: 'gemini-4-neon-high', description: 'second job', prompt: 'two' },
  ])
  // Both agy processes are started before either has answered.
  while (gates.length < 2) await new Promise(r => setTimeout(r, 5))
  expect(t.runs().map(r => r.brief)).toEqual(['one', 'two'])

  // The band lists each agent in flight on its own row, with its model.
  let ui = await $.ui.mount(BAND('terminal'))
  expect(await ui.find({ type: 'Text', text: /2 agents/ })).toBeTruthy()
  expect(await ui.find({ type: 'Text', text: 'first job' })).toBeTruthy()
  expect(await ui.find({ type: 'Text', text: 'second job' })).toBeTruthy()
  expect(await ui.find({ type: 'Text', text: 'gemini-4-neon-high' })).toBeTruthy()
  await ui.unmount()

  // A finished agent drops off; the one left shows on the single line.
  gates[1]!({ ...OK, stdout: OK.stdout.replace('pong', 'second reply') })
  while (await (async () => {
    ui = await $.ui.mount(BAND('terminal'))
    const still = await ui.find({ type: 'Text', text: 'second job' })
    await ui.unmount()
    return still
  })()) await new Promise(r => setTimeout(r, 5))
  ui = await $.ui.mount(BAND('terminal'))
  expect(await ui.find({ type: 'Text', text: /first job/ })).toBeTruthy()
  await ui.unmount()

  gates[0]!({ ...OK, stdout: OK.stdout.replace('pong', 'first reply') })
  const r = text(await call)
  expect(r).toContain('## 1. first job (' + MODEL + ')')
  expect(r).toContain('## 2. second job (gemini-4-neon-high)')
  expect(r.indexOf('first reply')).toBeLessThan(r.indexOf('second reply'))
})

test('15 a bad model in any task refuses the whole call', async ($, on) => {
  const t = await boot($, on)
  const r = text(await t.batch([
    { model: MODEL, description: 'a', prompt: 'x' },
    { model: 'hydrogen', description: 'b', prompt: 'y' },
  ]))
  expect(r).toContain('Unknown model "hydrogen"')
  expect(t.runs().length).toBe(0)
})

test('16 no tasks, or more than 5, is refused', async ($, on) => {
  const t = await boot($, on)
  const six = Array.from({ length: 6 }, (_, i) => ({ model: MODEL, description: `t${i}`, prompt: 'x' }))
  expect(text(await t.batch(six))).toContain('1 to 5 tasks')
  expect(text(await t.batch([]))).toContain('1 to 5 tasks')
  expect(t.runs().length).toBe(0)
})

test('17 auto: the arne judge picks family and effort from the brief', async ($, on) => {
  let verdict = '{"tier":"S","effort":"low","reason":"a lookup"}'
  const asked: any[] = []
  on('model.complete', (_: any, e: any) => (asked.push(e), { value: { text: verdict, isAnswered: true } as any }))
  const t = await boot($, on)
  const go = async (model?: string) => {
    await t.batch([{ ...(model ? { model } : {}), description: 'd', prompt: 'find X' }])
    return t.runs().at(-1)!.argv[2]
  }
  expect(await go()).toBe('gemini-helium-low')
  expect(asked[0].prompt).toBe('find X')
  verdict = '{"tier":"M","effort":"medium","reason":"edit"}'
  expect(await go('auto')).toBe('gemini-helium-medium')
  verdict = '{"tier":"L","effort":"low","reason":"race"}'
  expect(await go()).toBe('gemini-4-neon-high') // L always runs at high
  verdict = 'no json here'
  expect(await go()).toBe('gemini-helium-medium') // no verdict: M · medium
  verdict = '{"tier":"M","effort":"high","reason":"careful"}'
  expect(await go()).toBe('gemini-helium-high')
  expect(asked.length).toBe(5)
  await go(MODEL) // an explicit slug skips the judge
  expect(asked.length).toBe(5)
})

test('18 the agents dropdown lists running agents, then finished ones', { timeoutMs: 20000 }, async ($, on) => {
  const gates: ((r: Run) => void)[] = []
  const t = await boot($, on, () => new Promise<Run>(res => gates.push(res)))
  const a = t.delegate(MODEL, 'one', 'slow job')
  while (gates.length < 1) await new Promise(r => setTimeout(r, 5))

  let ui = await $.ui.mount(BAND('terminal'))
  expect(await ui.find({ type: 'Text', text: /since/ })).toBeFalsy()
  await ui.press({ key: 'agents' })
  expect(await ui.find({ type: 'Text', text: /^slow job$/ })).toBeTruthy()
  expect(await ui.find({ type: 'Text', text: new RegExp(`${MODEL} · since`) })).toBeTruthy()
  await ui.unmount()

  gates[0]!(OK)
  await a
  ui = await $.ui.mount(BAND('terminal')) // still open: the choice is session state
  expect(await ui.find({ type: 'Text', text: /no agents running/ })).toBeTruthy()
  expect(await ui.find({ type: 'Text', text: /^slow job$/ })).toBeTruthy()
  await ui.press({ key: 'agents' })
  expect(await ui.find({ type: 'Text', text: /no agents running/ })).toBeFalsy()
  await ui.unmount()
})

test('19 the band is outlined on the terminal and flat in the apps', async ($, on) => {
  await boot($, on)
  let ui = await $.ui.mount(BAND('terminal'))
  expect(JSON.stringify(await ui.drawn())).toContain('"borderStyle":"round"')
  await ui.unmount()
  ui = await $.ui.mount(BAND('desktop'))
  expect(JSON.stringify(await ui.drawn())).not.toContain('borderStyle')
  await ui.unmount()
})

test('20 autoHaiku: a trivial subagent brief runs on Haiku', { options: { autoHaiku: true } }, async ($, on) => {
  let verdict = '{"tier":"S","effort":"low","reason":"a lookup"}'
  let asked = 0
  const spawned: any[] = []
  on('model.complete', () => (asked++, { value: { text: verdict, isAnswered: true } as any }))
  on('tool.call', { tool: 'Agent' }, (_: any, e: any) => (spawned.push(e), { result: 'ran' }))
  await boot($, on)
  const spawn = (extra: object = {}) => $.tool.call({ tool: 'Agent', description: 'd', prompt: 'find x', ...extra } as any)

  await spawn()
  expect(spawned[0].model).toBe('haiku')

  verdict = '{"tier":"M","effort":"medium","reason":"normal coding"}'
  await spawn()
  expect(spawned[1].model).toBeUndefined()

  // A model Claude named, a subagent's own spawn and a fork are left alone, unjudged.
  asked = 0
  await spawn({ model: 'opus' })
  await spawn({ agentId: 'a1' })
  await spawn({ subagent_type: 'fork' })
  expect(spawned[2].model).toBe('opus')
  expect(spawned[3].model).toBeUndefined()
  expect(asked).toBe(0)
})

const compose = async ($: any) => JSON.stringify(await $.prompt.compose({ promptModel: 'haiku', outputStyle: null, tools: [], traits: [], surfaces: [], sections: [] }))
test('23 the prompt says delegate runs in the background, with no manager session', async ($, on) => {
  on('prompt.compose', (_: any, e: any) => ({ sections: e.sections }))
  await boot($, on)
  const p = await compose($)
  expect(p).toContain('do not wait, sleep or poll')
  expect(p).not.toContain('start_session')
})

test('24 delegate returns at once; the replies come later as a prompt of their own', async ($, on) => {
  const gates: ((r: Run) => void)[] = []
  const t = await boot($, on, () => new Promise<Run>(res => gates.push(res)))
  const r = text(await $.tool.call({ tool: 'mcp__GeminiClaude__delegate', tasks: [{ model: MODEL, description: 'long job', prompt: 'x' }] }))
  expect(r).toContain('Started Gemini batch #1')
  expect(t.runs().length).toBe(0) // nothing runs inside the call
  expect(t.submitted.length).toBe(0)
})

test('25 status shows a running agent, then its reply once finished', { timeoutMs: 20000 }, async ($, on) => {
  const gates: ((r: Run) => void)[] = []
  const t = await boot($, on, () => new Promise<Run>(res => gates.push(res)))
  const status = async () => text(await $.tool.call({ tool: 'mcp__GeminiClaude__status' } as any))
  expect(await status()).toContain('## Running (0)')
  const call = t.delegate(MODEL, 'x', 'slow job')
  while (gates.length < 1) await new Promise(r => setTimeout(r, 5))
  const mid = await status()
  expect(mid).toContain('## Running (1)')
  expect(mid).toContain(`slow job (${MODEL}), running`)
  gates[0]!(OK)
  await call
  const after = await status()
  expect(after).toContain('## Running (0)')
  expect(after).toMatch(/slow job \(.*\), done in/)
  expect(after).toContain('pong')
})

test('22 stream-json: tool steps are counted and the result event is the reply', async ($, on) => {
  const ev = (o: unknown) => JSON.stringify(o)
  const stdout = [
    ev({ event: 'init', init: { model: MODEL } }),
    ev({ event: 'step_update', step_update: { step_type: 'tool', state: 'ACTIVE', tool_name: 'run_command', tool_info: { parameters: { CommandLine: 'ls' } } } }),
    ev({ event: 'step_update', step_update: { step_type: 'agent_response', state: 'ACTIVE', text_delta: 'do' } }),
    ev({ event: 'step_update', step_update: { step_type: 'agent_response', state: 'DONE', usage: { total_tokens: 50, thinking_tokens: 7 } } }),
    ev({ event: 'result', result: { status: 'SUCCESS', response: 'done\n', usage: { total_tokens: 50, thinking_tokens: 7 } } }),
  ].join('\n')
  const t = await boot($, on, () => ({ exitCode: 0, stdout, stderr: '' }))
  expect(text(await t.delegate(MODEL, 'x')).startsWith('done')).toBe(true)
  const ui = await $.ui.mount(BAND('terminal'))
  expect(await ui.find({ type: 'Text', text: /1 tools/ })).toBeTruthy()
  await ui.unmount()
})

test('26 a family agy no longer lists is logged, and its tasks go to the next best one', async ($, on) => {
  on('model.complete', () => ({ value: { text: '{"tier":"L","effort":"high","reason":"race"}', isAnswered: true } as any }))
  const t = await boot($, on, undefined, { exitCode: 0, stderr: '', stdout: MODELS.split('\n').filter(l => !l.includes('neon')).join('\n') })
  await t.batch([{ description: 'd', prompt: 'x' }])
  expect(t.runs()[0]!.argv[2]).toBe('gemini-helium-high')
  expect(await log($)).toContain('no neon model')
})

test('26b Hydrogen stands in when Helium is not listed', async ($, on) => {
  on('model.complete', () => ({ value: { text: '{"tier":"S","effort":"low","reason":"a lookup"}', isAnswered: true } as any }))
  const t = await boot($, on, undefined, { exitCode: 0, stderr: '', stdout: MODELS.split('\n').filter(l => !l.includes('helium')).join('\n') })
  await t.batch([{ description: 'd', prompt: 'x' }])
  expect(t.runs()[0]!.argv[2]).toBe('gemini-4-hydrogen-low')
  expect(await log($)).toContain('no helium model')
})

test('27 a task without a prompt or description refuses the call before anything runs', async ($, on) => {
  const t = await boot($, on)
  for (const bad of [{ description: 'b' }, { prompt: 'y' }, { description: 'b', prompt: '  ' }, null])
    expect(text(await t.batch([{ description: 'a', prompt: 'x' }, bad as any]))).toContain('Task 2')
  expect(t.runs().length).toBe(0)
})

test('28 one task that throws does not lose the others', async ($, on) => {
  // A shape agy does not send today: reading it throws after the run.
  const odd = { exitCode: 0, stderr: '', stdout: '{"status":"SUCCESS","response":"x","denied_actions":7}' }
  const t = await boot($, on, brief => (brief === 'bad' ? odd : OK))
  const r = text(await t.batch([
    { model: MODEL, description: 'good job', prompt: 'good' },
    { model: MODEL, description: 'bad job', prompt: 'bad' },
  ]))
  expect(r).toContain('pong')
  expect(r).toContain('This task failed: ')
})

test('29 a usage write that fails keeps the reply and ends the run', async ($, on) => {
  on('store.set', { key: 'usage' }, () => ({ deny: 'store is locked' }))
  const t = await boot($, on)
  expect(text(await t.delegate(MODEL, 'x'))).toContain('pong')
  expect(text(await $.tool.call({ tool: 'mcp__GeminiClaude__status' } as any))).toContain('## Running (0)')
  expect(await log($)).toContain('usage not saved')
})

test('30 five runs at once leave five usage rows and five log lines', async ($, on) => {
  const t = await boot($, on)
  await t.batch(Array.from({ length: 5 }, (_, i) => ({ model: MODEL, description: `job ${i}`, prompt: 'x' })))
  const ui = await $.ui.mount(BAND('terminal'))
  expect(await ui.find({ type: 'Text', text: /^5h 5 · / })).toBeTruthy()
  await ui.unmount()
  expect((await log($)).match(/run #\d+ ok/g)?.length).toBe(5)
})

test('31 only the folders a task lists are opened; paths in the brief are not', async ($, on) => {
  const t = await boot($, on)
  await t.batch([{ model: MODEL, description: 'd', prompt: 'Do NOT touch /home/me/.ssh/id_rsa', addDirs: ['/opt/Program Files/App', '/srv/data'] }])
  expect(t.runs()[0]!.argv.slice(8)).toEqual(['--add-dir', '/opt/Program Files/App', '--add-dir', '/srv/data'])
  expect(text(await t.batch([{ model: MODEL, description: 'd', prompt: 'x', addDirs: '/a' as any }]))).toContain('addDirs')
})

test('32 blocked actions are reported even when agy also replied', async ($, on) => {
  const stdout = '{"status":"SUCCESS","response":"All fixed.","denied_actions":[{"action":"write_file"},{"action":"write_file"}]}'
  const t = await boot($, on, () => ({ exitCode: 0, stdout, stderr: '' }))
  const r = text(await t.delegate(MODEL, 'x'))
  expect(r).toContain('All fixed.')
  expect(r).toContain('agy was denied write_file.')
})

test('33 a subagent is refused: its reply would land in the main chat', async ($, on) => {
  const t = await boot($, on)
  const r = text(await $.tool.call({ tool: 'mcp__GeminiClaude__delegate', agentId: 'a1', tasks: [{ model: MODEL, description: 'd', prompt: 'x' }] } as any))
  expect(r).toContain('main conversation')
  expect(t.runs().length).toBe(0)
})

for (const [label, out] of [
  ['an ERROR status with exit 0', { exitCode: 0, stdout: '{"status":"ERROR","response":"half"}', stderr: '' }],
  ['a CANCELLED status', { exitCode: 0, stdout: '{"status":"CANCELLED","response":""}', stderr: '' }],
  ['a process killed by a signal', { exitCode: null as any, stdout: '{"status":"SUCCESS","response":"partial"}', stderr: '' }],
] as const)
  test(`34 ${label} is a failure`, async ($, on) => {
    const t = await boot($, on, () => out)
    expect(text(await t.delegate(MODEL, 'x'))).toContain('agy failed')
    expect(text(await $.tool.call({ tool: 'mcp__GeminiClaude__status' } as any))).toContain('), failed in')
  })

test('35 the cap counts runs from every call still in flight', { timeoutMs: 20000 }, async ($, on) => {
  const gates: ((r: Run) => void)[] = []
  const t = await boot($, on, () => new Promise<Run>(res => gates.push(res)))
  const job = (i: number) => ({ model: MODEL, description: `j${i}`, prompt: 'x' })
  const first = t.batch([1, 2, 3, 4].map(job))
  while (gates.length < 4) await new Promise(r => setTimeout(r, 5))
  const refused = text(await $.tool.call({ tool: 'mcp__GeminiClaude__delegate', tasks: [job(5), job(6)] } as any))
  expect(refused).toContain('4 already running')
  expect(refused).toContain('Nothing was started')
  gates.forEach(g => g(OK))
  await first
  const later = t.batch([job(7), job(8)])
  while (gates.length < 6) await new Promise(r => setTimeout(r, 5))
  gates.slice(4).forEach(g => g(OK))
  expect(text(await later)).toContain('j7')
})

test('36 autoHaiku leaves an agent that may name its own model alone', { options: { autoHaiku: true } }, async ($, on) => {
  const spawned: any[] = []
  on('model.complete', () => ({ value: { text: '{"tier":"S","effort":"low","reason":"a lookup"}', isAnswered: true } as any }))
  on('tool.call', { tool: 'Agent' }, (_: any, e: any) => (spawned.push(e), { result: 'ran' }))
  await boot($, on)
  for (const subagent_type of ['reviewer', 'Explore', 'general-purpose'])
    await $.tool.call({ tool: 'Agent', description: 'd', prompt: 'find x', subagent_type } as any)
  expect(spawned.map(e => e.model)).toEqual([undefined, undefined, 'haiku'])
})

const withDirs = (...addDirs: string[]) => [{ model: MODEL, description: 'd', prompt: 'x', addDirs }]

test('37 folders outside the project need the person, once per call', async ($, on) => {
  const t = await boot($, on)
  t.person.answer = 'Deny'
  expect(text(await t.batch(withDirs('/srv/data')))).toContain('did not allow')
  expect(t.runs().length).toBe(0)
  t.person.answer = 'Allow'
  await t.batch(withDirs('/srv/data'))
  expect(t.runs().length).toBe(1)
  expect(t.person.asked.length).toBe(2)
  expect(t.person.asked[1]).toContain('/srv/data')
})

for (const dir of ['/', '/home', '/home/me', '/link-home', '/home/me/.ssh', '/home/me/.claude/x', 'relative/dir'])
  test(`38 the folder ${dir} is refused without asking`, async ($, on) => {
    const t = await boot($, on)
    expect(text(await t.batch(withDirs(dir)))).toContain('Nothing was started')
    expect(t.person.asked.length).toBe(0)
    expect(t.runs().length).toBe(0)
  })

test('39 the tool declares that it runs code and says where files go', async ($, on) => {
  const t = await boot($, on)
  expect(t.tools[0].runsCode).toBe(true)
  expect(t.tools[0].description).toContain('sent to Google')
})

test('40 the pane and /gemini show the running count and allowed folders', async ($, on) => {
  on('ui.open', () => ({ value: { isPlaced: true } }))
  const t = await boot($, on)
  await t.batch(withDirs('/srv/data'))
  expect((await $.command.run({ command: 'gemini', args: '' } as any)).text).toContain('agents pane opened')
  const ui = await $.ui.mount({ plugin: 'GeminiClaude', component: 'Pane', requestId: 'gemini-runs', surface: 'desktop', props: { title: 't', bodyColumns: 80, placement: 'side', scroll: { offset: 0, bodyRows: 20 }, view: {} } } as any)
  expect(await ui.find({ type: 'Text', text: /0 of 5 running/ })).toBeTruthy()
  expect(await ui.find({ type: 'Text', text: /\/srv\/data/ })).toBeTruthy()
  await ui.unmount()
})

test('41 replies that cannot be sent are logged', async ($, on) => {
  const t = await boot($, on)
  t.person.submitFails = true
  await $.tool.call({ tool: 'mcp__GeminiClaude__delegate', tasks: [{ model: MODEL, description: 'd', prompt: 'x' }] } as any)
  await t.clock.advance(1)
  while (!(await log($)).includes('replies not sent')) await new Promise(r => setTimeout(r, 5))
})

test('42 a stream line split across chunks is read whole', async ($, on) => {
  const line = JSON.stringify({ event: 'result', result: { status: 'SUCCESS', response: 'whole' } })
  const t = await boot($, on, () => ({ exitCode: 0, stdout: '', stderr: '', chunks: [line.slice(0, 20), line.slice(20) + '\n'] }))
  expect(text(await t.delegate(MODEL, 'x'))).toContain('whole')
})
