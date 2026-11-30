import { expect, mock, test } from 'claude-code/testing'

import { PROFILE_JSON } from './profile'

// A made-up bundle: the public rubric rules, invented prompts and patterns. Never real data.
const rules = JSON.parse(PROFILE_JSON).rules
const row = (i: number, v: string, extra: object = {}) => ({
  u: `u${i}`, d: '2026-11-2' + (i % 5), hh: '10:0' + (i % 10), p: i % 2 ? 'demo-app' : 'notes', s: i % 7,
  t: `Synthetic prompt number ${i} about the demo`, f: ['goal'], v, ...extra,
})
const BUNDLE = {
  meta: { prompts: 30, generated_at: '2026-11-25T09:00:00+00:00', today: '2026-11-25' },
  rules,
  prompts: [
    ...Array.from({ length: 27 }, (_, i) => row(i, i % 3 ? 'useful' : 'moved on')),
    row(27, 'missed', { c: ['You corrected Claude.', 'The prompt never said which file to change.', 'Say which file.'] }),
    row(28, 'unclear', { t: 'zebra needle prompt' }),
    { u: 'r1', d: '2026-11-25', hh: '11:00', p: 'notes', s: 0, t: 'thanks', f: [] },
  ],
  habits: [{ feature: 'done', label: 'Done-definition', tip: 'Say how you will know it worked.', present_pct: 4,
    with: { rate: 10, low_n: true }, without: { rate: 20 }, this_month: 5, before: 3 }],
  compare: { rows: [{ label: 'Typed prompts', a: 10, b: 12, verdict: null }] },
  learned: { patterns: [{ s: 'Synthetic belief about prompts', kind: 'habit', scope: 'global', status: 'supported', c: 0.7, n_for: 4, n_against: 1 }],
    retired: [], half_life_days: 30 },
  working_set: { question: 'demo question', counts: { candidates: 3, prompts_in_memory: 30 }, tokens_used_estimate: 100, budget_tokens_estimate: 1000 },
}
const PANE = { plugin: 'pompy', component: 'Pane', requestId: 'pompy' } as const
const props = (placement = 'dock') => ({ title: 'Pompy', isFocused: false, bodyColumns: 70, placement, scroll: { top: 0, bodyRows: 40 }, view: {} })

function world(on: any, data: object | null = BUNDLE) {
  on('fs.stat', () => (data ? { value: { size: 1, mtimeMs: 1, kind: 'file' } } : Promise.reject(new Error('missing'))))
  on('fs.read', () => (data ? { value: JSON.stringify(data) } : Promise.reject(new Error('missing'))))
}

for (const surface of ['terminal', 'desktop'] as const) {
  test(`${surface}: the overview says how replies went and why`, async ($, on) => {
    world(on)
    const ui = await $.ui.mount({ ...PANE, surface, props: props() })
    await ui.press({ key: 'tab-overview' })
    expect(await ui.find({ type: 'Text', text: /missed or had to ask/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /never said which file to change/ })).toBeDefined()
    await ui.unmount()
  })

  test(`${surface}: the tabs switch, and Better prompt scores a draft`, async ($, on) => {
    world(on)
    const ui = await $.ui.mount({ ...PANE, surface, props: props() })
    await ui.press({ key: 'tab-ask' })
    await ui.input({ key: 'draft', text: 'fix the nav bar', kind: 'submit' })
    expect(await ui.find({ text: /\/10/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /^Missing / })).toBeDefined()
    await ui.unmount()
  })

  test(`${surface}: Prompts searches, filters and opens a prompt`, async ($, on) => {
    world(on)
    const ui = await $.ui.mount({ ...PANE, surface, props: props() })
    await ui.press({ key: 'tab-prompts' })
    expect(await ui.find({ type: 'Text', text: /Page 1 of 3/ })).toBeDefined()
    await ui.input({ key: 'query', text: 'zebra', kind: 'submit' })
    expect(await ui.find({ type: 'Text', text: /zebra needle/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /number 3 about/ })).toBeUndefined()
    await ui.input({ key: 'query', text: '', kind: 'submit' })
    await ui.press({ key: 'f-bad' })
    await ui.press({ key: 'row-u27' })
    expect(await ui.find({ type: 'Text', text: /You corrected Claude/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /thanks/ })).toBeUndefined()
    await ui.unmount()
  })

  test(`${surface}: Habits and Memory draw`, async ($, on) => {
    world(on)
    const ui = await $.ui.mount({ ...PANE, surface, props: props() })
    await ui.press({ key: 'tab-habits' })
    expect(await ui.find({ type: 'Text', text: /Are you improving/ })).toBeDefined()
    await ui.press({ key: 'tab-memory' })
    expect(await ui.find({ type: 'Text', text: /Synthetic belief/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /working set/ })).toBeDefined()
    await ui.unmount()
  })

  test(`${surface}: with no data yet, it says how to start the Pompy app`, async ($, on) => {
    world(on, null)
    const ui = await $.ui.mount({ ...PANE, surface, props: props() })
    expect(await ui.find({ type: 'Text', text: /pompy-web/ })).toBeDefined()
    await ui.unmount()
  })
}

test('the desktop widget shows one glance', async ($, on) => {
  world(on)
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop', props: props('widget') })
  expect(await ui.find({ type: 'Text', text: /Prompt Score|Last prompt/ })).toBeDefined()
  expect(await ui.find({ key: 'tab-ask' })).toBeUndefined()
  await ui.unmount()
})

test('/pompy-dashboard opens the pane', async ($, on) => {
  on('ui.open', () => ({ value: { isPlaced: true } }))
  for (const command of ['pompy', 'pompy-dashboard']) {
    const r = await $.command.run({ command })
    expect(r.text).toMatch(/Pompy opened/)
  }
})

for (const surface of ['terminal', 'desktop'] as const) {
  test(`${surface}: My profile shows the latest score and the average out of 10, live from the log`, async ($, on) => {
    world(on)
    // Two prompts scored after the snapshot: 5 and 2 of 7 checks.
    const later = Date.parse('2026-11-26T09:00:00Z')
    mock.store(on, { 'scoreLog:chat-1': [
      { at: later, s: 5, missing: ['done', 'format'], project: 'demo-app' },
      { at: later + 1000, s: 2, missing: ['context', 'done', 'reference'], project: 'demo-app' },
    ] })
    mock.clock(on, { now: later + 2000 })
    on('session.cwd', () => ({ value: '/projects/demo-app' }))
    on('ui.open', () => ({ value: { isPlaced: true } }))
    const ui = await $.ui.mount({ ...PANE, surface, props: props() })
    expect(await ui.find({ text: /2\.9\/10/ })).toBeDefined() // latest: 2 of 7
    expect(await ui.find({ type: 'Text', text: /context, done definition, concrete reference/i })).toBeDefined()
    expect(await ui.find({ text: /Your average/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /2 prompts scored since the snapshot/ })).toBeDefined()
    await ui.unmount()
  })
}
