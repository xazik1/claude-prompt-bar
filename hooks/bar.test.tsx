import { expect, mock, test } from 'claude-code/testing'
import type { ModelUsage, SessionUsage } from 'claude-code'

const U: ModelUsage = {
  input_tokens: 1,
  output_tokens: 1,
  cache_creation_input_tokens: 0,
  cache_read_input_tokens: 0,
}

const T0 = Date.parse('2026-12-07T12:00:00Z')

const BAND = {
  plugin: 'prompt-bar',
  component: 'AbovePrompt',
  props: {
    hasSurvey: false,
    isCollapsed: false,
    isWorking: false,
    maxRows: 10,
    bodyColumns: 100,
    scroll: { offset: 0, bodyRows: 10 },
    view: {},
  },
} as const

function usage(cacheExpiresAt?: number): SessionUsage {
  return {
    startedAt: T0,
    context: { window: 200000, tokens: 90000, percent: 45 },
    cost: { usd: 0.34 },
    rateLimits: [
      { kind: 'five_hour', percentUsed: 42, resetsAt: '2026-12-07T14:30:00Z' },
      { kind: 'seven_day', percentUsed: 91.5, resetsAt: '2026-12-10T12:00:00Z' },
    ],
    promptCache:
      cacheExpiresAt === undefined
        ? undefined
        : { isWarm: cacheExpiresAt > T0, expiresAt: cacheExpiresAt, ttl: '1h' as const },
  }
}

const SURFACES = ['terminal', 'desktop'] as const

test('the bar shows both limits and a warm cache with minutes left, on terminal and desktop', async ($, on) => {
  const clock = mock.clock(on, { now: T0 })
  let modelCalls = 0
  on('session.usage', () => ({ value: usage(T0 + 45 * 60_000) }))
  on('model.complete', () => {
    modelCalls += 1

    return { value: { isAnswered: true as const, text: 'x', usage: U } }
  })
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('command.register', () => ({ value: { command: 'master-prompt' } }))
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })

  for (const surface of SURFACES) {
    const ui = await $.ui.mount({ ...BAND, surface })
    for (const t of [/5h/, /42%/, /7d/, /92%/]) {
      expect(await ui.find({ type: 'Text', text: t })).toBeDefined()
    }
    expect(await ui.find({ type: 'Text', text: /2h30m/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /warm/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /45m left/ })).toBeDefined()
    expect(await ui.find({ type: 'Button', key: 'master-prompt' })).toBeDefined()
    if (surface === 'desktop') {
      expect(await ui.find({ type: 'Svg' })).toBeDefined()
    } else {
      expect((await ui.find({ type: 'Text', text: /◑/ }))).toBeDefined()
    }
    await ui.unmount()
  }

  // The minutes count down on their own, and the cache turns cold at expiry.
  await clock.advance(30 * 60_000)
  let ui = await $.ui.mount({ ...BAND, surface: 'terminal' })
  expect((await ui.find({ type: 'Text', text: /warm/ }))?.text).toMatch(/15m left/)
  await ui.unmount()

  await clock.advance(16 * 60_000)
  ui = await $.ui.mount({ ...BAND, surface: 'terminal' })
  expect((await ui.find({ type: 'Text', text: /cache/ }))?.text).toMatch(/cold/)
  await ui.unmount()

  // Drawing the bar never called the model.
  expect(modelCalls).toBe(0)
})

test('session.measure pushes new figures into the bar', async ($, on) => {
  mock.clock(on, { now: T0 })
  on('session.usage', () => ({ value: usage() }))
  on('session.measure', (_, e) => ({ changed: e.changed }))
  await $.session.measure({
    ...usage(T0 + 59 * 60_000),
    rateLimits: [{ kind: 'five_hour', percentUsed: 7 }],
    changed: ['rateLimits', 'promptCache'] as const,
  })

  const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })
  expect((await ui.find({ type: 'Text', text: /7%/ }))?.text).toMatch(/5h/)
  expect((await ui.find({ type: 'Text', text: /7d/ }))?.text).toMatch(/--/)
  expect((await ui.find({ type: 'Text', text: /warm/ }))?.text).toMatch(/59m left/)
  await ui.unmount()
})

test('Master prompt rewrites the draft and puts it back in the box', async ($, on) => {
  mock.clock(on, { now: T0 })
  const asked: { model: string; prompt: unknown; system: unknown }[] = []
  const filled: { text: string; mode?: string }[] = []
  on('session.usage', () => ({ value: usage() }))
  on('prompt.read', () => ({ value: { text: 'fix the login bug', cursor: 17 } }))
  on('model.complete', (_, e) => {
    asked.push({ model: e.model, prompt: e.prompt, system: e.system })

    return {
      value: {
        isAnswered: true as const,
        text: '  Find and fix the login bug, add a regression test, and run the suite.  ',
        usage: U,
      },
    }
  })
  on('prompt.fill', (_, e) => {
    filled.push({ text: e.text, mode: e.mode })

    return { isFilled: true, text: e.text, cursor: e.text.length }
  })

  for (const surface of SURFACES) {
    const ui = await $.ui.mount({ ...BAND, surface })
    await ui.press({ key: 'master-prompt' })
    expect((await ui.find({ type: 'Text', text: /rewritten/ }))).toBeDefined()
    await ui.unmount()
  }

  expect(asked.length).toBe(2)
  expect(asked[0]?.model).toBe('opus')
  expect(String(asked[0]?.prompt)).toMatch(/fix the login bug/)
  expect(filled[0]).toEqual({
    text: 'Find and fix the login bug, add a regression test, and run the suite.',
    mode: 'replace',
  })
})

test('where the box cannot be read, the button arms and the next prompt is rewritten instead of sent', async ($, on) => {
  const clock = mock.clock(on, { now: T0 })
  let calls = 0
  let sentToModel = ''
  const filled: string[] = []
  on('session.usage', () => ({ value: usage() }))
  on('prompt.read', () => ({ value: { text: '', cursor: 0 } }))
  on('model.complete', (_, e) => {
    calls += 1
    sentToModel = String(e.prompt)

    return { value: { isAnswered: true as const, text: 'A much better prompt', usage: U } }
  })
  on('prompt.fill', (_, e) => {
    filled.push(e.text)

    return { isFilled: true, text: e.text, cursor: e.text.length }
  })
  on('prompt.submit', (_, e) => ({ text: e.text }))

  for (const surface of SURFACES) {
    calls = 0
    const ui = await $.ui.mount({ ...BAND, surface })
    await ui.press({ key: 'master-prompt' })
    expect(calls).toBe(0)
    expect(await ui.find({ type: 'Text', text: /press Enter/ })).toBeDefined()

    const r = await $.prompt.submit({ text: 'make the app faster', origin: { kind: 'composer' } } as never)
    expect(r.drop).toMatch(/Master prompt/)
    await clock.settle()
    expect(calls).toBe(1)
    expect(sentToModel).toMatch(/make the app faster/)
    expect(filled.at(-1)).toBe('A much better prompt')
    expect(await ui.find({ type: 'Text', text: /rewritten/ })).toBeDefined()

    // Disarmed: the next prompt goes through untouched.
    const next = await $.prompt.submit({ text: 'go', origin: { kind: 'composer' } } as never)
    expect(next.text).toBe('go')
    await ui.unmount()
  }
})

test('a box that will not take the rewrite shows it in the bar to send', async ($, on) => {
  mock.clock(on, { now: T0 })
  const submitted: string[] = []
  on('session.usage', () => ({ value: usage() }))
  on('prompt.read', () => ({ value: { text: 'draft', cursor: 5 } }))
  on('model.complete', () => ({ value: { isAnswered: true as const, text: 'Rewritten prompt', usage: U } }))
  on('prompt.fill', () => ({ isFilled: false, refusal: 'no_composer' as const, text: '', cursor: 0 }))
  on('prompt.submit', (_, e) => {
    submitted.push(e.text)

    return { text: e.text }
  })

  const ui = await $.ui.mount({ ...BAND, surface: 'desktop' })
  await ui.press({ key: 'master-prompt' })
  expect(await ui.find({ type: 'Text', text: /Rewritten prompt/ })).toBeDefined()
  await ui.press({ key: 'mp-send' })
  expect(submitted).toEqual(['Rewritten prompt'])
  expect(await ui.find({ type: 'Text', text: /Rewritten prompt/ })).toBeUndefined()
  await ui.unmount()
})

test('the model option picks the rewrite model', { options: { model: 'sonnet' } }, async ($, on) => {
  mock.clock(on, { now: T0 })
  let model = ''
  on('session.usage', () => ({ value: usage() }))
  on('prompt.read', () => ({ value: { text: 'hi', cursor: 2 } }))
  on('model.complete', (_, e) => {
    model = e.model

    return { value: { isAnswered: false as const, reason: 'empty-reply' as const, usage: U } }
  })

  const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })
  await ui.press({ key: 'master-prompt' })
  expect((await ui.find({ type: 'Text', text: /rewrite failed/ }))).toBeDefined()
  await ui.unmount()
  expect(model).toBe('sonnet')
})

test('an API error is shown in the bar, not swallowed', async ($, on) => {
  mock.clock(on, { now: T0 })
  on('session.usage', () => ({ value: usage() }))
  on('prompt.read', () => ({ value: { text: 'hi', cursor: 2 } }))
  on('model.complete', () => ({
    value: { isAnswered: false as const, reason: 'api-error' as const, status: 404, error: 'model_not_found' as const, usage: U },
  }))

  for (const surface of SURFACES) {
    const ui = await $.ui.mount({ ...BAND, surface })
    await ui.press({ key: 'master-prompt' })
    expect((await ui.find({ type: 'Text', text: /rewrite failed/ }))?.text).toMatch(/404: model_not_found/)
    await ui.unmount()
  }
})

test('when the box cannot be read, the last typed draft is used', async ($, on) => {
  mock.clock(on, { now: T0 })
  let sent = ''
  on('session.usage', () => ({ value: usage() }))
  on('prompt.read', () => ({ value: { text: '', cursor: 0 } }))
  on('prompt.change', (_, e) => ({ text: e.text }))
  on('model.complete', (_, e) => {
    sent = String(e.prompt)

    return { value: { isAnswered: true as const, text: 'Better', usage: U } }
  })
  on('prompt.fill', (_, e) => ({ isFilled: true, text: e.text, cursor: e.text.length }))

  // The engine raises prompt.change as the person types.
  const raise = $.prompt as unknown as { change: (e: unknown) => Promise<unknown> }
  await raise.change({ text: 'add dark mode', origin: { kind: 'engine' } })
  const ui = await $.ui.mount({ ...BAND, surface: 'desktop' })
  await ui.press({ key: 'master-prompt' })
  expect(sent).toMatch(/add dark mode/)
  expect(await ui.find({ type: 'Text', text: /rewritten/ })).toBeDefined()
  await ui.unmount()
})

test('/master-prompt rewrites the text after it and fills the box', async ($, on) => {
  mock.clock(on, { now: T0 })
  const filled: string[] = []
  on('session.usage', () => ({ value: usage() }))
  on('prompt.read', () => ({ value: { text: '', cursor: 0 } }))
  on('model.complete', (_, e) => ({
    value: { isAnswered: true as const, text: `BETTER: ${String(e.prompt).includes('ship it') ? 'ok' : 'no'}`, usage: U },
  }))
  on('prompt.fill', (_, e) => {
    filled.push(e.text)

    return { isFilled: true, text: e.text, cursor: e.text.length }
  })
  on('command.run', () => ({ text: 'engine' }))

  const r = await $.command.run({ command: 'master-prompt', args: 'ship it' } as never)
  expect(r.text).toMatch(/rewritten/)
  expect(filled).toEqual(['BETTER: ok'])
})

test('the bar shows the context fill and the session cost, on terminal and desktop', async ($, on) => {
  mock.clock(on, { now: T0 })
  on('session.usage', () => ({ value: usage() }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('command.register', () => ({ value: { command: 'master-prompt' } }))
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })

  for (const surface of SURFACES) {
    const ui = await $.ui.mount({ ...BAND, surface })
    expect(await ui.find({ type: 'Text', text: /ctx/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /45%/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /90k\/200k/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /\$0\.34/ })).toBeDefined()
    // Under 70%: no Compact button.
    expect(await ui.find({ type: 'Button', key: 'compact' })).toBeUndefined()
    await ui.unmount()
  }
})

test('a full context offers Compact, alerts once, and Compact compacts', async ($, on) => {
  mock.clock(on, { now: T0 })
  const toasts: string[] = []
  let compacted = 0
  const full = { ...usage(), context: { window: 200000, tokens: 176000, percent: 88 } }
  on('session.usage', () => ({ value: full }))
  on('ui.toast', (_, e) => {
    toasts.push(String((e as { text?: unknown }).text ?? e))

    return { value: undefined }
  })
  on('session.compact', () => {
    compacted += 1

    return { messages: [{ role: 'user', text: 'summary', toolUses: [] }] } as never
  })
  on('session.measure', (_, e) => ({ changed: e.changed }))

  await $.session.measure({ ...full, changed: ['context'] } as never)
  await $.session.measure({ ...full, changed: ['context'] } as never)
  expect(toasts.filter(t => /Context 88%/.test(t)).length).toBe(1)
  expect(toasts.filter(t => /7-day limit at 92%/.test(t)).length).toBe(1)

  for (const surface of SURFACES) {
    const ui = await $.ui.mount({ ...BAND, surface })
    await ui.press({ key: 'compact' })
    expect(await ui.find({ type: 'Text', text: /compacted/ })).toBeDefined()
    await ui.unmount()
  }
  expect(compacted).toBe(2)
})

test('a cold cache shows what the next request re-caches', async ($, on) => {
  mock.clock(on, { now: T0 })
  const cold = { ...usage(), promptCache: { isWarm: false, ttl: '1h' as const, recacheTokens: 85000 } }
  on('session.usage', () => ({ value: cold }))
  on('session.measure', (_, e) => ({ changed: e.changed }))
  await $.session.measure({ ...cold, changed: ['promptCache'] } as never)

  for (const surface of SURFACES) {
    const ui = await $.ui.mount({ ...BAND, surface })
    expect(await ui.find({ type: 'Text', text: /re-cache 85k/ })).toBeDefined()
    await ui.unmount()
  }
})
