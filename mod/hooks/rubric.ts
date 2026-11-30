// Pompy's prompting rubric (v3, after the PromptLens spec): how ready is this prompt to hand to a
// coding agent? Seven dimensions, each graded 0 to 4, weighted by the kind of task, summed to a
// readiness score out of 100.
//
// Memory concept: working memory. Everything here looks only at the draft in front of you (plus a
// few facts about this repo, like its test command); nothing is remembered between prompts.
//
// Hot-path rules: pure functions, no network, no model call, well under a millisecond. The rewrite
// is a fill-in template: it restructures your words and adds ⟨blanks⟩ for what only you know. It
// never invents a file, an error or a requirement.

export type Dim = 'target' | 'symptom' | 'done' | 'constraints' | 'verification' | 'context' | 'clarity'
export type TaskType = 'bugfix' | 'feature' | 'refactor' | 'test' | 'docs' | 'question' | 'ops'

export const DIMS: Dim[] = ['target', 'symptom', 'done', 'constraints', 'verification', 'context', 'clarity']

/** Weights per task type (each row sums to 100). 0 means the dimension is switched off. */
export const WEIGHTS: Record<TaskType, Record<Dim, number>> = {
  bugfix: { target: 20, symptom: 25, done: 20, constraints: 10, verification: 15, context: 5, clarity: 5 },
  feature: { target: 20, symptom: 20, done: 25, constraints: 15, verification: 10, context: 5, clarity: 5 },
  refactor: { target: 20, symptom: 10, done: 20, constraints: 30, verification: 15, context: 0, clarity: 5 },
  test: { target: 25, symptom: 15, done: 25, constraints: 10, verification: 20, context: 0, clarity: 5 },
  docs: { target: 25, symptom: 20, done: 30, constraints: 10, verification: 0, context: 10, clarity: 5 },
  question: { target: 40, symptom: 40, done: 0, constraints: 0, verification: 0, context: 0, clarity: 20 },
  ops: { target: 20, symptom: 15, done: 20, constraints: 25, verification: 15, context: 0, clarity: 5 },
}

export const TYPE_LABEL: Record<TaskType, string> = {
  bugfix: 'Bug fix',
  feature: 'Feature',
  refactor: 'Refactor',
  test: 'Tests',
  docs: 'Docs',
  question: 'Question',
  ops: 'Ops / config',
}

export type DimResult = { key: Dim; level: number; weight: number }

export type Lens = {
  type: TaskType
  /** 0 to 1: how sure the task-type guess is. */
  confidence: number
  /** Readiness, 0 to 100. */
  score: number
  grade: 'A' | 'B' | 'C' | 'D'
  dims: DimResult[]
  /** The single highest-impact gap, as a sentence ("Success is not defined."), or null. */
  main: string | null
  /** Up to three things to add, most useful first ("Verification method"). */
  missing: string[]
  /** Up to three questions that, answered, fill those gaps. */
  ask: string[]
  /** The prompt restructured, with ⟨blanks⟩ for what only you know. Null when nothing to add. */
  rewrite: string | null
  /** How many ⟨blanks⟩ the rewrite leaves for you. */
  blanks: number
  /** A command or checklist that proves the task worked. */
  success: string
  /** Up to three specific things to add to the prompt ("the file or function where it breaks"). */
  add: string[]
  /** Up to three end-goal aspects to think about ("What should happen instead, once fixed?"). */
  goal: string[]
}

export type RepoFacts = {
  /** The repo's test command, when one was found (package.json, pyproject, Makefile...). */
  testCommand?: string | null
  /** Paths named in the prompt that were checked and do exist (raises Target to level 4). */
  verified?: Set<string>
}

// ── Cues ─────────────────────────────────────────────────────────────────────────────────────

const PATH = /(?:^|[\s"'`(])((?:[\w.-]+\/)*[\w.-]+\.(?:tsx?|jsx?|mjs|cjs|py|go|rs|java|kt|swift|rb|php|cs|cpp|cc|c|h|hpp|css|scss|html|vue|svelte|json|ya?ml|toml|md|sql|sh))\b/gi
const DIR = /(?:^|\s)(?:\.{0,2}\/)?(?:src|app|lib|pkg|cmd|test|tests|docs|components|pages|api|server|client|packages|internal|scripts|hooks|mod)\/[\w./-]*/i
const BACKTICK = /`[^`\n]{2,60}`/
const ROUTE = /(?:^|\s)\/(?:api|v\d)\/[\w/:-]+/i
const NAMED_AREA =
  /\b(?:the\s+)?[\w-]+\s+(?:component|page|screen|module|function|method|class|hook|endpoint|route|service|file|folder|directory|view|button|modal|form|table|model|controller|handler|script|test|schema|query|migration|workflow|job)\b/i
const VAGUE_AREA = /\b(?:the code|the codebase|the backend|the frontend|the app|the site|the project|somewhere|everything|the ui)\b/i

const ERROR_TEXT =
  /(?:\b(?:Error|Exception|Traceback|TypeError|ReferenceError|ValueError|KeyError|panic|segfault|ENOENT|EACCES)\b|\b[45]\d\d\b|"[^"]{6,}"|'[^']{6,}'|```)/
const ACTUAL_EXPECTED = /\b(?:actual|expected|instead of|but it|but instead|should .{3,60} but|returns? .{1,40} instead)\b/i
const SYMPTOM_DESC =
  /\b(?:crash(?:es|ed)?|fails?|failing|throws?|hangs?|freezes?|shows?|displays?|returns?|doesn'?t|does not|won'?t|can'?t|cannot|never|always|wraps?|overflows?|loads? forever|timeouts?|is (?:blank|empty|wrong|missing|slow))\b/i
const VAGUE_SYMPTOM = /\b(?:broken|weird|doesn'?t work|not working|messed up|buggy|acting up|off)\b/i
const REPRO = /\b(?:when (?:i|you|the user|we)|after (?:i|you|clicking|pressing)|steps?|repro|on (?:mobile|safari|chrome|firefox|ios|android)|under \d+)/i
const WHY = /\b(?:so that|because|in order to|so users?|so we|so i)\b/i

const DONE_STRONG = /\b(?:done when|finished when|acceptance criteria|success(?:ful)? when|it'?s done if)\b|\b\d+(?:\.\d+)?\s*(?:ms|s|seconds?|%|px|kb|mb|fps|items?|rows?)\b/i
const DONE = /\b(?:should|must|so that|until|expected|make sure|ensure|so it|so the|needs? to|has to|works? (?:on|in|with|when))\b/i
const DONE_VAGUE = /\b(?:better|nicer|cleaner|improve|prettier|faster|good)\b/i

const CONSTRAINT =
  /\b(?:don'?t|do not|without|keep|must not|never|only (?:change|touch|edit)|no new (?:dependenc|librar|package)|avoid|leave .{1,30} alone|preserve|backwards?[- ]compatible|as it is|unchanged)\b/gi
const RISKY = /\b(?:whatever it takes|anything|all files|everything|rewrite it all)\b/i

const TEST_CMD =
  /\b(?:(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?test[\w:-]*(?:\s+--\s+\S+)?|pytest(?:\s+[\w./:-]+)?|go test(?:\s+[\w./-]+)?|cargo test|make (?:test|check)|jest|vitest|playwright test|ruff check|tsc --noEmit|claude plugin test\s*\S*)/i
const VERIFY = /\b(?:verify|check that|confirm|run the tests?|tests? pass|test it|screenshot|manually|reproduce)\b|\btests?\b[^.\n]{0,40}\bpass(?:es|ing)?\b/i
const TESTWORD = /\btests?\b/i

const CONTEXT = [/\b(?:i tried|we tried|already|tried|previously|last time|used to work|was working|since (?:the|we|i|yesterday|last))\b/i, /https?:\/\/\S+/i, /(?:^|\s)#\d+\b|\bPR\s*\d+/i, /\b[0-9a-f]{7,40}\b/, /```|\n\s{2,}\S|\bat \S+:\d+/]

const HEDGE = /\b(?:maybe|kind of|sort of|somehow|sometimes|something|stuff|etc|whatever|probably|i guess|i think)\b/gi
const ACTION = /^(?:add|build|create|make|fix|update|change|remove|delete|refactor|rename|move|write|implement|deploy|run|test|set ?up|clean|improve|migrate|document|design|redo|replace)\b/i

// ── The task type ───────────────────────────────────────────────────────────────────────────

const TYPE_CUES: [TaskType, RegExp][] = [
  ['bugfix', /\b(?:fix|bug|broken|crash(?:es|ed|ing)?|error|fails?|failing|regression|exception|doesn'?t work|not working|wrong|issue)\b/gi],
  ['refactor', /\b(?:refactor|clean ?up|restructure|extract|rename|reorganize|simplify|split .{1,20} into|dedupe|deduplicate)\b/gi],
  ['test', /\b(?:write tests?|add tests?|unit tests?|test coverage|coverage|tests? for|e2e|integration tests?)\b/gi],
  ['docs', /\b(?:document|documentation|readme|docstrings?|comments?|changelog|explain in (?:the )?docs)\b/gi],
  ['ops', /\b(?:deploy|ci|pipeline|env(?:ironment)? vars?|\.env|migrate|migration|upgrade|docker|kubernetes|config(?:ure|uration)?|install|release|publish)\b/gi],
  ['feature', /\b(?:add|implement|build|support|create|make|new|design|introduce|allow|let users?)\b/gi],
]
const QUESTION_OPEN = /^(?:how|why|where|what|which|who|when|does|do|is|are|can|could|should|explain|tell me|walk me through|show me how)\b/i

export function classify(text: string): { type: TaskType; confidence: number } {
  const t = text.trim()
  const lead = t.replace(/^(?:ok(?:ay)?|so|hey|alright|please|pls)[,!.\s]+/i, '')
  const asks = QUESTION_OPEN.test(lead) || /\?\s*$/.test(t)
  const hits = TYPE_CUES.map(([type, re]) => [type, (t.match(re) ?? []).length] as const)
  // "how do I fix..." is still a question; "fix X. why does it...?" is a task.
  if (asks && !ACTION.test(lead)) return { type: 'question', confidence: 0.85 }
  const best = hits.filter(([, n]) => n > 0)
  if (!best.length) return { type: 'feature', confidence: 0.4 }
  // The first matching row wins a tie: bug cues outrank "add", refactor outranks "make".
  const top = best.reduce((a, b) => (b[1] > a[1] ? b : a))
  const total = best.reduce((s, [, n]) => s + n, 0)
  return { type: top[0], confidence: Math.round(Math.min(0.95, 0.5 + (top[1] / total) * 0.45) * 100) / 100 }
}

// ── The seven dimensions ────────────────────────────────────────────────────────────────────

/** File paths named in the text, for the repo check. */
export function pathsIn(text: string): string[] {
  return [...text.matchAll(PATH)].map(m => m[1] ?? '').filter((p, i, a) => p && a.indexOf(p) === i)
}

function levelTarget(t: string, repo: RepoFacts): number {
  const paths = pathsIn(t)
  if (paths.length && paths.some(p => repo.verified?.has(p))) return 4
  if (paths.length || DIR.test(t) || BACKTICK.test(t) || ROUTE.test(t)) return 3
  if (NAMED_AREA.test(t)) return 2
  if (VAGUE_AREA.test(t) || /\b(?:it|this|that)\b/i.test(t)) return 1
  return 0
}

function levelSymptom(t: string, type: TaskType, words: number): number {
  if (type === 'bugfix') {
    const err = ERROR_TEXT.test(t)
    const ae = ACTUAL_EXPECTED.test(t)
    if (err && ae) return 4
    if (err || ae) return 3
    if (SYMPTOM_DESC.test(t)) return REPRO.test(t) ? 3 : 2
    if (VAGUE_SYMPTOM.test(t)) return 1
    return words >= 6 ? 1 : 0
  }
  // Everything else: is what should exist (or what you want to know) clear?
  let l = words >= 14 ? 3 : words >= 8 ? 2 : words >= 3 ? 1 : 0
  if (WHY.test(t)) l += 1
  return Math.min(4, l)
}

function levelDone(t: string): number {
  if (DONE_STRONG.test(t)) return /\b(?:done when|acceptance)\b/i.test(t) && /\d/.test(t) ? 4 : 3
  if (DONE.test(t)) return 2
  if (DONE_VAGUE.test(t)) return 1
  return 0
}

function levelConstraints(t: string): number {
  const n = (t.match(CONSTRAINT) ?? []).length
  if (RISKY.test(t)) return Math.min(1, n)
  return n >= 2 ? 4 : n === 1 ? 3 : 0
}

function levelVerification(t: string): number {
  if (TEST_CMD.test(t)) return 4
  if (VERIFY.test(t)) return 3
  if (TESTWORD.test(t)) return 2
  return 0
}

function levelContext(t: string): number {
  const n = CONTEXT.filter(re => re.test(t)).length
  if (n >= 3) return 4
  if (n === 2) return 3
  if (n === 1) return 2
  return WHY.test(t) ? 1 : 0
}

function levelClarity(t: string, words: number): number {
  if (words < 3) return 1
  const numbered = /(?:^|\n)\s*(?:\d+[.)]|[-*•])\s/.test(t)
  const clauses = t
    .split(/\b(?:and then|then|after that|also)\b|[;\n]|,\s*and\s/i)
    .map(s => s.trim().replace(/^(?:and|please|pls|can you|could you|i want you to|let'?s)\s+/i, ''))
    .filter(s => ACTION.test(s)).length
  const hedges = (t.match(HEDGE) ?? []).length
  let l = 4 - Math.min(2, hedges)
  if (clauses >= 3 && !numbered) l -= 2
  return Math.max(1, l)
}

// ── Copy, in the shape of the notch ──────────────────────────────────────────────────────────

const MAIN: Record<Dim, (type: TaskType) => string> = {
  target: () => "Claude doesn't know where to look.",
  symptom: type => (type === 'bugfix' ? "The failure isn't described." : type === 'question' ? "The question isn't specific yet." : "What should exist isn't clear."),
  done: () => 'Success is not defined.',
  constraints: () => "Nothing says what must not change.",
  verification: () => "Nothing says how to prove it works.",
  context: () => "There's no background on what you tried.",
  clarity: () => 'It mixes several tasks or vague words.',
}

const MISSING: Record<Dim, (type: TaskType) => string> = {
  target: () => 'Files or area to inspect',
  symptom: type => (type === 'bugfix' ? 'Exact failing behavior' : type === 'question' ? 'What exactly you want to know' : 'What it should do'),
  done: () => 'What "done" looks like',
  constraints: () => 'What must not change',
  verification: () => 'Verification method',
  context: () => 'What you already tried',
  clarity: () => 'One clear task',
}

const ASK: Record<Dim, (type: TaskType) => string[]> = {
  target: type => [type === 'question' ? 'Which part of the code are you asking about?' : 'Which file, folder or function should Claude work in?'],
  symptom: type =>
    type === 'bugfix'
      ? ['What exact user action fails, and what do you see?', 'What should happen instead?']
      : type === 'question'
        ? ['What exactly do you want to know, and why?']
        : ['What should it do, from the user’s side?'],
  done: type => [type === 'bugfix' ? 'What does "fixed" look like?' : 'How will you know it is finished?'],
  constraints: () => ['What must not change (APIs, files, dependencies)?'],
  verification: type => [type === 'bugfix' ? 'Which test or command proves it is fixed?' : 'Which test or command proves it works?'],
  context: () => ['What have you already tried?'],
  clarity: () => ['Which one task should Claude do first?'],
}

// The fill-in templates by task type: which labelled lines a rewrite adds, and for which gap.
const TEMPLATE: Record<TaskType, [Dim, string, string][]> = {
  bugfix: [
    ['target', 'Target', '⟨file or function⟩'],
    ['symptom', 'Actual', '⟨what happens, with the error text⟩'],
    ['symptom', 'Expected', '⟨what should happen⟩'],
    ['done', 'Done when', '⟨the observable fixed state⟩'],
    ['constraints', "Don't change", '⟨what must stay as it is⟩'],
  ],
  feature: [
    ['target', 'Target', '⟨files or components⟩'],
    ['symptom', 'Behavior', '⟨what it should do, from the user’s side⟩'],
    ['done', 'Done when', '⟨criteria you can check⟩'],
    ['constraints', "Don't change", '⟨boundaries: APIs, deps, style⟩'],
  ],
  refactor: [
    ['target', 'Target', '⟨module or paths⟩'],
    ['symptom', 'Goal', '⟨the structural outcome⟩'],
    ['constraints', "Don't change", 'public API and behavior; no new dependencies'],
    ['done', 'Done when', 'tests pass and behavior is unchanged'],
  ],
  test: [
    ['target', 'Target', '⟨what to test⟩'],
    ['symptom', 'Cover', '⟨the cases that matter⟩'],
    ['done', 'Done when', '⟨cases covered, tests pass⟩'],
  ],
  docs: [
    ['target', 'Target', '⟨file or section⟩'],
    ['symptom', 'Audience', '⟨who reads it and what they need⟩'],
    ['done', 'Done when', '⟨what a reader can do after⟩'],
  ],
  question: [['target', 'Where', '⟨file, folder or feature⟩']],
  ops: [
    ['target', 'Target', '⟨service, environment or file⟩'],
    ['constraints', "Don't change", '⟨what must stay up or untouched⟩'],
    ['done', 'Done when', '⟨the observable end state⟩'],
  ],
}

// What to add, said specifically for the kind of task: the inputs Claude needs.
const ADD: Partial<Record<Dim, (type: TaskType) => string>> = {
  target: type =>
    ({
      bugfix: 'the file or function where it breaks',
      feature: 'the page, component or files it goes in',
      refactor: 'the module or paths to refactor',
      test: 'the file or function to test',
      docs: 'the file or section to write',
      question: 'the file, folder or feature you mean',
      ops: 'the service, environment or config file',
    })[type],
  symptom: type =>
    ({
      bugfix: 'the exact error, or what you see vs. what you expect',
      feature: 'what the user does and sees, step by step',
      refactor: 'what is wrong with the structure now',
      test: 'the cases that matter (inputs and expected results)',
      docs: 'who reads it and what they need',
      question: 'what exactly you want to know',
      ops: 'what should change, from what to what',
    })[type],
  constraints: () => 'what must not change (APIs, files, dependencies)',
  context: () => 'what you already tried, or a log or link',
  clarity: () => 'one task at a time, in clear words',
}

// The end goal, by kind of task: what "finished" means and how to prove it.
const GOAL_LEAD: Record<TaskType, string> = {
  bugfix: 'What should happen instead, once it is fixed?',
  feature: 'Who is it for, and what should they be able to do when it is done?',
  refactor: 'What should be easier or clearer afterwards?',
  test: 'Which behavior must never break again?',
  docs: 'What should a reader be able to do after reading it?',
  question: 'What will you do with the answer?',
  ops: 'What should be running, and where, when you are done?',
}
const GOAL_DONE: Record<TaskType, string> = {
  bugfix: 'How will you see that it is fixed?',
  feature: 'What does done look like on screen?',
  refactor: 'Done when tests pass and behavior is unchanged?',
  test: 'Done when which cases are covered?',
  docs: 'Done when which questions are answered?',
  question: '',
  ops: 'What do you check to know it worked?',
}

const DONE_CLAUSE = /\b(?:done when|finished when|so that|until|should)\b\s*:?\s*([^.\n;]{4,120})/i

// ── Evaluate ───────────────────────────────────────────────────────────────────────────────

export function evaluate(text: string, repo: RepoFacts = {}): Lens {
  const t = text.trim()
  const words = (t.match(/[A-Za-z][\w'’-]*/g) ?? []).length
  const { type, confidence } = classify(t)
  const w = WEIGHTS[type]
  const level: Record<Dim, number> = {
    target: levelTarget(t, repo),
    symptom: levelSymptom(t, type, words),
    done: levelDone(t),
    constraints: levelConstraints(t),
    verification: levelVerification(t),
    context: levelContext(t),
    clarity: levelClarity(t, words),
  }
  const dims = DIMS.map(key => ({ key, level: level[key], weight: w[key] }))
  const active = dims.filter(d => d.weight > 0)
  const total = active.reduce((s, d) => s + d.weight, 0) || 1
  const score = Math.round((active.reduce((s, d) => s + d.weight * (d.level / 4), 0) / total) * 100)
  const grade = score >= 85 ? 'A' : score >= 70 ? 'B' : score >= 50 ? 'C' : 'D'

  // Rank the gaps by weight × (4 − level). Context and clarity only count as "missing" when weak;
  // the core three (target, symptom/goal, done) as soon as they are only partly there.
  const gaps = active
    .filter(d => d.level <= (d.key === 'target' || d.key === 'symptom' || d.key === 'done' ? 2 : 1))
    .map(d => ({ ...d, rank: d.weight * (4 - d.level) }))
    .sort((a, b) => b.rank - a.rank)
  const top = gaps.slice(0, 3)
  const ask: string[] = []
  for (const g of top) for (const q of ASK[g.key](type)) if (ask.length < 3) ask.push(q)

  // The rewrite: your words first, then a labelled line for each gap the template covers.
  const gapSet = new Set(gaps.filter(g => g.level <= 1 || g.key !== 'clarity').map(g => g.key))
  const lines: string[] = []
  for (const [dim, label, blank] of TEMPLATE[type]) if (gapSet.has(dim) && level[dim] <= 1) lines.push(`${label}: ${blank}`)
  const testCmd = (t.match(TEST_CMD)?.[0] ?? repo.testCommand ?? null)?.trim() || null
  if (type !== 'question' && type !== 'docs' && level.verification <= 1) lines.push(`Verify: ${testCmd ? testCmd : '⟨test or command that proves it⟩'}`)
  const rewrite = lines.length ? `${t}\n\n${lines.join('\n')}` : null
  const blanks = rewrite ? (rewrite.match(/⟨/g) ?? []).length : 0

  // The success check: a command to run, and the finished state in your own words when you gave it.
  const doneWords = t.match(DONE_CLAUSE)?.[1]?.trim()
  const parts = [testCmd && type !== 'question' ? `Run ${testCmd}` : null, doneWords ? `check that it ${doneWords.replace(/^(?:it\s+)/i, '')}` : null].filter(Boolean) as string[]
  const success = parts.length
    ? parts.join(', then ').replace(/^./, c => c.toUpperCase())
    : type === 'question'
      ? 'You can answer the question yourself after reading the reply.'
      : '⟨a test, command or check that proves it worked⟩'

  // What to add: the input gaps (not the end goal), ranked like the main issue.
  const add = gaps
    .filter(g => g.key !== 'done' && g.key !== 'verification' && ADD[g.key])
    .slice(0, 3)
    .map(g => (ADD[g.key] as (t: TaskType) => string)(type))
  // The end goal: always the lead question when the goal is fuzzy, then done and proof when missing.
  const goal: string[] = []
  if (type !== 'question' || level.symptom <= 2) {
    if (level.done <= 2 || level.symptom <= 2) goal.push(GOAL_LEAD[type])
    if (w.done > 0 && level.done <= 2 && GOAL_DONE[type]) goal.push(GOAL_DONE[type])
    if (w.verification > 0 && level.verification <= 2) goal.push(testCmd ? `Will \`${testCmd}\` prove it, or something else?` : 'Which test or command proves it works?')
  }

  return {
    type,
    confidence,
    score,
    grade,
    dims,
    main: top[0] ? MAIN[top[0].key](type) : null,
    missing: top.map(g => MISSING[g.key](type)),
    ask,
    rewrite,
    blanks,
    success,
    add,
    goal: goal.slice(0, 3),
  }
}

/** The repo's test command, from the files found at its root (read once per chat, off the hot path). */
export function testCommandFrom(files: { packageJson?: string | null; pyproject?: string | null; makefile?: string | null; cargo?: boolean; gomod?: boolean }): string | null {
  try {
    if (files.packageJson) {
      const pkg = JSON.parse(files.packageJson)
      if (pkg?.scripts?.test && !/no test specified/.test(String(pkg.scripts.test))) {
        const pm = pkg.packageManager ? String(pkg.packageManager).split('@')[0] ?? 'npm' : 'npm'
        return `${['pnpm', 'yarn', 'bun'].includes(pm) ? pm : 'npm'} test`
      }
    }
  } catch {}
  if (files.pyproject && /pytest/.test(files.pyproject)) return 'pytest'
  if (files.makefile && /^test:/m.test(files.makefile)) return 'make test'
  if (files.cargo) return 'cargo test'
  if (files.gomod) return 'go test ./...'
  return null
}
