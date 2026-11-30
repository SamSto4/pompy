import { expect, mock, test } from 'claude-code/testing'

import { PROFILE_JSON } from './profile'

const BAND = { plugin: 'pompy', component: 'AbovePrompt', props: {} } as const
const VAGUE = 'fix the nav bar on mobile'

async function world($: any, on: any) {
  mock.store(on)
  mock.clock(on, { now: Date.parse('2026-11-26T09:00:00Z') })
  on('session.cwd', () => ({ value: '/projects/demo-app' }))
  on('fs.read', () => ({ value: PROFILE_JSON }))
  const opened: string[] = []
  on('ui.open', (_: any, e: any) => (opened.push(e.id), { value: { isPlaced: true } }))
  const sent: string[] = []
  on('prompt.submit', (_: any, e: any) => (sent.push(e.text), { text: e.text }))
  return { sent, opened }
}

const reviewOff = ($: any) => $.command.run({ command: 'pompy-review', args: 'off' })

test('the notch has a Pompy button that opens the side panel, on every surface', async ($, on) => {
  const { opened } = await world($, on)
  for (const surface of ['terminal', 'desktop', 'vscode', 'mobile'] as const) {
    const ui = await $.ui.mount({ ...BAND, surface })
    await ui.press({ key: 'open' })
    await ui.unmount()
  }
  expect(opened.filter(id => id === 'pompy').length).toBe(4)
})

test('with review off, sending never holds: it goes through, is scored, and logged without its words', async ($, on) => {
  const { sent } = await world($, on)
  await reviewOff($)
  await $.prompt.submit({ text: VAGUE })
  expect(sent).toEqual([VAGUE])
  const ui = await $.ui.mount({ ...BAND, surface: 'desktop' })
  expect(await ui.find({ type: 'Text', text: /Last prompt/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /Next time add: / })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /\/10/ })).toBeDefined()
  await ui.unmount()
})

test('short replies are not scored or logged', async ($, on) => {
  const { sent } = await world($, on)
  await $.prompt.submit({ text: 'yes' })
  expect(sent).toEqual(['yes'])
  const ui = await $.ui.mount({ ...BAND, surface: 'desktop' })
  expect(await ui.find({ type: 'Text', text: /Last prompt/ })).toBeUndefined()
  await ui.unmount()
})

test('a direction set by command shows in the notch', async ($, on) => {
  await world($, on)
  await $.command.run({ command: 'pompy-direction', args: 'ship the profile page' })
  const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })
  expect(await ui.find({ type: 'Text', text: /ship the profile page/ })).toBeDefined()
  await ui.unmount()
})

test('an unknown /pompy-review word changes nothing', async ($, on) => {
  await world($, on)
  const r = await $.command.run({ command: 'pompy-review', args: 'stop please' })
  expect(r.text).toMatch(/Nothing changed/)
  const r2 = await $.command.run({ command: 'pompy-review', args: 'stop' })
  expect(r2.text).toMatch(/never hold/)
})

test('!! skips only the hold: the prompt is still scored', async ($, on) => {
  const { sent } = await world($, on)
  await $.command.run({ command: 'pompy-review', args: 'on' })
  await $.prompt.submit({ text: `!! ${VAGUE}` })
  expect(sent).toEqual([VAGUE])
  const ui = await $.ui.mount({ ...BAND, surface: 'desktop' })
  expect(await ui.find({ type: 'Text', text: /Last prompt/ })).toBeDefined()
  await ui.unmount()
})


test('what to add comes from your own misses in this project first', async ($, on) => {
  mock.store(on)
  mock.clock(on, { now: Date.parse('2026-11-26T09:00:00Z') })
  on('session.cwd', () => ({ value: '/projects/demo-app' }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  const base = JSON.parse(PROFILE_JSON)
  // Made up: three replies in this project missed after prompts with no constraints.
  base.prompts = [1, 2, 3].map(i => ({ u: `x${i}`, p: 'demo-app', lk: 'constraints', k: 'typed', r: 'task', s: 1 }))
  on('fs.read', () => ({ value: JSON.stringify(base) }))
  on('prompt.submit', (_: any, e: any) => ({ text: e.text }))
  await $.session.start({ source: 'startup', cwd: '/projects/demo-app' } as any).catch(() => {})
  await reviewOff($)
  await $.prompt.submit({ text: VAGUE })
  const ui = await $.ui.mount({ ...BAND, surface: 'desktop' })
  expect(await ui.find({ type: 'Text', text: /Next time add: constraints/ })).toBeDefined()
  await ui.unmount()
})
