import { expect, mock, test } from 'claude-code/testing'

import { DEFAULT_WEIGHTS, askedQuestion, decide, parseWeights, skillTips, usageLine } from '../hooks/gate'
import { PROFILE_JSON } from './profile'

// The hold gate: which prompts are held at Enter, and which go straight through.
const BAND = { plugin: 'pompy', component: 'AbovePrompt', surface: 'desktop', props: {} } as const
const task = (text: string, score: number, turn = 3, lastClaude = '') => decide({ role: 'task', score, text, turn, lastClaude })

// ── The decision itself (pure) ───────────────────────────────────────────────────────────────

test('a vague new task is held, and says why', () => {
  const d = task("let's make a web page", 1, 0)
  expect(d.hold).toBe(true)
  expect(d.why).toContain('Starting a new task')
})

test('a small one-step ask goes through, even at the start of a chat', () => {
  expect(task('open the README', 1, 0).hold).toBe(false)
  expect(task('show me the nav component', 1, 3).hold).toBe(false)
})

test('answering a question Claude just asked goes through', () => {
  const d = task('use the blue one and keep the logo', 2, 4, 'I can do it two ways. Should I use the blue or the green header?')
  expect(d.features.answering).toBe(1)
  expect(d.hold).toBe(false)
})

test('changing direction mid-task is held', () => {
  const d = task('actually, instead make it a dashboard with charts', 1, 5)
  expect(d.features.shift).toBe(1)
  expect(d.hold).toBe(true)
  expect(d.why).toContain('Changing direction')
})

test('a detailed prompt goes through', () => {
  const clear =
    'In src/components/nav.tsx, fix the nav bar on mobile so it stays on one line, because it wraps ' +
    'under 400px. Keep the desktop layout as it is. Done when it fits on an iPhone SE.'
  expect(task(clear, 6, 2).hold).toBe(false)
})

test('replies, routines and anything that is not a task are never held', () => {
  for (const role of ['reply', 'routine', 'correction', 'other']) {
    expect(decide({ role, score: null, text: 'commit', turn: 0, lastClaude: '' }).hold).toBe(false)
  }
})

test('a multi-step ask counts its steps', () => {
  const d = task('build the login page and then add tests, then deploy it', 1, 2)
  expect(d.features.steps).toBeGreaterThan(0)
  expect(d.why).toContain('A multi-step ask')
})

test('Claude asking something is spotted from its last lines', () => {
  expect(askedQuestion('Done. Want me to push it?')).toBe(true)
  expect(askedQuestion('Here is the plan.\n\nShould I start with step 1?\n')).toBe(true)
  expect(askedQuestion('Done. The tests pass.')).toBe(false)
  expect(askedQuestion('')).toBe(false)
})

test('trained weights replace the defaults; broken ones fall back', () => {
  const w = parseWeights('{"bias": -1, "threshold": 0.7, "w": {"newTask": 3}}')
  expect(w.bias).toBe(-1)
  expect(w.threshold).toBe(0.7)
  expect(w.w.newTask).toBe(3)
  expect(w.w.small).toBe(DEFAULT_WEIGHTS.w.small)
  expect(parseWeights('not json')).toEqual(DEFAULT_WEIGHTS)
  expect(parseWeights('{"threshold": 5}').threshold).toBe(DEFAULT_WEIGHTS.threshold)
})

test('skills are suggested only when installed and when they fit', () => {
  const f = task("let's build a web page", 1, 0).features
  const none = { contextPercent: null, fiveHourPercent: null, resetsAt: null }
  expect(skillTips(f, none, new Set()).length).toBe(0)
  expect(skillTips(f, none, new Set(['grill-me']))[0]?.insert).toBe('/grill-me ')
  const busy = { contextPercent: 75, fiveHourPercent: 85, resetsAt: null }
  const names = skillTips(f, busy, new Set(['caveman'])).map(s => s.label)
  expect(names.some(n => n.startsWith('/caveman'))).toBe(true)
  // A new chat with a full context window: /compact is built in, so it is always offered.
  const mid = task('fix the header', 1, 4).features
  expect(skillTips(mid, busy, new Set()).some(s => s.label.startsWith('/compact'))).toBe(true)
})

test('the token line speaks only when usage is high', () => {
  expect(usageLine({ contextPercent: 20, fiveHourPercent: 30, resetsAt: null })).toBe(null)
  expect(usageLine({ contextPercent: 20, fiveHourPercent: 84, resetsAt: null })).toBe('5-hour usage at 84%')
  expect(usageLine({ contextPercent: 72, fiveHourPercent: null, resetsAt: null })).toBe('context 72% full')
})

// ── In the mod: what you see when a prompt is held ───────────────────────────────────────────

const writes: { key: string; value: any }[] = []

async function world($: any, on: any, chat: { role: string; text: string }[] = [], five = 0) {
  // A store that also keeps every write, so a test can read the score log.
  const kept = new Map<string, unknown>()
  writes.length = 0
  on('store.get', (_: any, e: any) => ({ value: kept.get(e.key) }))
  on('store.set', (_: any, e: any) => (kept.set(e.key, e.value), writes.push({ key: e.key, value: e.value }), { value: undefined }))
  on('store.delete', (_: any, e: any) => (kept.delete(e.key), { value: undefined }))
  on('store.keys', () => ({ value: [...kept.keys()] }))
  mock.clock(on, { now: 1_000_000 })
  on('session.cwd', () => ({ value: '/projects/demo' }))
  on('fs.read', (_: any, e: any) => {
    if (String(e.path).endsWith('gate.json')) throw new Error('ENOENT')
    return { value: PROFILE_JSON }
  })
  on('prompt.fill', (_: any, e: any) => ({ isFilled: true, text: e.text, cursor: 0 }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('command.list', () => ({ value: [{ name: 'grill-me' }, { name: 'caveman' }] }))
  on('session.messages', () => ({ value: chat.map(m => ({ ...m, toolUses: [] })) }))
  on('session.usage', () => ({
    value: {
      startedAt: 0,
      context: { window: 200000, percent: 30 },
      rateLimits: five ? [{ kind: 'five_hour', percentUsed: five }] : [],
    },
  }))
  const sent: string[] = []
  on('prompt.submit', (_: any, e: any) => (sent.push(e.text), { text: e.text }))
  await $.session.start({ source: 'startup', cwd: '/projects/demo' } as any).catch(() => {})
  return sent
}

test('a new chat opening with "let\'s make a web page" is held with what to add, a skill and the token tip', async ($, on) => {
  const sent = await world($, on, [], 85)
  const r = await $.prompt.submit({ text: "let's make a web page" })
  expect(r.drop).toContain('Starting a new task')
  expect(r.drop).toContain('Before sending it, add:')
  expect(sent).toEqual([])
  const ui = await $.ui.mount(BAND)
  expect(await ui.find({ type: 'Text', text: /Before sending this/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /\/grill-me/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /5-hour usage at 85%/ })).toBeDefined()
  await ui.unmount()
})

test('Add it puts the skill in front of the held prompt', async ($, on) => {
  await world($, on)
  await $.prompt.submit({ text: "let's make a web page" })
  const ui = await $.ui.mount(BAND)
  await ui.press({ key: 'skill-/grill-me: plan it first' })
  expect(await ui.find({ type: 'Text', text: /Before sending this/ })).toBeDefined()
  await ui.unmount()
})

test('"commit", "yes" and small asks go straight through', async ($, on) => {
  const sent = await world($, on, [
    { role: 'user', text: 'build the settings page' },
    { role: 'assistant', text: 'Done. Want me to commit it?' },
  ])
  await $.prompt.submit({ text: 'yes' })
  await $.prompt.submit({ text: 'commit' })
  await $.prompt.submit({ text: 'push a PR' })
  await $.prompt.submit({ text: 'open the README' })
  expect(sent).toEqual(['yes', 'commit', 'push a PR', 'open the README'])
})

test('a reply to Claude\'s question goes through even when it reads like a task', async ($, on) => {
  const sent = await world($, on, [
    { role: 'user', text: 'make the header nicer' },
    { role: 'assistant', text: 'Two options: a blue bar or a white one with a shadow. Which one should I use?' },
  ])
  await $.prompt.submit({ text: 'use the blue bar and make the logo bigger' })
  expect(sent).toEqual(['use the blue bar and make the logo bigger'])
})

test('pressing Enter again on the same text sends it, and the log notes it was held first', async ($, on) => {
  const sent = await world($, on)
  await $.prompt.submit({ text: "let's make a web page" })
  await $.prompt.submit({ text: "let's make a web page" })
  expect(sent).toEqual(["let's make a web page"])
  const log = writes.filter(w => String(w.key).startsWith('scoreLog:')).at(-1)?.value as any[]
  expect(log.at(-1).h).toBe(1)
  expect(log.at(-1).g).toBeGreaterThan(0.5)
  expect(JSON.stringify(log)).not.toContain('web page') // never the words
})
