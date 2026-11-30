// Pompy's hold gate: when you press Enter, should this prompt be held to be improved first?
//
// Memory concepts:
//   - working memory: the draft itself (its score, what it lacks, how many steps it asks for);
//   - short-term memory: this chat (is it the first prompt? did Claude just ask a question? how
//     full is the context window?);
//   - procedural memory: the decision itself is a learned policy, a tiny logistic model. Its
//     weights start hand-set (below) and can be replaced by weights trained on your own history
//     (out/gate.json), so the gate adapts to you without ever sending anything off your Mac.
//
// Hot-path rules: pure functions, no network, no model call, well under a millisecond. Anything
// unexpected and the prompt goes through (fail open).

export type GateInput = {
  /** The scorer's role: only 'task' prompts can be held. */
  role: string
  /** 0 to 7 checks present (Promptscore), null for non-tasks. */
  score: number | null
  /** The prompt's text, as sent. */
  text: string
  /** How many prompts you already sent in this chat (0 = this one starts it). */
  turn: number
  /** The last thing Claude wrote in this chat, '' when none. */
  lastClaude: string
}

export type GateFeatures = {
  newTask: number
  shift: number
  build: number
  steps: number
  missing: number
  answering: number
  small: number
  long: number
}

export type Weights = { bias: number; threshold: number; w: GateFeatures }

export type GateResult = {
  hold: boolean
  /** The model's probability that this prompt should be improved first, 0 to 1. */
  p: number
  /** Why, in plain words, for the hold row ("Starting a new task", ...). */
  why: string[]
  features: GateFeatures
}

// Hand-set starting weights. Each is a nudge on the log-odds of "hold": positive pushes toward
// holding, negative toward sending. `pompy gate --train` (planned) learns these from your history.
export const DEFAULT_WEIGHTS: Weights = {
  bias: -2,
  threshold: 0.5,
  w: {
    newTask: 2, // the first prompt of a chat sets up everything after it
    shift: 1.5, // changing direction mid-task ("actually, instead...")
    build: 1.2, // an open-ended make/build/fix ask
    steps: 0.8, // each step beyond the first
    missing: 0.6, // each rubric check the prompt lacks
    answering: -4, // answering a question Claude just asked
    small: -4, // a small one-step ask: open, show, explain...
    long: -0.03, // each word past 20: long prompts usually carry their own detail
  },
}

const BUILD = new Set([
  'build', 'create', 'make', 'design', 'redesign', 'implement', 'refactor', 'add', 'fix', 'rewrite',
  'migrate', 'setup', 'set', 'develop', 'improve', 'update', 'change', 'restructure', 'integrate',
])
const SMALL = new Set(['open', 'show', 'read', 'explain', 'list', 'find', 'check', 'look', 'print', 'view', 'summarize', 'what', 'where', 'which'])
const FILLER = new Set(['ok', 'okay', 'alright', 'so', 'now', 'and', 'please', 'pls', 'hey', 'cool', 'great', 'then', 'also', 'next', 'can', 'could', 'you', 'lets', "let's", 'i', 'want', 'to', 'need', 'we', 'go', 'ahead', 'and'])
const SHIFT =
  /\b(instead|actually|change (it|this|that|the)|switch (to|it)|redo|start over|scrap (it|that|this)|new (feature|page|task|idea|project|app)|let'?s (now |also )?(build|make|create|add|start|do)|now (let'?s|we|i want)|next,? (let'?s|we|i want)|moving on)\b/i
const STEP_MARK = /\b(and then|then|after that|also|plus)\b|\n\s*(?:[-*•]|\d+[.)])\s|;/gi

const words = (s: string) => (s.toLowerCase().match(/[a-z][a-z']*/g) ?? []) as string[]

function openingVerb(ws: string[]): string | null {
  for (const w of ws.slice(0, 6)) {
    if (FILLER.has(w)) continue
    return w
  }
  return null
}

/** Did Claude's last message end by asking something? */
export function askedQuestion(lastClaude: string): boolean {
  const tail = lastClaude.trim().slice(-400)
  if (!tail) return false
  const lastLine = tail.split('\n').filter(l => l.trim()).pop() ?? ''
  return /\?\s*\**\s*$/.test(lastLine) || /\b(should i|shall i|do you want|would you like|want me to|which (one|option)|let me know)\b/i.test(tail.slice(-200))
}

export function featuresOf(g: GateInput): GateFeatures {
  const ws = words(g.text)
  const first = openingVerb(ws)
  const verbs = new Set(ws.filter(w => BUILD.has(w)))
  const marks = (g.text.match(STEP_MARK) ?? []).length
  const steps = Math.max(1, Math.min(4, Math.max(verbs.size, 1 + marks)))
  const answering = g.turn > 0 && askedQuestion(g.lastClaude) && ws.length <= 25 ? 1 : 0
  const small = first != null && SMALL.has(first) && ws.length <= 12 && steps <= 1 ? 1 : 0
  return {
    newTask: g.turn === 0 ? 1 : 0,
    shift: g.turn > 0 && SHIFT.test(g.text) ? 1 : 0,
    build: (first != null && BUILD.has(first)) || verbs.size > 0 ? 1 : 0,
    steps: steps - 1,
    missing: g.score == null ? 0 : 7 - g.score,
    answering,
    small,
    long: Math.max(0, ws.length - 20),
  }
}

/** Decide: hold this prompt to be improved, or let it through. */
export function decide(g: GateInput, weights: Weights = DEFAULT_WEIGHTS): GateResult {
  const f = featuresOf(g)
  if (g.role !== 'task' || g.score == null) return { hold: false, p: 0, why: [], features: f }
  let z = weights.bias
  for (const k of Object.keys(weights.w) as (keyof GateFeatures)[]) z += (weights.w[k] ?? 0) * (f[k] ?? 0)
  const p = 1 / (1 + Math.exp(-z))
  const why: string[] = []
  if (f.newTask) why.push('Starting a new task')
  else if (f.shift) why.push('Changing direction')
  if (f.steps >= 1) why.push('A multi-step ask')
  else if (f.build && !why.length) why.push('An open-ended ask')
  return { hold: p >= weights.threshold, p: Math.round(p * 100) / 100, why, features: f }
}

/** Weights from out/gate.json, when it holds a valid set; otherwise the defaults. */
export function parseWeights(raw: unknown): Weights {
  try {
    const o = typeof raw === 'string' ? JSON.parse(raw) : raw
    if (!o || typeof o !== 'object') return DEFAULT_WEIGHTS
    const w = { ...DEFAULT_WEIGHTS.w }
    for (const k of Object.keys(w) as (keyof GateFeatures)[]) {
      const v = Number((o as any).w?.[k])
      if (Number.isFinite(v)) w[k] = v
    }
    const bias = Number((o as any).bias)
    const threshold = Number((o as any).threshold)
    return {
      bias: Number.isFinite(bias) ? bias : DEFAULT_WEIGHTS.bias,
      threshold: Number.isFinite(threshold) && threshold > 0 && threshold < 1 ? threshold : DEFAULT_WEIGHTS.threshold,
      w,
    }
  } catch {
    return DEFAULT_WEIGHTS
  }
}

// ── Tips beside the hold: a skill to use, and your token situation ───────────────────────────

export type Usage = { contextPercent: number | null; fiveHourPercent: number | null; resetsAt: string | null }

export type SkillTip = { label: string; insert: string | null }

/**
 * The skill cache: a few skills Pompy knows when to suggest. Each is offered only when you have
 * it installed (a slash command by that name), except the built-ins Claude Code always has.
 * Memory concept: procedural memory, know-how recalled when a cue (the trigger) matches.
 */
export const SKILLS: { name: string; builtin?: boolean; when: (f: GateFeatures, u: Usage) => boolean; why: string }[] = [
  { name: 'grill-me', when: f => (f.newTask === 1 || f.shift === 1) && f.build === 1, why: 'plan it first' },
  { name: 'caveman', when: (_, u) => (u.fiveHourPercent ?? 0) >= 80, why: 'shorter replies, fewer tokens' },
  { name: 'compact', builtin: true, when: (f, u) => (u.contextPercent ?? 0) >= 70 && f.shift === 0, why: 'shrink this long chat first' },
  { name: 'clear', builtin: true, when: (f, u) => (u.contextPercent ?? 0) >= 40 && f.shift === 1, why: 'new topic: start with an empty context' },
]

export function skillTips(f: GateFeatures, u: Usage, installed: Set<string>): SkillTip[] {
  return SKILLS.filter(s => (s.builtin || installed.has(s.name)) && s.when(f, u)).map(s => ({
    label: `/${s.name}: ${s.why}`,
    insert: s.builtin ? null : `/${s.name} `,
  }))
}

export function usageLine(u: Usage): string | null {
  const parts: string[] = []
  if (u.fiveHourPercent != null && u.fiveHourPercent >= 80) {
    let when = ''
    if (u.resetsAt) {
      const d = new Date(u.resetsAt)
      if (!Number.isNaN(d.getTime())) when = `, resets ${d.toTimeString().slice(0, 5)}`
    }
    parts.push(`5-hour usage at ${Math.round(u.fiveHourPercent)}%${when}`)
  }
  if (u.contextPercent != null && u.contextPercent >= 70) parts.push(`context ${Math.round(u.contextPercent)}% full`)
  return parts.length ? parts.join(' · ') : null
}
