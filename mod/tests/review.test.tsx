import { expect, mock, test } from 'claude-code/testing'

import { PROFILE_JSON } from './profile'

const BAND = { plugin: 'pompy', component: 'AbovePrompt', surface: 'desktop', props: {} } as const
const VAGUE = 'fix the nav bar on mobile'
const CLEAR =
  'In src/components/nav.tsx, fix the nav bar on mobile so it stays on one line, because it wraps ' +
  'under 400px. Keep the desktop layout as it is. Done when it fits on an iPhone SE.'

async function world($: any, on: any, review = true, filled: string[] | null = null) {
  mock.store(on)
  mock.clock(on, { now: 1_000_000 })
  on('session.cwd', () => ({ value: '/projects/demo' }))
  on('fs.read', (_: any, e: any) => {
    if (String(e.path).endsWith('package.json')) return { value: JSON.stringify({ scripts: { test: 'vitest run' } }) }
    return { value: PROFILE_JSON }
  })
  on('prompt.fill', (_: any, e: any) => (filled?.push(e.text), { isFilled: !!filled, text: e.text, cursor: 0 }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  const sent: string[] = []
  on('prompt.submit', (_: any, e: any) => {
    sent.push(e.text)
    return { text: e.text }
  })
  await $.session.start({ source: 'startup', cwd: '/projects/demo' } as any).catch(() => {})
  await $.command.run({ command: 'pompy-review', args: review ? 'on' : 'off' })
  return sent
}

test('a vague task prompt is held, with the full readout in order', async ($, on) => {
  const sent = await world($, on)
  const r = await $.prompt.submit({ text: VAGUE })
  expect(r.drop).toContain('Pompy held this prompt')
  expect(r.drop).toContain('Prompt readiness:')
  expect(sent).toEqual([])
  const ui = await $.ui.mount(BAND)
  for (const label of [/Prompt readiness/, /\/100/, /Bug fix/, /Main issue: /, /Missing:/, /Ask:/, /Improved prompt:/, /Success check: /]) {
    expect([String(label), await ui.find({ type: 'Text', text: label })]).not.toEqual([String(label), undefined])
  }
  expect(['/What exact user action fails/', await ui.find({ type: 'Text', text: /What exact user action fails/ })]).not.toEqual(['/What exact user action fails/', undefined])
  // The repo's own test command fills the Verify line and the success check.
  expect(['/Verify: npm test/', await ui.find({ type: 'Text', text: /Verify: npm test/ })]).not.toEqual(['/Verify: npm test/', undefined])
  expect(['/Run npm test/', await ui.find({ type: 'Text', text: /Run npm test/ })]).not.toEqual(['/Run npm test/', undefined])
  expect(await ui.find({ key: 'use-improved' })).toBeDefined()
  await ui.unmount()
})

test('Send as is sends the original and clears the review', async ($, on) => {
  const sent = await world($, on)
  await $.prompt.submit({ text: VAGUE })
  const ui = await $.ui.mount(BAND)
  await ui.press({ key: 'send-original' })
  expect(sent).toEqual([VAGUE])
  expect(await ui.find({ key: 'send-original' })).toBeUndefined()
  expect(await ui.find({ type: 'Text', text: /Last prompt/ })).toBeDefined()
  await ui.unmount()
})

test('sending the same text again goes straight through', async ($, on) => {
  const sent = await world($, on)
  await $.prompt.submit({ text: VAGUE })
  const again = await $.prompt.submit({ text: VAGUE })
  expect(again.drop).toBeUndefined()
  expect(sent).toEqual([VAGUE])
})

test('!! skips the review and is stripped', async ($, on) => {
  const sent = await world($, on)
  await $.prompt.submit({ text: `!! ${VAGUE}` })
  expect(sent).toEqual([VAGUE])
})

test('replies and clear prompts are never held', async ($, on) => {
  const sent = await world($, on)
  await $.prompt.submit({ text: 'yes' })
  await $.prompt.submit({ text: CLEAR })
  expect(sent).toEqual(['yes', CLEAR])
})

test('/pompy-review off turns the review off', async ($, on) => {
  const sent = await world($, on)
  await $.command.run({ command: 'pompy-review', args: 'off' })
  await $.prompt.submit({ text: VAGUE })
  expect(sent).toEqual([VAGUE])
})

test('Use improved puts the rewrite, with its blanks, in the box to fill', async ($, on) => {
  const filled: string[] = []
  const sent = await world($, on, true, filled)
  await $.prompt.submit({ text: VAGUE })
  const ui = await $.ui.mount(BAND)
  await ui.press({ key: 'use-improved' })
  const last = filled.at(-1) ?? ''
  expect(last.startsWith(VAGUE)).toBe(true)
  expect(last).toContain('Done when: ⟨')
  expect(sent).toEqual([]) // never sent for you: the blanks are yours to fill
  expect(await ui.find({ type: 'Text', text: /fill the \d+ ⟨blanks⟩/ })).toBeDefined()
  await ui.unmount()
})

test('by default, review is on: a vague prompt is held without turning anything on', async ($, on) => {
  mock.store(on)
  mock.clock(on, { now: 1 })
  on('session.cwd', () => ({ value: '/projects/demo' }))
  on('fs.read', () => ({ value: PROFILE_JSON }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  const sent: string[] = []
  on('prompt.submit', (_: any, e: any) => (sent.push(e.text), { text: e.text }))
  const r = await $.prompt.submit({ text: VAGUE })
  expect(r.drop).toContain('Pompy held this prompt')
  expect(sent).toEqual([])
})

test('after sending, the notch shows only readiness and the main issue: no history lines', async ($, on) => {
  const ran: string[][] = []
  on('process.run', (_: any, e: any) => (ran.push(e.argv), { value: { exitCode: 0, stdout: '{}', stderr: '' } }))
  const sent = await world($, on, false)
  await $.prompt.submit({ text: VAGUE })
  expect(sent).toEqual([VAGUE]) // review off: never held
  expect(ran.some(a => a.includes('similar'))).toBe(false)
  const ui = await $.ui.mount(BAND)
  expect(await ui.find({ type: 'Text', text: /Last prompt/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /Main issue: / })).toBeDefined()
  for (const gone of [/Like this before/, /Next time/, /your average/, /This project/]) {
    expect(await ui.find({ type: 'Text', text: gone })).toBeUndefined()
  }
  await ui.unmount()
})
