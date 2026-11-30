import { expect, mock, test } from 'claude-code/testing'

import { PROFILE_JSON } from './profile'

const BAND = { plugin: 'pompy', component: 'AbovePrompt', surface: 'desktop', props: {} } as const
const VAGUE = 'fix the nav bar on mobile'
const CLEAR =
  'In src/components/nav.tsx, fix the nav bar on mobile so it stays on one line, because it wraps ' +
  'under 400px. Keep the desktop layout as it is. Done when it fits on an iPhone SE.'

async function world($: any, on: any, review = true) {
  mock.store(on)
  mock.clock(on, { now: 1_000_000 })
  on('session.cwd', () => ({ value: '/projects/demo' }))
  on('fs.read', () => ({ value: PROFILE_JSON }))
  on('prompt.fill', (_: any, e: any) => ({ isFilled: false, text: e.text, cursor: 0 }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  const sent: string[] = []
  on('prompt.submit', (_: any, e: any) => {
    sent.push(e.text)
    return { text: e.text }
  })
  await $.command.run({ command: 'pompy-review', args: review ? 'on' : 'off' })
  return sent
}

test('a vague task prompt is held, with what to add', async ($, on) => {
  const sent = await world($, on)
  const r = await $.prompt.submit({ text: VAGUE })
  expect(r.drop).toContain('Pompy held this prompt')
  expect(sent).toEqual([])
  const ui = await $.ui.mount(BAND)
  expect(await ui.find({ type: 'Text', text: /Before sending this/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /Add / })).toBeDefined()
  expect(await ui.find({ key: 'improve' })).toBeDefined()
  await ui.unmount()
})

test('Send as is sends the original and clears the review', async ($, on) => {
  const sent = await world($, on)
  await $.prompt.submit({ text: VAGUE })
  const ui = await $.ui.mount(BAND)
  await ui.press({ key: 'send-original' })
  expect(sent).toEqual([VAGUE])
  expect(await ui.find({ type: 'Text', text: /Before sending this/ })).toBeUndefined()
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

test('Improve shows a better version, and Send improved sends it', async ($, on) => {
  on('model.complete', () => ({
    value: { isAnswered: true, text: better, usage: { input_tokens: 1, output_tokens: 1 } },
  }))
  const sent = await world($, on)
  const better = 'In src/components/nav.tsx, fix the nav bar on mobile. Done when it fits on one line.'
  await $.prompt.submit({ text: VAGUE })
  const ui = await $.ui.mount(BAND)
  await ui.press({ key: 'improve' })
  expect(await ui.find({ type: 'Text', text: /fits on one line/ })).toBeDefined()
  await ui.press({ key: 'send-better' })
  expect(sent).toEqual([better])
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

test('after a task prompt is sent, the notch recalls how similar prompts went', async ($, on) => {
  const similarJson = JSON.stringify({
    count: 3,
    went_wrong: 2,
    lesson: 'These often broke afterwards. Say how you\'ll check that it works.',
    hits: [{ prompt: 'add a login page to the nav bar', outcome: 'you reported a problem', friction: ['problem'] }],
  })
  const ran: string[][] = []
  on('process.run', (_: any, e: any) => {
    ran.push(e.argv)
    return { value: { exitCode: 0, stdout: similarJson, stderr: '' } }
  })
  const sent = await world($, on, false)
  await $.prompt.submit({ text: VAGUE })
  expect(sent).toEqual([VAGUE]) // never held
  expect(ran[0]?.slice(1, 5)).toEqual(['similar', '--json', '--limit', '5'])
  expect(ran[0]).toContain('--cwd')
  const ui = await $.ui.mount(BAND)
  expect(await ui.find({ type: 'Text', text: /2 of 3 went wrong/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /add a login page to the nav bar/ })).toBeDefined()
  await ui.unmount()
})

test('when a supported pattern applies, the notch shows what Pompy has learned', async ($, on) => {
  const similarJson = JSON.stringify({
    count: 3,
    went_wrong: 2,
    lesson: 'These often broke afterwards. Say how you\'ll check that it works.',
    pattern: { key: 'lacks:done@all', statement: 'Prompts without done definition go wrong more often', confidence: 0.72 },
    hits: [{ prompt: 'add a login page to the nav bar', outcome: 'you reported a problem', friction: ['problem'] }],
  })
  on('process.run', () => ({ value: { exitCode: 0, stdout: similarJson, stderr: '' } }))
  await world($, on, false)
  await $.prompt.submit({ text: VAGUE })
  const ui = await $.ui.mount(BAND)
  expect(await ui.find({ type: 'Text', text: /without done definition go wrong/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /72% sure/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /Say how you'll check/ })).toBeUndefined()
  await ui.unmount()
})

test('with no similar prompts, a learned pattern still shows, without a "0 similar" line', async ($, on) => {
  const similarJson = JSON.stringify({
    count: 0,
    went_wrong: 0,
    lesson: null,
    pattern: { key: 'very-short@all', statement: 'Very short task prompts go wrong more often', confidence: 0.6 },
    hits: [],
  })
  on('process.run', () => ({ value: { exitCode: 0, stdout: similarJson, stderr: '' } }))
  await world($, on, false)
  await $.prompt.submit({ text: VAGUE })
  const ui = await $.ui.mount(BAND)
  expect(await ui.find({ type: 'Text', text: /Very short task prompts/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /similar, all went fine/ })).toBeUndefined()
  expect(await ui.find({ type: 'Text', text: /Like this before/ })).toBeUndefined()
  await ui.unmount()
})

test('personal advice from similar misses replaces the generic lesson', async ($, on) => {
  const similarJson = JSON.stringify({
    count: 4,
    went_wrong: 2,
    lesson: 'You had to ask again on these. Be specific the first time.',
    pattern: null,
    advice: { part: 'reference', times: 2, text: '2 similar prompts missed because they left this out: name the file, page or error.' },
    hits: [],
  })
  on('process.run', () => ({ value: { exitCode: 0, stdout: similarJson, stderr: '' } }))
  await world($, on, false)
  await $.prompt.submit({ text: VAGUE })
  const ui = await $.ui.mount(BAND)
  expect(await ui.find({ type: 'Text', text: /name the file, page or error/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /Be specific the first time/ })).toBeUndefined()
  await ui.unmount()
})

test('the notch shows the project line from pompy similar', async ($, on) => {
  const similarJson = JSON.stringify({
    count: 2, went_wrong: 0, lesson: null, pattern: null, advice: null,
    project: { text: 'This project: A demo shop with a checkout.' }, hits: [],
  })
  on('process.run', () => ({ value: { exitCode: 0, stdout: similarJson, stderr: '' } }))
  await world($, on, false)
  await $.prompt.submit({ text: VAGUE })
  const ui = await $.ui.mount(BAND)
  expect(await ui.find({ type: 'Text', text: /A demo shop with a checkout/ })).toBeDefined()
  await ui.unmount()
})
