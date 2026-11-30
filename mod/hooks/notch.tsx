import { atom, read, update } from 'claude-code'

import type { Busy, Held, Logged, Recall, Verdict } from '../types'
import { type Usage, type Weights, DEFAULT_WEIGHTS, decide, parseWeights, skillTips, usageLine } from './gate'
import { make } from './scorer'

// Pompy's notch: a band above the prompt box. It scores what you type (terminal) or what you
// send (desktop app, which doesn't share the draft), names up to three things to add, and never
// holds a prompt unless you turn review on. Click "Pompy" to open the side panel.

// The Pompy folder on this Mac: $POMPY_HOME, else "Pompy Pattern Recognizer" in your home folder.
// The local app (`pompy serve`) keeps its data file fresh while it runs (every 90 s) and says
// where it is in out/serve.json; `pompy publish` also writes the file.
export const FOLDER = 'Pompy Pattern Recognizer'
let HOME = ''
export async function pompyHome($: any): Promise<string> {
  if (HOME) return HOME
  let h = ''
  try {
    h = String((await $.env.get('POMPY_HOME')) ?? '')
  } catch {}
  if (!h) {
    try {
      const home = String((await $.env.get('HOME')) ?? '')
      if (home) h = `${home}/${FOLDER}`
    } catch {}
  }
  HOME = h
  return h
}
export async function profilePath($: any): Promise<string> {
  return `${await pompyHome($)}/out/dashboard/data.json`
}
async function serveInfoPath($: any): Promise<string> {
  return `${await pompyHome($)}/out/serve.json`
}
// Weights for the hold gate trained on your history (optional; the defaults apply without it).
async function gatePath($: any): Promise<string> {
  return `${await pompyHome($)}/out/gate.json`
}
// Pompy's CLI: `pompy similar` finds past exchanges like a prompt (hybrid search, ~0.3 s).
async function pompyBin($: any): Promise<string> {
  return `${await pompyHome($)}/.venv/bin/pompy`
}
// A task prompt at or under this many checks (4 of 7, 5.7/10) gets "Plan this in Pompy".
export const PLAN_AT_OR_BELOW = 4
export const PANE = 'pompy'
export const TITLE = 'Pompy'

// Volt colours: cobalt for the action, lime for "clear", coral for "vague".
const BLUE = '#5b82ff'
const LIME = '#c6f432'
const CORAL = '#ff6369'

// Review at send time is ON unless you turn it off with /pompy-review off. When on, the hold gate
// (gate.ts) decides at Enter whether a task prompt is held for a look first: new tasks, changes of
// direction and vague multi-step asks are; replies, routine commands and small asks never are.
const SKIP_PREFIX = '!!' // start a prompt with !! to send it without review
const RESEND_WINDOW_MS = 10 * 60 * 1000 // sending the same text again goes straight through
// Every scored prompt: time, score, missing checks, folder. Never the text. Each chat writes its
// own key (scoreLog:<chat id>), so two chats sending at once never overwrite each other.
export const LOG_PREFIX = 'scoreLog:'
const LOG_MAX = 500 // per chat
const CHATS_MAX = 120 // chat logs kept; the oldest go first

const verdict = atom({ plugin: 'pompy', key: 'verdict' } as const, null as Verdict | null)
const direction = atom({ plugin: 'pompy', key: 'direction' } as const, null as string | null)
const busy = atom({ plugin: 'pompy', key: 'busy' } as const, 'idle' as Busy)
const lastSent = atom({ plugin: 'pompy', key: 'lastSent' } as const, null as Verdict | null)
const held = atom({ plugin: 'pompy', key: 'held' } as const, null as Held | null)
const reviewOn = atom({ plugin: 'pompy', key: 'reviewOn' } as const, false)
const recall = atom({ plugin: 'pompy', key: 'recall' } as const, null as Recall | null)
const note = atom({ plugin: 'pompy', key: 'note' } as const, null as string | null)
export const scoreLog = atom({ plugin: 'pompy', key: 'scoreLog' } as const, [] as Logged[])
// Bumped when the snapshot (re)loads, so the band redraws with it.
const loadedAt = atom({ plugin: 'pompy', key: 'loadedAt' } as const, 0)

type Feature = { name: string; label: string; tip: string }
type Profile = {
  /** Task-prompt scores in the snapshot, and when it was made (ms). */
  snap: number[]
  snapAt: number
  scorer: any
  features: Feature[]
  /** Feature names, weakest habit first (lowest share of your task prompts). */
  order: string[]
  share: Record<string, number>
  /** What Pompy knows about you, per project: how often a missed reply's prompt lacked each check. */
  blame: Record<string, Record<string, number>>
  blameAll: Record<string, number>
  /** Each project's goal, from long-term memory (Pompy's consolidated beliefs). */
  goals: Record<string, string>
}

// Project names compare loosely: "my-app", "my_app" and "My App" are the same project.
const norm = (s: string) => String(s ?? '').toLowerCase().replace(/[-_\s]+/g, ' ').trim()
let here = '' // this chat's project (its folder's name), set at session start

let profile: Profile | null = null
let loading: Promise<Profile | null> | null = null
let loadedMtime = -1
let CHECKS = 7 // how many checks the rubric has; read from the snapshot's rules
let lastDraft = '' // the draft last scored (terminal only)
let lastHeld = { text: '', at: 0, p: 0 } // the last prompt held, so sending it again goes through
// The last task prompt you sent, for "Plan this in Pompy". Kept in this module only (gone at the
// next reload), never in the store: Pompy's saved log holds scores, not words.
let lastSentText = ''

/** Your average: every task prompt in the snapshot, plus each one scored here since. The
 *  notch and the panel both use this, so they always agree. */
export function average(snap: number[], snapAt: number, log: Logged[]): { mean: number | null; n: number; fresh: number } {
  const fresh = log.filter(x => x.at > snapAt)
  const all = [...snap, ...fresh.map(x => x.s)]
  return { mean: all.length ? all.reduce((t, x) => t + x, 0) / all.length : null, n: all.length, fresh: fresh.length }
}

/** The Prompt Score: one point per check (7 today), shown on a scale of 10 (5 of 7 is 7.1). */
export const ten = (s: number) => Math.round((s * 100) / CHECKS) / 10
export const tenText = (s: number) => {
  const t = ten(s)
  return Number.isInteger(t) ? String(t) : t.toFixed(1)
}
const colorOf = (s: number) => (s >= 4 ? LIME : s >= 2 ? BLUE : CORAL)

// Read the snapshot, again whenever `pompy publish` rewrites it (keyed on the file's time, as the
// panel does). A missing or broken file just leaves the notch quiet.
function load($: any): Promise<Profile | null> {
  return (loading ??= (async () => {
    try {
      let mtime = 0
      try {
        mtime = Number((await $.fs.stat(await profilePath($))).mtimeMs) || 0
      } catch {}
      if (profile && mtime === loadedMtime) return profile
      const data = JSON.parse(String(await $.fs.read(await profilePath($))))
      const features: Feature[] = data.rules.features
      const share: Record<string, number> = {}
      for (const f of features) share[f.name] = data.score?.features?.[f.name]?.present_pct ?? 0
      const order = features
        .map(f => f.name)
        .sort((a, b) => (a === 'goal' ? -1 : b === 'goal' ? 1 : (share[a] ?? 0) - (share[b] ?? 0)))
      const snap: number[] = (data.prompts ?? [])
        .filter((r: any) => r.k === 'typed' && r.r === 'task' && r.s != null)
        .map((r: any) => r.s)
      CHECKS = features.length || 7
      const blame: Record<string, Record<string, number>> = {}
      const blameAll: Record<string, number> = {}
      for (const r of data.prompts ?? []) {
        if (!r.lk) continue
        const k = norm(r.p)
        ;(blame[k] ??= {})[r.lk] = (blame[k][r.lk] ?? 0) + 1
        blameAll[r.lk] = (blameAll[r.lk] ?? 0) + 1
      }
      const goals: Record<string, string> = {}
      for (const g of data.learned?.patterns ?? []) {
        if (g.kind === 'goal' && typeof g.scope === 'string') goals[norm(g.scope.replace(/^project: /, ''))] = String(g.s)
      }
      profile = {
        snap, snapAt: Date.parse(String(data.meta?.generated_at)) || 0, scorer: make(data.rules),
        features, order, share, blame, blameAll, goals,
      }
      loadedMtime = mtime
      await update($, loadedAt, () => mtime || 1)
      return profile
    } catch {
      return profile
    } finally {
      loading = null
    }
  })())
}

/** Every chat's log, merged and in time order. */
export async function readLog($: any): Promise<Logged[]> {
  const out: Logged[] = []
  try {
    const keys: string[] = await $.store.keys()
    for (const k of keys.filter(k => k.startsWith(LOG_PREFIX))) {
      const v = await $.store.get(k)
      if (Array.isArray(v)) out.push(...(v as Logged[]))
    }
  } catch {}
  return out.sort((a, b) => a.at - b.at)
}

// The checks a prompt is missing, most useful first: what made YOUR replies miss in this project,
// then anywhere, then your weakest habit. That is Pompy's memory of you, applied to this draft.
function missingParts(p: Profile, text: string, hasImage = false): { name: string; label: string; tip: string }[] {
  const missing = new Set<string>(p.scorer.scoreText(text, false, hasImage).missing)
  const local = p.blame[here] ?? {}
  const rank = (n: string) => (n === 'goal' ? 1e6 : (local[n] ?? 0) * 1000 + (p.blameAll[n] ?? 0))
  return [...p.order]
    .sort((a, b) => rank(b) - rank(a) || p.order.indexOf(a) - p.order.indexOf(b))
    .filter(n => missing.has(n))
    .map(n => p.features.find(f => f.name === n))
    .filter((f): f is Feature => !!f)
    .map(f => ({ name: f.name, label: f.label.replace(/-/g, ' '), tip: f.tip }))
}

function judge(p: Profile, text: string, hasImage = false): Verdict {
  const r = p.scorer.scoreText(text, false, hasImage)
  const adds = r.role === 'task' ? missingParts(p, text, hasImage).slice(0, 3) : []
  return { role: r.role, score: r.score, next: adds[0] ?? null, adds, hint: adds[0] ? hintFor(p, adds[0]) : null }
}

// One line on why the first thing to add matters for you, from your own history.
function hintFor(p: Profile, a: { name: string; label: string; tip: string }): string {
  const local = (p.blame[here] ?? {})[a.name] ?? 0
  const all = p.blameAll[a.name] ?? 0
  const what = a.label.toLowerCase()
  if (local >= 2) return `In this project, ${local} of Claude's misses came after prompts without ${what}. ${a.tip}`
  if (all >= 3) return `${all} of Claude's misses came after your prompts left out ${what}. ${a.tip}`
  return a.tip
}

// ── The hold gate's inputs: its weights, your installed skills, this chat, your usage ──────

let weights: Weights = DEFAULT_WEIGHTS
let installed = new Set<string>()

async function loadWeights($: any): Promise<void> {
  try {
    weights = parseWeights(String(await $.fs.read(await gatePath($))))
  } catch {
    weights = DEFAULT_WEIGHTS
  }
}

async function loadInstalled($: any): Promise<void> {
  try {
    const list = await $.command.list()
    installed = new Set((list ?? []).map((c: any) => String(c?.name ?? '').replace(/^\//, '')))
  } catch {}
}

// This chat so far: how many prompts you already sent, and the last thing Claude wrote.
async function chatSoFar($: any): Promise<{ turn: number; lastClaude: string }> {
  try {
    const msgs = await $.session.messages({ last: 80 })
    if (!Array.isArray(msgs)) return { turn: 1, lastClaude: '' }
    const turn = msgs.filter((m: any) => m.role === 'user' && String(m.text ?? '').trim() && !(m.toolResults ?? []).length).length
    const lastClaude = [...msgs].reverse().find((m: any) => m.role === 'assistant' && String(m.text ?? '').trim())
    return { turn, lastClaude: String(lastClaude?.text ?? '') }
  } catch {
    return { turn: 1, lastClaude: '' } // unknown: treat it as mid-chat, so it never counts as new
  }
}

async function usageNow($: any): Promise<Usage> {
  try {
    const u = await $.session.usage()
    const five = (u?.rateLimits ?? []).find((r: any) => r.kind === 'five_hour')
    return {
      contextPercent: typeof u?.context?.percent === 'number' ? u.context.percent : null,
      fiveHourPercent: five ? Number(five.percentUsed) : null,
      resetsAt: five?.resetsAt ?? null,
    }
  } catch {
    return { contextPercent: null, fiveHourPercent: null, resetsAt: null }
  }
}

async function directionKey($: any): Promise<string> {
  return `direction:${await $.session.cwd()}`
}

// Every scored prompt goes in the log the side panel reads: when, the score, what it lacked,
// the folder. Never the prompt's words.
async function record($: any, v: Verdict, gate?: { p: number; held: boolean }): Promise<void> {
  if (v.role !== 'task' || v.score == null) return
  let cwd = ''
  try {
    cwd = String((await $.session.cwd()) ?? '')
  } catch {}
  const entry: Logged = {
    at: await $.clock.now(),
    s: v.score,
    missing: v.adds.map(a => a.name),
    project: cwd.split('/').filter(Boolean).pop() ?? '',
    ...(gate ? { g: gate.p, h: gate.held ? 1 : 0 } : {}),
  }
  let sid = 'chat'
  try {
    sid = String((await $.session.id()) ?? 'chat')
  } catch {}
  const key = LOG_PREFIX + sid
  let mine: Logged[] = []
  try {
    const s = await $.store.get(key)
    if (Array.isArray(s)) mine = s as Logged[]
  } catch {}
  mine = [...mine, entry].slice(-LOG_MAX)
  try {
    await $.store.set(key, mine)
  } catch {}
  const all = await readLog($)
  await update($, scoreLog, () => all)
  void prune($)
}

// Keep the newest CHATS_MAX chat logs.
async function prune($: any): Promise<void> {
  try {
    const keys: string[] = (await $.store.keys()).filter((k: string) => k.startsWith(LOG_PREFIX))
    if (keys.length <= CHATS_MAX) return
    const last: [string, number][] = []
    for (const k of keys) {
      const v = await $.store.get(k)
      last.push([k, Array.isArray(v) && v.length ? Number((v[v.length - 1] as Logged).at) : 0])
    }
    last.sort((a, b) => a[1] - b[1])
    for (const [k] of last.slice(0, keys.length - CHATS_MAX)) await $.store.delete(k)
  } catch {}
}

// On request only: a small model rewrites the prompt with what it is missing and the project's
// own notes. Never on the hot path: Pompy scores without a model.
async function improveText($: any, text: string): Promise<string | null> {
  const p = profile ?? (await load($))
  let projectNotes = ''
  try {
    projectNotes = String(await $.fs.read('CLAUDE.md')).slice(0, 2500)
  } catch {}
  const goal = await read($, direction)
  const tips = p ? missingParts(p, text).map(f => `- ${f.label}: ${f.tip}`) : []
  const r = await $.model.complete({
    model: 'haiku',
    maxTokens: 700,
    system:
      "You sharpen a developer's prompt to a coding agent before they send it. Keep their voice, " +
      'intent and language; keep it short (add at most two or three sentences). Add only what ' +
      'the parts below call for and what the project notes make obvious; where only the author ' +
      'knows a detail, write a short [placeholder]. Never invent files, errors or requirements. ' +
      'Reply with the rewritten prompt alone, no preamble or quotes.',
    prompt: [
      goal ? `Where the project is heading: ${goal}` : '',
      projectNotes ? `Project notes (CLAUDE.md):\n${projectNotes}` : '',
      tips.length ? `Parts this prompt is missing:\n${tips.join('\n')}` : '',
      `The prompt:\n${text}`,
    ]
      .filter(Boolean)
      .join('\n\n'),
  })
  return r.isAnswered && r.text.trim() ? r.text.trim() : null
}

async function improveHeld($: any): Promise<void> {
  const pending = await read($, held)
  if (!pending) return
  await update($, busy, () => 'improving' as Busy)
  try {
    const better = await improveText($, pending.text)
    if (better) {
      const p = profile ?? (await load($))
      const score = p ? p.scorer.scoreText(better, false, false).score : null
      await update($, held, cur => (cur ? { ...cur, improved: better, improvedScore: score } : cur))
    } else {
      await update($, note, () => 'Pompy could not improve that one.')
    }
  } finally {
    await update($, busy, () => 'idle' as Busy)
  }
}

// Send a held prompt (as written, or improved). A plugin's submit skips this plugin's own
// prompt.submit hook, so it is not held again.
async function sendHeld($: any, which: 'original' | 'improved'): Promise<void> {
  const pending = await read($, held)
  if (!pending) return
  const text = which === 'improved' && pending.improved ? pending.improved : pending.text
  await update($, held, () => null)
  const p = profile ?? (await load($))
  if (p) await record($, judge(p, text), { p: pending.p, held: true }) // the score of what was actually sent
  await $.prompt.submit({ text })
}

// Put a suggested skill in front of the held prompt, so it goes with it.
async function useSkill($: any, insert: string): Promise<void> {
  const pending = await read($, held)
  if (!pending) return
  const text = pending.text.startsWith(insert.trim()) ? pending.text : insert + pending.text
  const r = await $.prompt.fill({ text, mode: 'replace' })
  if (r?.isFilled) await update($, held, cur => (cur ? { ...cur, text, backInBox: true } : cur))
}

// Episodic recall, after a prompt is sent: what happened with past prompts like it. Runs in the
// background and never holds anything; any failure just leaves the line out.
async function recallFor($: any, text: string): Promise<void> {
  await update($, recall, () => null)
  try {
    const where: string[] = []
    try {
      const cwd = await $.session.cwd()
      if (cwd) where.push('--cwd', String(cwd))
    } catch {}
    try {
      const id = await $.session.id()
      if (id) where.push('--session', String(id))
    } catch {}
    const r = await $.process.run([await pompyBin($), 'similar', '--json', '--limit', '5', ...where], {
      stdin: text,
      timeoutMs: 15000,
    })
    if (r.exitCode !== 0) return
    const data = JSON.parse(r.stdout)
    if (!data.count && !data.pattern && !data.advice && !data.project) return
    const example = data.hits.find((h: any) => h.friction.length) ?? null
    await update($, recall, () => ({
      count: data.count,
      wentWrong: data.went_wrong,
      lesson: data.lesson,
      learned: data.pattern
        ? { statement: String(data.pattern.statement), confidence: Number(data.pattern.confidence) }
        : null,
      advice: data.advice ? String(data.advice.text) : null,
      project: data.project ? String(data.project.text) : null,
      example: example ? { prompt: String(example.prompt).slice(0, 90), outcome: example.outcome } : null,
    }))
  } catch {}
}

// Score whatever the box holds now; a no-op when it has not changed (terminal only).
async function scoreDraft($: any, raw: string): Promise<void> {
  const text = raw.trim()
  if (text === lastDraft) return
  lastDraft = text
  const p = profile // never wait on the first load while you type
  if (!p) {
    void load($)
    return
  }
  const v = text ? judge(p, text) : null
  await update($, verdict, () => v)
}

// ── The local app (`pompy serve`) ──────────────────────────────────────────

/** The running app's address, or null when it isn't running (or isn't Pompy). */
export async function appUrl($: any): Promise<string | null> {
  try {
    const url = String(JSON.parse(String(await $.fs.read(await serveInfoPath($)))).url ?? '')
    if (!/^http:\/\/127\.0\.0\.1:\d+\/$/.test(url)) return null
    const r = await $.http.fetch(url + 'api/ping')
    return r.ok && /"pompy"/.test(String(r.body ?? '')) ? url : null
  } catch {
    return null
  }
}

/** The app's address, starting it in the background first if it isn't running. */
export async function ensureApp($: any): Promise<string | null> {
  const now = await appUrl($)
  if (now) return now
  try {
    // nohup + &: the app outlives this call; its output goes nowhere, so the call returns at once.
    const home = await pompyHome($)
    await $.process.run(['/bin/sh', '-c', 'nohup "$0" serve --no-open >/dev/null 2>&1 &', await pompyBin($)], {
      ...(home ? { cwd: home } : {}),
      timeoutMs: 5000,
    })
  } catch {
    return null
  }
  for (let i = 0; i < 20; i++) {
    await $.clock.sleep(500)
    const url = await appUrl($)
    if (url) return url
  }
  return null
}

/** Open the app in the browser, at a page (`#write`) if asked. Says what happened. */
export async function openApp($: any, page = ''): Promise<string> {
  const url = await ensureApp($)
  if (!url) return 'Pompy could not start. In the Pompy folder, run: .venv/bin/pompy serve'
  try {
    await $.process.run(['/usr/bin/open', url + page], { timeoutMs: 5000 })
  } catch {}
  return `Pompy is open at ${url}${page}`
}

/** Hand a prompt to the app's Better prompt (read once, then deleted) and open it there. */
export async function planInPompy($: any, text: string): Promise<string> {
  if (!text.trim()) return 'Nothing to plan yet.'
  try {
    const r = await $.process.run([await pompyBin($), 'draft'], { stdin: text, timeoutMs: 10000 })
    if (r.exitCode !== 0) return 'Pompy could not take the prompt.'
  } catch {
    return 'Pompy could not take the prompt.'
  }
  return openApp($, '#write')
}

async function planPressed($: any, text: string): Promise<void> {
  await update($, note, () => 'Opening Pompy…')
  const msg = await planInPompy($, text)
  await update($, note, () => (msg.startsWith('Pompy is open') ? 'Opened in Pompy.' : msg))
}

export async function openPanel($: any): Promise<string> {
  const r = await $.ui.open({ id: PANE, title: TITLE, focus: true })
  return r.isPlaced ? 'Pompy opened beside the chat.' : 'Pompy will open beside the chat when there is room.'
}

export function notch(on: any): void {
  on('session.start', async ($: any, e: any, next: any) => {
    for (const c of [
      { name: 'pompy', description: 'Open Pompy beside the chat: your Prompt Score and profile' },
      { name: 'pompy-dashboard', description: 'Open Pompy beside the chat (same as /pompy)' },
      { name: 'pompy-web', description: 'Open the full Pompy app in your browser (starts it if needed)' },
      { name: 'pompy-feedback', description: 'Leave a note about Pompy; the app and Claude can read it later' },
      { name: 'pompy-direction', description: 'Tell Pompy where this project is heading (empty clears it)' },
      { name: 'pompy-review', description: 'Hold prompts that need work for a look before they send: on (default) or off' },
    ]) {
      try {
        await $.command.register(c)
      } catch {}
    }
    const saved = await $.store.get(await directionKey($))
    await update($, direction, () => (typeof saved === 'string' ? saved : null))
    const review = await $.store.get('reviewOn')
    await update($, reviewOn, () => review !== false)
    void loadWeights($)
    void loadInstalled($)
    const log = await readLog($)
    await update($, scoreLog, () => log)
    try {
      here = norm(String((await $.session.cwd()) ?? '').split('/').filter(Boolean).pop() ?? '')
    } catch {}
    void load($)
    // Unasked, a surface seats the panel only where there is room for it beside the chat.
    void $.ui.open({ id: PANE, title: TITLE })
    return next(e)
  })

  on('command.run', { command: 'pompy' }, async ($: any) => ({ text: await openPanel($) }))
  on('command.run', { command: 'pompy-web' }, async ($: any) => ({ text: await openApp($) }))

  on('command.run', { command: 'pompy-feedback' }, async ($: any, e: any) => {
    const text = String(e.args ?? '').trim()
    if (!text) return { text: 'Add your note after the command: /pompy-feedback the score feels too strict' }
    try {
      const r = await $.process.run([await pompyBin($), 'feedback', '--add', '-', '--where', here || 'mod'], {
        stdin: text,
        timeoutMs: 10000,
      })
      if (r.exitCode === 0) return { text: 'Feedback saved on this Mac. Thanks. (Read it with pompy feedback.)' }
    } catch {}
    return { text: 'Pompy could not save that note. Is the Pompy folder still where it was?' }
  })

  on('command.run', { command: 'pompy-direction' }, async ($: any, e: any) => {
    const goal = e.args.trim()
    const k = await directionKey($)
    if (goal) await $.store.set(k, goal)
    else await $.store.delete(k)
    await update($, direction, () => goal || null)
    return { text: goal ? `Pompy will steer toward: ${goal}` : 'Pompy direction cleared.' }
  })

  on('command.run', { command: 'pompy-review' }, async ($: any, e: any) => {
    const arg = e.args.trim().toLowerCase()
    const ON = ['on', 'yes', 'true', 'start', 'enable']
    const OFF = ['off', 'no', 'false', 'stop', 'disable']
    if (arg && !ON.includes(arg) && !OFF.includes(arg)) {
      return { text: 'Use /pompy-review on or /pompy-review off. Nothing changed.' }
    }
    const on_ = arg === '' ? !(await read($, reviewOn)) : ON.includes(arg)
    await $.store.set('reviewOn', on_)
    await update($, reviewOn, () => on_)
    return {
      text: on_
        ? `Pompy will hold prompts that need work (a new task, a change of direction, a vague multi-step ask) for a quick look. Replies like "yes", commands like "commit" and small asks are never held; start a prompt with ${SKIP_PREFIX} to skip, or /pompy-review off to stop.`
        : 'Pompy will never hold your prompts. It still scores each one as you send it.',
    }
  })

  // Score the draft as you type: prompt.edit fires for each edit in the box, prompt.change for
  // a recalled or filled draft. Where a surface raises neither, the score comes at send.
  on('prompt.edit', async ($: any, e: any, next: any) => {
    const r = await next(e)
    void scoreDraft($, String(r?.text ?? '')) // never hold the keystroke
    return r
  })
  on('prompt.change', async ($: any, e: any, next: any) => {
    await scoreDraft($, e.text)
    return next(e)
  })

  // At send: score it, log it, show it. It goes through untouched unless review is on.
  on('prompt.submit', async ($: any, e: any, next: any) => {
    const raw = e.text.trim()
    const mine = !e.origin || e.origin.kind === 'composer' || e.origin.kind === 'bridge'
    lastDraft = ''
    await update($, verdict, () => null)
    await update($, note, () => null)
    if (!mine || !raw || e.command) return next(e)

    // !! skips the hold only: the prompt is still scored and counted.
    const skip = raw.startsWith(SKIP_PREFIX)
    const text = skip ? raw.slice(SKIP_PREFIX.length).trimStart() : raw
    const hasImage = (e.attachments ?? []).some((x: any) => x && x.type === 'image')
    const p = await load($) // cheap when the snapshot hasn't changed
    const v = p ? judge(p, text, hasImage) : null
    if (v) await update($, lastSent, () => v)
    if (v && v.role === 'task') lastSentText = text
    if (v && v.role === 'task' && !text.startsWith('/')) void recallFor($, text)
    const now = await $.clock.now()
    const resent = raw === lastHeld.text && now - lastHeld.at < RESEND_WINDOW_MS
    let gate: { p: number; held: boolean } | undefined
    const pass = async () => {
      if (v) await record($, v, gate) // only prompts that actually go out are counted
      await update($, held, () => null)
      return next(skip ? { ...e, text } : e)
    }

    if (skip || !p || !v || v.role !== 'task' || v.score == null || resent || raw.startsWith('/')) {
      if (resent && v) gate = { p: lastHeld.p, held: true }
      return pass()
    }
    // Review is a setting shared by every chat: read it fresh, so /pompy-review off anywhere wins.
    const stored = await $.store.get('reviewOn')
    const reviewNow = stored !== false
    await update($, reviewOn, () => reviewNow)

    // The gate: this prompt, this chat, and the weights (yours once trained). Fails open.
    let decision
    try {
      const chat = await chatSoFar($)
      decision = decide({ role: v.role, score: v.score, text, turn: chat.turn, lastClaude: chat.lastClaude }, weights)
    } catch {
      return pass()
    }
    gate = { p: decision.p, held: false }
    if (!reviewNow || !decision.hold) return pass()

    const usage = await usageNow($)
    lastHeld = { text: raw, at: now, p: decision.p }
    const pending: Held = {
      text: raw,
      score: v.score ?? 0,
      tips: missingParts(p, raw, hasImage).slice(0, 3),
      improved: null,
      improvedScore: null,
      backInBox: false,
      why: decision.why,
      p: decision.p,
      skills: skillTips(decision.features, usage, installed),
      usage: usageLine(usage),
    }
    await update($, held, () => pending)
    void (async () => {
      try {
        await $.clock.sleep(150)
        const r = await $.prompt.fill({ text: raw, mode: 'replace' })
        if (r.isFilled) await update($, held, cur => (cur ? { ...cur, backInBox: true } : cur))
      } catch {}
    })()
    const adds = pending.tips.map(t => t.label.toLowerCase())
    return {
      drop:
        `Pompy held this prompt (${tenText(pending.score)}/10)` +
        (pending.why.length ? `. ${pending.why.join(', ')}` : '') +
        (adds.length ? `. Before sending it, add: ${adds.join(', ')}.` : '.') +
        ` Edit it, use the buttons above the box, or press Enter again to send it as it is. /pompy-review off turns this off.`,
    }
  })

  on('ui.render', { component: 'AbovePrompt' }, async ($: any, e: any, next: any) => {
    if (e.props.hasSurvey) return next(e)
    const { Box, Text, Button } = $.ui.resolve(e)
    const hold = await read($, held)
    const v = await read($, verdict)
    const goal = await read($, direction)
    const state = await read($, busy)
    const msg = await read($, note)
    const sentV = await read($, lastSent)
    const rec = await read($, recall)
    const log = await read($, scoreLog)
    await read($, loadedAt) // redraw once the snapshot loads
    const p = profile

    // The score: a 10-cell bar and the number, coloured by how clear it is.
    const score = (s: number) => {
      const cells = Math.round(ten(s))
      const c = colorOf(s)
      return (
        <Text>
          <Text color={c} bold>
            {'▰'.repeat(cells)}
          </Text>
          <Text dimColor>{'▱'.repeat(10 - cells)} </Text>
          <Text color={c} bold>
            {tenText(s)}/10
          </Text>
        </Text>
      )
    }
    const adds = (list: { label: string }[]) =>
      list.length ? (
        <Text>
          <Text dimColor> Add: </Text>
          {list.map((a, i) => (
            <Text key={a.label}>
              {i ? <Text dimColor> · </Text> : null}
              <Text color={BLUE}>+{a.label.toLowerCase()}</Text>
            </Text>
          ))}
        </Text>
      ) : (
        <Text color={LIME}> Clear and complete.</Text>
      )
    // Your running average from the log (all prompts scored here), for the notch's right end.
    const avg = p ? average(p.snap, p.snapAt, log).mean : null

    const brand = <Button key="open" label="◆ Pompy" onPress={() => openPanel($)} />

    // A held prompt (review on): what to add, a better version on request, and the way to send.
    if (hold) {
      return (
        <Box flexDirection="column" gap={0}>
          <Box flexDirection="row" gap={1}>
            {brand}
            <Text dimColor>Before sending this{hold.why.length ? ` (${hold.why.join(', ').toLowerCase()})` : ''}:</Text>
            {score(hold.score)}
          </Box>
          {hold.tips.map(t => (
            <Text key={t.label}>
              {'  '}
              <Text color={BLUE}>+</Text> Add <Text bold>{t.label.toLowerCase()}</Text>
              <Text dimColor>: {t.tip}</Text>
            </Text>
          ))}
          {hold.skills.map(k => (
            <Box key={k.label} flexDirection="row" gap={1}>
              <Text>
                {'  '}
                <Text color={LIME}>◆</Text> Try <Text bold>{k.label}</Text>
              </Text>
              {k.insert ? <Button key={`skill-${k.label}`} label="Add it" onPress={() => useSkill($, k.insert as string)} /> : null}
            </Box>
          ))}
          {hold.usage ? (
            <Text>
              {'  '}
              <Text color={CORAL}>◆</Text> <Text dimColor>Tokens: {hold.usage}</Text>
            </Text>
          ) : null}
          {hold.improved ? (
            <Box flexDirection="column">
              <Text>
                {'  '}
                <Text color={LIME} bold>
                  Better
                </Text>
                {hold.improvedScore != null ? <Text dimColor> ({tenText(hold.improvedScore)}/10)</Text> : null}
                <Text dimColor>:</Text>
              </Text>
              <Text>
                {'  '}
                {hold.improved}
              </Text>
            </Box>
          ) : null}
          <Box flexDirection="row" gap={1}>
            <Text> </Text>
            {state === 'improving' ? (
              <Text dimColor>Improving…</Text>
            ) : hold.improved ? (
              <Button key="send-better" label="Send improved" onPress={() => sendHeld($, 'improved')} />
            ) : (
              <Button key="improve" label="Improve" onPress={() => improveHeld($)} />
            )}
            <Button key="send-original" label="Send as is" onPress={() => sendHeld($, 'original')} />
            <Button key="dismiss" label="Dismiss" onPress={() => update($, held, () => null)} />
            {hold.backInBox ? <Text dimColor>(your prompt is back in the box to edit)</Text> : null}
            {msg ? <Text color={BLUE}>{msg}</Text> : null}
          </Box>
        </Box>
      )
    }

    let body
    if (v && v.role === 'task' && v.score != null) {
      // Typing: the live score, what to add, and why it matters for you.
      const projectGoal = !goal && p ? p.goals[here] : null
      body = (
        <Box flexDirection="column">
          <Text>
            {score(v.score)}
            {adds(v.adds)}
          </Text>
          {v.score <= PLAN_AT_OR_BELOW && lastDraft ? (
            <Box flexDirection="row" gap={1}>
              <Button key="plan" label="Plan this in Pompy" onPress={() => planPressed($, lastDraft)} />
            </Box>
          ) : null}
          {v.hint ? (
            <Text>
              <Text color={BLUE} bold>
                For you:{' '}
              </Text>
              <Text dimColor>{v.hint}</Text>
            </Text>
          ) : null}
          {projectGoal ? <Text dimColor>This project: {projectGoal.length > 110 ? projectGoal.slice(0, 109) + '…' : projectGoal}</Text> : null}
        </Box>
      )
    } else if (v) {
      body = <Text dimColor>A {v.role}, so no score. Send away.</Text>
    } else if (sentV && sentV.role === 'task' && sentV.score != null) {
      body = (
        <Box flexDirection="column">
          <Text>
            <Text dimColor>Last prompt </Text>
            {score(sentV.score)}
            {sentV.adds.length ? (
              <Text>
                <Text dimColor>. Next time add: </Text>
                <Text color={BLUE}>{sentV.adds.map(a => a.label.toLowerCase()).join(', ')}</Text>
              </Text>
            ) : (
              <Text color={LIME}>. Clear and complete.</Text>
            )}
            {avg != null ? <Text dimColor> · your average {tenText(avg)}/10</Text> : null}
          </Text>
          {sentV.score <= PLAN_AT_OR_BELOW && lastSentText ? (
            <Box flexDirection="row" gap={1}>
              <Button key="plan" label="Plan this in Pompy" onPress={() => planPressed($, lastSentText)} />
              <Text dimColor>opens it in Better prompt, to rework before you ask again</Text>
            </Box>
          ) : null}
          {rec && rec.count ? (
            <Text>
              <Text dimColor>Like this before: </Text>
              {rec.wentWrong ? (
                <Text color={CORAL}>
                  {rec.wentWrong} of {rec.count} went wrong.
                </Text>
              ) : (
                <Text color={LIME}>{rec.count} similar, all went fine.</Text>
              )}
              {rec.lesson && !rec.learned && !rec.advice ? <Text> {rec.lesson}</Text> : null}
            </Text>
          ) : null}
          {rec && rec.project ? <Text dimColor>{rec.project}</Text> : null}
          {rec && rec.advice && !rec.learned ? (
            <Text>
              <Text color={BLUE} bold>
                Next time:{' '}
              </Text>
              <Text>{rec.advice}</Text>
            </Text>
          ) : null}
          {rec && rec.learned ? (
            <Text>
              <Text color={BLUE} bold>
                Pompy has learned:{' '}
              </Text>
              <Text>{rec.learned.statement}</Text>
              <Text dimColor> ({Math.round(rec.learned.confidence * 100)}% sure)</Text>
            </Text>
          ) : null}
          {rec && rec.example ? (
            <Text dimColor>
              {'  '}e.g. "{rec.example.prompt}" → {rec.example.outcome}
            </Text>
          ) : null}
        </Box>
      )
    } else if (goal) {
      body = (
        <Text>
          <Text dimColor>Heading: </Text>
          <Text color={BLUE}>{goal}</Text>
        </Text>
      )
    } else if (p) {
      const weakest = p.features.find(f => f.name === p.order.find(n => n !== 'goal'))
      body = weakest ? (
        <Text dimColor>
          Weakest habit: {weakest.label.replace(/-/g, ' ').toLowerCase()}, in {Math.round(p.share[weakest.name] ?? 0)}% of
          your prompts. {weakest.tip}
        </Text>
      ) : null
    } else {
      body = <Text dimColor>No Pompy data yet. Type /pompy-web to start the Pompy app.</Text>
    }

    return (
      <Box flexDirection="row" gap={1}>
        {brand}
        {body}
        {msg ? <Text color={BLUE}>{msg}</Text> : null}
      </Box>
    )
  })
}
