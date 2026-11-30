import { expect, test } from 'claude-code/testing'

import { classify, evaluate, testCommandFrom } from '../hooks/rubric'

// The rubric (v3, after the PromptLens spec): seven weighted checks, 0 to 4 each, out of 100.

test('the task type decides which checks count', () => {
  expect(classify('fix the checkout bug where it crashes').type).toBe('bugfix')
  expect(classify('refactor the auth module').type).toBe('refactor')
  expect(classify('add dark mode').type).toBe('feature')
  expect(classify('how does caching work here?').type).toBe('question')
  expect(classify('write tests for the parser').type).toBe('test')
  expect(classify('deploy the staging env').type).toBe('ops')
})

test('a vague bug fix scores low, and success not being defined is the main issue', () => {
  const l = evaluate('fix the checkout bug where it crashes sometimes when you click pay')
  expect(l.type).toBe('bugfix')
  expect(l.score).toBeLessThan(50)
  expect(l.grade).toBe('D')
  expect(l.main).toBe('Success is not defined.')
  expect(l.missing).toContain('Verification method')
  expect(l.ask.length).toBeGreaterThan(0)
  expect(l.ask.length).toBeLessThanOrEqual(3)
})

test('a detailed prompt scores high and needs no rewrite', () => {
  const l = evaluate(
    'In src/components/nav.tsx, fix the nav bar on mobile so it stays on one line, because it wraps ' +
      'under 400px. Keep the desktop layout as it is. Done when it fits on an iPhone SE. Verify with npm test.',
  )
  expect(l.score).toBeGreaterThanOrEqual(85)
  expect(l.grade).toBe('A')
  expect(l.rewrite).toBe(null)
  expect(l.success).toContain('npm test')
  expect(l.success).toContain('fits on an iPhone SE')
})

test('a path confirmed in the repo raises Target to its top level', () => {
  const text = 'fix the crash in src/pay.ts when you click pay'
  const before = evaluate(text).dims.find(d => d.key === 'target')?.level
  const after = evaluate(text, { verified: new Set(['src/pay.ts']) }).dims.find(d => d.key === 'target')?.level
  expect(before).toBe(3)
  expect(after).toBe(4)
})

test('a question is not marked down for lacking "done when" or a test', () => {
  const l = evaluate('how does caching work in src/cache.ts, and why does it expire after an hour?')
  expect(l.type).toBe('question')
  expect(l.missing).not.toContain('What "done" looks like')
  expect(l.missing).not.toContain('Verification method')
  expect(l.score).toBeGreaterThanOrEqual(70)
})

test('the rewrite never invents facts: it keeps your words and adds blanks', () => {
  const l = evaluate('add dark mode', { testCommand: 'pnpm test' })
  expect(l.rewrite?.startsWith('add dark mode')).toBe(true)
  expect(l.rewrite).toContain('Done when: ⟨')
  expect(l.rewrite).toContain('Verify: pnpm test') // a repo fact, not a guess
  expect(l.blanks).toBeGreaterThan(0)
})

test('the repo test command is found from its files', () => {
  expect(testCommandFrom({ packageJson: '{"scripts":{"test":"vitest"},"packageManager":"pnpm@9"}' })).toBe('pnpm test')
  expect(testCommandFrom({ packageJson: '{"scripts":{"test":"echo \\"Error: no test specified\\""}}' })).toBe(null)
  expect(testCommandFrom({ pyproject: '[tool.pytest.ini_options]' })).toBe('pytest')
  expect(testCommandFrom({ makefile: 'test:\n\tgo test ./...' })).toBe('make test')
  expect(testCommandFrom({})).toBe(null)
})

test('what to add is specific to the task, and the end goal is something to think about', () => {
  const bug = evaluate('fix the nav bar on mobile', { testCommand: 'npm test' })
  expect(bug.add[0]).toBe('the file or function where it breaks')
  expect(bug.add).toContain('the exact error, or what you see vs. what you expect')
  expect(bug.goal[0]).toBe('What should happen instead, once it is fixed?')
  expect(bug.goal.some(g => g.includes('npm test'))).toBe(true)
  const page = evaluate("let's make a web page")
  expect(page.goal[0]).toContain('Who is it for')
  expect(page.add.length).toBeLessThanOrEqual(3)
  const clear = evaluate(
    'In src/components/nav.tsx, fix the nav bar on mobile so it stays on one line, because it wraps ' +
      'under 400px. Keep the desktop layout as it is. Done when it fits on an iPhone SE. Verify with npm test.',
  )
  expect(clear.goal).toEqual([])
})
