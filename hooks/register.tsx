import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register, RenderSurface } from 'claude-code'

import type { Limit, Snapshot } from '../types'

// The bar reads only Claude Code's own figures ($.session.usage and the
// session.measure pushes): no model call. Only a press of Master prompt
// calls the model.

const snapshot = atom(
  { plugin: 'prompt-bar', key: 'snapshot' } as const,
  { limits: [], cache: null },
  { shape: 'snapshot-2' },
)
const now = atom({ plugin: 'prompt-bar', key: 'now' } as const, 0)
const isRewriting = atom(
  { plugin: 'prompt-bar', key: 'isRewriting' } as const,
  false,
)
const note = atom({ plugin: 'prompt-bar', key: 'note' } as const, null)
// Waiting for the next prompt the person sends, to rewrite it instead.
const isArmed = atom({ plugin: 'prompt-bar', key: 'isArmed' } as const, false)
// A rewrite the box would not take, shown in the bar to send, copy or drop.
const preview = atom({ plugin: 'prompt-bar', key: 'preview' } as const, null)

const TICK_MS = 15_000

export const SYSTEM = [
  'You rewrite a draft prompt that a person is about to send to Claude Code, an agentic coding assistant working in their project.',
  'Turn the draft into a stronger, more ambitious prompt: keep every intent, constraint, name, path and detail the person wrote;',
  'state the goal and why it matters, the scope, what "done" looks like and how to verify it (tests, checks, a demo);',
  'raise the bar where it helps (edge cases, quality, a finished result rather than a sketch), without inventing facts about their project.',
  'Write in the same language and voice as the draft, addressed to the assistant. Be concise: no padding, no headings unless the task has several parts.',
  'Reply with the rewritten prompt only: no preamble, no quotes, no explanation.',
].join(' ')

type Usage = {
  rateLimits: readonly Limit[]
  promptCache?: { isWarm: boolean; expiresAt?: number; ttl?: '5m' | '1h' }
}

function toSnapshot(u: Usage): Snapshot {
  return {
    limits: u.rateLimits.map(l => ({
      kind: l.kind,
      percentUsed: l.percentUsed,
      resetsAt: l.resetsAt,
    })),
    cache: u.promptCache
      ? {
          isWarm: u.promptCache.isWarm,
          expiresAt: u.promptCache.expiresAt,
          ttlMinutes: u.promptCache.ttl === '5m' ? 5 : 60,
        }
      : null,
  }
}

async function refresh($: EngineInterface, u?: Usage) {
  const usage = u ?? (await $.session.usage())
  const at = await $.clock.now()
  await update($, snapshot, () => toSnapshot(usage))
  await update($, now, () => at)
}

/** Minutes the cache has left, 0 when cold. */
export function minutesLeft(s: Snapshot, at: number): number {
  const exp = s.cache?.expiresAt
  if (!s.cache?.isWarm || exp === undefined || exp <= at) {
    return 0
  }

  return Math.max(1, Math.ceil((exp - at) / 60_000))
}

function colorFor(pct: number) {
  return pct >= 90 ? 'red' : pct >= 70 ? 'yellow' : 'green'
}

const HEX = {
  red: '#f85149',
  yellow: '#e3b341',
  green: '#3fb950',
  warm: '#f0883e',
  cold: '#58a6ff',
  track: 'rgba(127,127,127,0.22)',
} as const

function glyph(pct: number) {
  const marks = ['○', '◔', '◑', '◕', '●']

  return marks[Math.min(4, Math.max(0, Math.round((pct / 100) * 4)))]
}

/** A ring of `frac` (0..1) in `color`, `size` px, with an optional icon or figure inside. */
export function ringSvg(frac: number, color: string, size = 30, inner = '') {
  const stroke = size >= 28 ? 4 : size >= 18 ? 3 : 2.5
  const r = (size - stroke) / 2
  const c = 2 * Math.PI * r
  const f = Math.min(1, Math.max(0, frac))
  const mid = size / 2
  const arc =
    f > 0
      ? `<circle cx="${mid}" cy="${mid}" r="${r}" fill="none" stroke="${color}" stroke-width="${stroke}" ` +
        `stroke-dasharray="${(f * c).toFixed(2)} ${c.toFixed(2)}" stroke-linecap="round" transform="rotate(-90 ${mid} ${mid})"/>`
      : ''
  const text = inner
    ? `<text x="50%" y="50%" text-anchor="middle" dominant-baseline="central" ` +
      `font-family="-apple-system,Segoe UI,sans-serif" font-size="${Math.round(size * 0.36)}" font-weight="600" fill="${color}">${inner}</text>`
    : ''

  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}">` +
    `<circle cx="${mid}" cy="${mid}" r="${r}" fill="none" stroke="${HEX.track}" stroke-width="${stroke}"/>` +
    arc +
    text +
    `</svg>`
  )
}

function resetText(resetsAt: string | undefined, at: number) {
  if (!resetsAt) {
    return ''
  }
  const ms = Date.parse(resetsAt) - at
  if (!Number.isFinite(ms) || ms <= 0) {
    return ''
  }
  const h = Math.floor(ms / 3_600_000)
  const m = Math.round((ms % 3_600_000) / 60_000)

  return h >= 24
    ? `resets in ${Math.round(h / 24)}d`
    : h > 0
      ? `resets in ${h}h${String(m).padStart(2, '0')}m`
      : `resets in ${m}m`
}

// The draft as last seen typed: a fallback for a surface whose box
// `$.prompt.read()` cannot read.
let lastDraft = ''

function describeFailure(r: { reason: string; status?: number | null; error?: unknown }) {
  if (r.reason === 'api-error') {
    const detail =
      typeof r.error === 'string'
        ? r.error
        : r.error && typeof r.error === 'object' && 'message' in r.error
          ? String((r.error as { message: unknown }).message)
          : ''

    return `API error${r.status ? ` ${r.status}` : ''}${detail ? `: ${detail.slice(0, 120)}` : ''}`
  }

  return r.reason === 'empty-reply' ? 'the model sent back nothing' : r.reason
}

/**
 * Rewrites `given`, or else the draft in the prompt box, and puts the result
 * in the box. Resolves the line it showed the person.
 */
export async function masterPrompt($: EngineInterface, model: string, given?: string): Promise<string> {
  const say = async (line: string) => {
    await update($, note, () => line)

    return line
  }
  if (await read($, isRewriting)) {
    return 'already rewriting'
  }
  await update($, isRewriting, () => true)
  try {
    let draft = (given ?? '').trim()
    if (!draft) {
      const box = await $.prompt.read()
      draft = box.text.trim() || lastDraft.trim()
    }
    if (!draft) {
      $.ui.toast('Master prompt: type a draft first')

      return await say('type a draft in the box first, then press Master prompt')
    }
    await say('rewriting…')
    const r = await $.model.complete({
      model,
      system: SYSTEM,
      prompt: `<draft>\n${draft}\n</draft>`,
      maxTokens: 4000,
      timeoutMs: 120_000,
    })
    if (!r.isAnswered) {
      return await say(`rewrite failed (${describeFailure(r)})`)
    }
    const better = r.text.trim()
    if (!better) {
      return await say('rewrite failed (the model sent back nothing)')
    }
    await update($, preview, () => null)
    const filled = await $.prompt.fill({ text: better, mode: 'replace' })
    if (filled.isFilled && filled.text.trim() === better) {
      lastDraft = better

      return await say('rewritten: read it in the box, then send')
    }
    // The box did not (or may not) take it: show it in the bar instead.
    await update($, preview, () => better)

    return await say('rewritten: send it from here, copy it, or drop it')
  } catch (err) {
    return await say(`rewrite failed (${err instanceof Error ? err.message : String(err)})`)
  } finally {
    await update($, isRewriting, () => false)
  }
}

/**
 * The button: rewrites the box's draft where the box can be read; where it
 * cannot (an app that keeps its own box), arms the bar so the next prompt
 * the person sends is rewritten instead of sent.
 */
export async function pressMaster($: EngineInterface, model: string) {
  if (await read($, isArmed)) {
    await update($, isArmed, () => false)
    await update($, note, () => 'cancelled')

    return
  }
  const box = await $.prompt.read()
  const draft = box.text.trim() || lastDraft.trim()
  if (draft) {
    await masterPrompt($, model, draft)

    return
  }
  await update($, preview, () => null)
  await update($, isArmed, () => true)
  await update($, note, () => 'type your draft and press Enter: it will be rewritten, not sent')
}

async function sendPreview($: EngineInterface) {
  const text = await read($, preview)
  if (!text) {
    return
  }
  await update($, preview, () => null)
  await update($, note, () => null)
  await $.prompt.submit({ text })
}

async function copyPreview($: EngineInterface, surface: RenderSurface) {
  const text = await read($, preview)
  if (!text) {
    return
  }
  const r = await $.ui.copy({ text, surface })
  await update($, note, () => (r.isCopied ? 'copied: paste it in the box, edit, send' : 'could not copy'))
}

async function dropPreview($: EngineInterface) {
  await update($, preview, () => null)
  await update($, note, () => null)
}

const LABEL: Record<string, string> = { five_hour: '5h', seven_day: '7d' }
const LONG: Record<string, string> = { five_hour: '5-hour', seven_day: '7-day' }

export const register: Register = (on, options) => {
  const model =
    typeof options?.model === 'string' && options.model.trim()
      ? options.model.trim()
      : 'opus'
  let ticker: (() => void) | undefined

  on('session.start', async ($, e, next) => {
    const ran = await next(e)
    await $.command.register({
      name: 'master-prompt',
      description: 'Rewrite your draft (or the text after the command) into a stronger prompt and put it back in the box',
    })
    await refresh($)
    if (!ticker) {
      const t = $.clock.every(TICK_MS, () => {
        void $.clock.now().then(at => update($, now, () => at))
      })
      ticker = () => t.cancel()
    }

    return ran
  })

  on('session.end', ($, e, next) => {
    ticker?.()
    ticker = undefined

    return next(e)
  })

  on('command.run', { command: 'master-prompt' }, async ($, e) => {
    const line = await masterPrompt($, model, e.args)

    return { text: `Master prompt: ${line}`, isTextDisplayOnly: true as const }
  })

  // Keep the latest draft, for a surface whose box $.prompt.read() cannot read.
  on('prompt.change', ($, e, next) => {
    lastDraft = e.text

    return next(e)
  })

  on('prompt.edit', async ($, e, next) => {
    const r = await next(e)
    lastDraft = r.text

    return r
  })

  on('prompt.submit', async ($, e, next) => {
    lastDraft = ''
    const isPerson = e.origin.kind === 'composer' || e.origin.kind === 'bridge'
    if (isPerson && e.text.trim() && (await read($, isArmed))) {
      await update($, isArmed, () => false)
      const draft = e.text
      // Outside this dispatch, so the rewrite is not cut when it settles.
      $.clock.after(0, () => {
        void masterPrompt($, model, draft)
      })

      return { drop: 'Master prompt: rewriting this draft instead of sending it…' }
    }

    return next(e)
  })

  on('session.measure', async ($, e, next) => {
    await refresh($, e)

    return next(e)
  })

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    if (e.props.hasSurvey) {
      return next(e)
    }
    const els = $.ui.resolve(e)
    const { Box, Text, Button } = els
    const s = await read($, snapshot)
    const at = (await read($, now)) || (await $.clock.now())
    const busy = await read($, isRewriting)
    const msg = await read($, note)
    const Svg = e.surface !== 'terminal' && 'Svg' in els ? els.Svg : undefined
    const mins = minutesLeft(s, at)
    const ttl = s.cache?.ttlMinutes ?? 60
    const limits = ['five_hour', 'seven_day'].map(kind => ({
      kind,
      limit: s.limits.find(l => l.kind === kind),
    }))
    const armed = await read($, isArmed)
    const pending = await read($, preview)
    const buttonLabel = busy ? '✦ Rewriting…' : armed ? '✦ Cancel' : '✦ Master prompt'
    const previewBox = pending ? (
      <Box flexDirection="column" marginTop={1}>
        <Text wrap="wrap" maxLines={8}>
          {pending}
        </Text>
        <Box flexDirection="row" gap={1}>
          <Button key="mp-send" label="Send" hotkey="s" variant="primary" onPress={() => sendPreview($)} />
          <Button key="mp-copy" label="Copy" hotkey="c" onPress={p => copyPreview($, p.surface)} />
          <Button key="mp-drop" label="Drop" hotkey="d" onPress={() => dropPreview($)} />
        </Box>
      </Box>
    ) : null

    // The terminal: one compact line, rings as glyphs, parts set apart by a dim bar.
    if (!Svg) {
      const sep = <Text dimColor> · </Text>

      return (
        <Box flexDirection="column">
        <Box flexDirection="row" alignItems="center" flexWrap="wrap">
          {limits.map(({ kind, limit }) =>
            limit ? (
              <Box key={kind} flexDirection="row">
                <Text>
                  <Text color={colorFor(limit.percentUsed)}>{glyph(limit.percentUsed)}</Text>{' '}
                  <Text dimColor>{LABEL[kind]}</Text>{' '}
                  <Text bold color={colorFor(limit.percentUsed)}>
                    {Math.round(limit.percentUsed)}%
                  </Text>
                </Text>
                {resetText(limit.resetsAt, at) ? (
                  <Text dimColor> ↻{resetText(limit.resetsAt, at).replace('resets in ', '')}</Text>
                ) : null}
                {sep}
              </Box>
            ) : (
              <Box key={kind} flexDirection="row">
                <Text dimColor>○ {LABEL[kind]} --</Text>
                {sep}
              </Box>
            ),
          )}
          {s.cache === null ? (
            <Text dimColor>◌ cache --</Text>
          ) : mins > 0 ? (
            <Text>
              <Text color="#f0883e">●</Text> cache <Text bold color="#f0883e">warm</Text>{' '}
              <Text dimColor>{mins}m left</Text>
            </Text>
          ) : (
            <Text>
              <Text color="#58a6ff">❄</Text> cache <Text bold color="#58a6ff">cold</Text>
            </Text>
          )}
          {sep}
          <Button
            key="master-prompt"
            label={buttonLabel}
            hotkey="m"
            variant="primary"
            onPress={() => pressMaster($, model)}
          />
          {msg ? <Text dimColor italic> {msg}</Text> : null}
        </Box>
        {previewBox}
        </Box>
      )
    }

    // Desktop and the apps: one slim line, a small ring then the figure.
    const short = (t: string) => t.replace('resets in ', '↻ ')
    const chip = (key: string, ring: string, alt: string, label: string, big: string, bigColor: string, sub: string) => (
      <Box key={key} flexDirection="row" alignItems="center" gap={1} marginRight={1}>
        <Svg source={ring} alt={alt} width={16} height={16} />
        <Text size="footnote" dimColor>
          {label}
        </Text>
        <Text size="footnote" weight="semibold" tabular color={bigColor}>
          {big}
        </Text>
        {sub ? (
          <Text size="caption" dimColor tabular>
            {sub}
          </Text>
        ) : null}
      </Box>
    )

    const chips = limits.map(({ kind, limit }) => {
      if (!limit) {
        return chip(kind, ringSvg(0, HEX.track, 16), `${LONG[kind]} limit: no reading yet`, LABEL[kind] ?? kind, '--', 'gray', '')
      }
      const pct = limit.percentUsed
      const hex = HEX[colorFor(pct)]

      return chip(
        kind,
        ringSvg(pct / 100, hex, 16),
        `${LONG[kind]} limit ${Math.round(pct)}% used`,
        LABEL[kind] ?? kind,
        `${Math.round(pct)}%`,
        hex,
        short(resetText(limit.resetsAt, at)),
      )
    })

    const cacheChip =
      s.cache === null
        ? chip('cache', ringSvg(0, HEX.track, 16), 'Prompt cache: no reading yet', 'cache', '--', 'gray', '')
        : mins > 0
          ? chip('cache', ringSvg(mins / ttl, HEX.warm, 16), `Prompt cache warm, ${mins} minutes left`, 'cache', 'warm', HEX.warm, `${mins}m left`)
          : chip('cache', ringSvg(0, HEX.cold, 16), 'Prompt cache cold', 'cache', 'cold', HEX.cold, '')

    return (
      <Box flexDirection="column">
      <Box flexDirection="row" alignItems="center" flexWrap="wrap">
        {chips}
        {cacheChip}
        <Button
          key="master-prompt"
          label={buttonLabel}
          hotkey="m"
          variant="secondary"
          onPress={() => pressMaster($, model)}
        />
        {msg ? (
          <Text size="caption" dimColor italic>
            {' '}
            {msg}
          </Text>
        ) : null}
      </Box>
      {previewBox}
      </Box>
    )
  })
}
