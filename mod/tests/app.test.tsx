import { expect, mock, test } from 'claude-code/testing'

import { PROFILE_JSON } from './profile'

// The mod and the local app (`pompy serve`): /pompy-web, /pompy-feedback, "Plan this in Pompy".
const BAND = { plugin: 'pompy', component: 'AbovePrompt', props: {} } as const
const VAGUE = 'fix the nav bar on mobile'
const URL = 'http://127.0.0.1:8766/'

async function world($: any, on: any, opts: { running?: boolean; startable?: boolean } = {}) {
  mock.store(on)
  const clock = mock.clock(on, { now: Date.parse('2026-11-30T09:00:00Z') })
  on('session.cwd', () => ({ value: '/projects/demo-app' }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('prompt.submit', (_: any, e: any) => ({ text: e.text }))
  let running = !!opts.running
  on('fs.read', (_: any, e: any) => {
    if (String(e.path).endsWith('serve.json')) {
      if (!running) throw new Error('ENOENT')
      return { value: JSON.stringify({ url: URL, port: 8766, pid: 1 }) }
    }
    return { value: PROFILE_JSON }
  })
  on('http.fetch', (_: any, e: any) => ({
    value: e.url === URL + 'api/ping' && running
      ? { status: 200, ok: true, headers: {}, body: '{"app": "pompy"}' }
      : { status: 404, ok: false, headers: {}, body: '' },
  }))
  const runs: { argv: string[]; stdin?: string }[] = []
  on('process.run', (_: any, e: any) => {
    runs.push({ argv: e.argv, stdin: e.init?.stdin })
    if (e.argv[0] === '/bin/sh' && opts.startable) running = true
    if (String(e.argv[0]).endsWith('/pompy') && e.argv[1] === 'similar') {
      return { value: { exitCode: 1, stdout: '', stderr: '' } }
    }
    return { value: { exitCode: 0, stdout: '', stderr: '' } }
  })
  return { runs, clock }
}

const opened = (runs: { argv: string[] }[]) => runs.filter(r => r.argv[0] === '/usr/bin/open').map(r => r.argv[1])

test('/pompy-web opens the running app', async ($, on) => {
  const { runs } = await world($, on, { running: true })
  const r = await $.command.run({ command: 'pompy-web', args: '' })
  expect(r.text).toContain(URL)
  expect(opened(runs)).toEqual([URL])
  expect(runs.some(x => x.argv[0] === '/bin/sh')).toBe(false) // already running: not started again
})

test('/pompy-web starts the app first when it is not running', async ($, on) => {
  const { runs, clock } = await world($, on, { startable: true })
  const pending = $.command.run({ command: 'pompy-web', args: '' })
  await clock.advance(500) // the app answers on the first check after starting
  const r = await pending
  expect(runs.some(x => x.argv[0] === '/bin/sh' && x.argv.join(' ').includes('serve --no-open'))).toBe(true)
  expect(r.text).toContain(URL)
  expect(opened(runs)).toEqual([URL])
})

test('/pompy-web says how to start it by hand when it cannot start', async ($, on) => {
  const { runs, clock } = await world($, on)
  const pending = $.command.run({ command: 'pompy-web', args: '' })
  for (let i = 0; i < 20; i++) await clock.advance(500) // it gives the app 10 s to answer
  const r = await pending
  expect(r.text).toContain('pompy serve')
  expect(opened(runs)).toEqual([])
})

test('/pompy-feedback saves the note through stdin, so any text is safe', async ($, on) => {
  const { runs } = await world($, on)
  const r = await $.command.run({ command: 'pompy-feedback', args: '--the score feels strict' })
  expect(r.text).toContain('saved')
  const call = runs.find(x => x.argv[1] === 'feedback')
  expect(call?.argv.slice(1, 5)).toEqual(['feedback', '--add', '-', '--where'])
  expect(call?.stdin).toBe('--the score feels strict')
})

test('/pompy-feedback with no note explains how to use it', async ($, on) => {
  const { runs } = await world($, on)
  const r = await $.command.run({ command: 'pompy-feedback', args: '  ' })
  expect(r.text).toContain('/pompy-feedback')
  expect(runs.some(x => x.argv[1] === 'feedback')).toBe(false)
})

for (const surface of ['terminal', 'desktop'] as const) {
  test(`a vague prompt offers "Plan this in Pompy", which hands it over and opens Better prompt (${surface})`, async ($, on) => {
    const { runs } = await world($, on, { running: true })
    await $.command.run({ command: 'pompy-review', args: 'off' })
    await $.prompt.submit({ text: VAGUE })
    const ui = await $.ui.mount({ ...BAND, surface })
    await ui.press({ key: 'plan' })
    const draft = runs.find(x => x.argv[1] === 'draft')
    expect(draft?.stdin).toBe(VAGUE)
    expect(opened(runs)).toEqual([URL + '#write'])
    expect(await ui.find({ type: 'Text', text: /Opened in Pompy/ })).toBeDefined()
    await ui.unmount()
  })
}

test('a clear prompt gets no plan button, and nothing is ever held', async ($, on) => {
  await world($, on, { running: true })
  const clear =
    'In src/nav.tsx the mobile menu does not close after a tap; it should close. Keep the desktop menu ' +
    'unchanged and do not add packages. Done when the test in nav.test.tsx passes. Reply with the diff only. ' +
    'For example, tapping "Home" should close it. The error: TypeError: menu is undefined.'
  const r = await $.prompt.submit({ text: clear })
  expect(r.text).toBe(clear)
  const ui = await $.ui.mount({ ...BAND, surface: 'desktop' })
  expect(await ui.find({ key: 'plan' })).toBeUndefined()
  await ui.unmount()
})
