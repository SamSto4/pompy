import { atom, read, update } from 'claude-code'

import type { Held, Logged, Verdict } from '../types'
import { type Usage, type Weights, DEFAULT_WEIGHTS, decide, parseWeights, skillTips, usageLine } from './gate'
import { type Lens, type RepoFacts, TYPE_LABEL, evaluate, pathsIn, testCommandFrom } from './rubric'
import { make } from './scorer'

// Pompy's notch: a small band above the prompt box, and all of the mod. It shows three things
// about the prompt you are writing: its Prompt Score (rubric.ts: seven weighted checks, out of
// 100), specific things to add, and the end goal to think about. Terminal: as you type; desktop
// (which doesn't share the draft): when you send. Prompts that need work are held at Enter
// (gate.ts decides). "◆ Pompy" opens the Pompy platform (the local web app).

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

// Volt colours: cobalt for the action, lime for "clear", coral for "vague".
const BLUE = '#5b82ff'
const LIME = '#c6f432'
const AMBER = '#ffc24b'
const CORAL = '#ff6369'

// Review at send time is ON unless you turn it off with /pompy-review off. When on, the hold gate
// (gate.ts) decides at Enter whether a task prompt is held for a look first: new tasks, changes of
// direction and vague multi-step asks are; replies, routine commands and small asks never are.
const SKIP_PREFIX = '!!' // start a prompt with !! to send it without review
const RESEND_WINDOW_MS = 10 * 60 * 1000 // sending the same text again goes straight through
export const READY_AT = 70 // readiness at or above this (grade B or A) is never held
// Every scored prompt: time, score, missing checks, folder. Never the text. Each chat writes its
// own key (scoreLog:<chat id>), so two chats sending at once never overwrite each other.
export const LOG_PREFIX = 'scoreLog:'
const LOG_MAX = 500 // per chat
const CHATS_MAX = 120 // chat logs kept; the oldest go first

const verdict = atom({ plugin: 'pompy', key: 'verdict' } as const, null as Verdict | null)
const direction = atom({ plugin: 'pompy', key: 'direction' } as const, null as string | null)
const lastSent = atom({ plugin: 'pompy', key: 'lastSent' } as const, null as Verdict | null)
const held = atom({ plugin: 'pompy', key: 'held' } as const, null as Held | null)
const reviewOn = atom({ plugin: 'pompy', key: 'reviewOn' } as const, false)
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
let lastDraft = '' // the draft last scored (terminal only)
let lastHeld = { text: '', at: 0, p: 0 } // the last prompt held, so sending it again goes through
// Facts about this repo the rubric uses: its test command (read once at session start).
let repo: RepoFacts = {}

/** Readiness colours by grade: A lime, B blue, C amber, D coral. */
const gradeColor = (g: string) => (g === 'A' ? LIME : g === 'B' ? BLUE : g === 'C' ? AMBER : CORAL)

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

// A prompt's role without the snapshot (no Pompy data yet): commands and short replies aren't tasks.
const REPLY = /^(?:y(?:es|ep|eah)?|no(?:pe)?|ok(?:ay)?|sure|thanks?|thank you|go(?: ahead)?|do it|continue|commit|push(?: it)?|lgtm|looks good|perfect|great|nice|cool)\b/i
function roleOf(p: Profile | null, text: string, hasImage: boolean): { role: string; score: number | null } {
  if (p) {
    const r = p.scorer.scoreText(text, false, hasImage)
    return { role: r.role, score: r.score }
  }
  const words = text.trim().split(/\s+/).filter(Boolean).length
  if (text.startsWith('/')) return { role: 'routine', score: null }
  if (words <= 3 || (words <= 8 && REPLY.test(text.trim()))) return { role: 'reply', score: null }
  return { role: 'task', score: null }
}

/** The notch's verdict on a prompt: its role and, for a task, the rubric's readout. The old
 *  7-check score is kept alongside (when the snapshot is loaded) for the panel and its history. */
function judge(p: Profile | null, text: string, hasImage = false, facts: RepoFacts = repo): Verdict {
  const r = roleOf(p, text, hasImage)
  const lens = r.role === 'task' ? evaluate(text, facts) : null
  const adds = r.role === 'task' && p ? missingParts(p, text, hasImage).slice(0, 3) : []
  return { role: r.role, score: r.score, next: adds[0] ?? null, adds, lens }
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
  if (v.role !== 'task' || !v.lens) return
  let cwd = ''
  try {
    cwd = String((await $.session.cwd()) ?? '')
  } catch {}
  const entry: Logged = {
    at: await $.clock.now(),
    s: v.score ?? 0,
    r: v.lens.score,
    t: v.lens.type,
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

// Send a held prompt as you wrote it. A plugin's submit skips this plugin's own prompt.submit
// hook, so it is not held again.
async function sendHeld($: any): Promise<void> {
  const pending = await read($, held)
  if (!pending) return
  await update($, held, () => null)
  const p = profile ?? (await load($))
  await record($, judge(p, pending.text), { p: pending.p, held: true })
  await $.prompt.submit({ text: pending.text })
}

// Put the improved prompt in the box, so you fill its ⟨blanks⟩ and send it yourself.
async function useImproved($: any): Promise<void> {
  const pending = await read($, held)
  if (!pending?.lens.rewrite) return
  try {
    const r = await $.prompt.fill({ text: pending.lens.rewrite, mode: 'replace' })
    if (r?.isFilled) {
      await update($, held, () => null)
      await update($, note, () =>
        pending.lens.blanks ? `Improved prompt is in the box: fill the ${pending.lens.blanks} ⟨blanks⟩, then press Enter.` : 'Improved prompt is in the box.',
      )
      return
    }
  } catch {}
  await update($, note, () => 'Could not put it in the box. Copy it from above.')
}

// Put a suggested skill in front of the held prompt, so it goes with it.
async function useSkill($: any, insert: string): Promise<void> {
  const pending = await read($, held)
  if (!pending) return
  const text = pending.text.startsWith(insert.trim()) ? pending.text : insert + pending.text
  const r = await $.prompt.fill({ text, mode: 'replace' })
  if (r?.isFilled) await update($, held, cur => (cur ? { ...cur, text, backInBox: true } : cur))
}

// The repo's test command, for the rubric's "Verify" line and success check. Read once per chat
// at session start, never while you type. Paths are relative to the chat's folder.
async function loadRepoFacts($: any): Promise<void> {
  const readOr = async (f: string) => {
    try {
      return String(await $.fs.read(f))
    } catch {
      return null
    }
  }
  try {
    const packageJson = await readOr('package.json')
    const pyproject = packageJson ? null : await readOr('pyproject.toml')
    const makefile = packageJson || pyproject ? null : await readOr('Makefile')
    const testCommand = testCommandFrom({ packageJson, pyproject, makefile })
    repo = { testCommand }
  } catch {
    repo = {}
  }
}

// The paths a prompt names that exist in this repo (at most 5 checks, at send only).
async function verifiedPaths($: any, text: string): Promise<Set<string>> {
  const out = new Set<string>()
  for (const path of pathsIn(text).slice(0, 5)) {
    try {
      await $.fs.stat(path)
      out.add(path)
    } catch {}
  }
  return out
}

// Score whatever the box holds now; a no-op when it has not changed (terminal only).
async function scoreDraft($: any, raw: string): Promise<void> {
  const text = raw.trim()
  if (text === lastDraft) return
  lastDraft = text
  const p = profile // never wait on the first load while you type
  if (!p) void load($)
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

// The "◆ Pompy" button: open the Pompy platform (the local web app), starting it if needed.
async function openPressed($: any): Promise<void> {
  await update($, note, () => 'Opening Pompy…')
  const msg = await openApp($)
  await update($, note, () => (msg.startsWith('Pompy is open') ? null : msg))
}

export function notch(on: any): void {
  on('session.start', async ($: any, e: any, next: any) => {
    for (const c of [
      { name: 'pompy', description: 'Open the Pompy platform in your browser (starts it if needed)' },
      { name: 'pompy-web', description: 'Open the Pompy platform in your browser (same as /pompy)' },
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
    void loadRepoFacts($)
    const log = await readLog($)
    await update($, scoreLog, () => log)
    try {
      here = norm(String((await $.session.cwd()) ?? '').split('/').filter(Boolean).pop() ?? '')
    } catch {}
    void load($)
    return next(e)
  })

  on('command.run', { command: 'pompy' }, async ($: any) => ({ text: await openApp($) }))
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
    let facts = repo
    try {
      facts = { ...repo, verified: await verifiedPaths($, text) }
    } catch {}
    const v = judge(p, text, hasImage, facts)
    await update($, lastSent, () => v)
    const now = await $.clock.now()
    const resent = raw === lastHeld.text && now - lastHeld.at < RESEND_WINDOW_MS
    let gate: { p: number; held: boolean } | undefined
    const pass = async () => {
      await record($, v, gate) // only prompts that actually go out are counted
      await update($, held, () => null)
      return next(skip ? { ...e, text } : e)
    }

    // Questions ("how does caching work here?") are never held: they ask, they don't instruct.
    const lens = v.lens
    if (skip || !lens || v.role !== 'task' || lens.type === 'question' || resent || raw.startsWith('/')) {
      if (resent) gate = { p: lastHeld.p, held: true }
      return pass()
    }
    // Review is a setting shared by every chat: read it fresh, so /pompy-review off anywhere wins.
    const stored = await $.store.get('reviewOn')
    const reviewNow = stored !== false
    await update($, reviewOn, () => reviewNow)

    // The gate: this prompt, this chat, and the weights (yours once trained). Fails open. Its
    // "missing" signal is the readiness gap, on the 0 to 7 scale its weights were set for.
    let decision
    try {
      const chat = await chatSoFar($)
      const score7 = Math.round((lens.score * 7) / 100)
      decision = decide({ role: v.role, score: score7, text, turn: chat.turn, lastClaude: chat.lastClaude }, weights)
    } catch {
      return pass()
    }
    gate = { p: decision.p, held: false }
    // A prompt that is already ready (grade B or better) is never held, whatever the situation.
    if (!reviewNow || !decision.hold || lens.score >= READY_AT) return pass()

    const usage = await usageNow($)
    lastHeld = { text: raw, at: now, p: decision.p }
    const pending: Held = {
      text: raw,
      lens,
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
    return {
      drop:
        `Pompy held this prompt. Prompt Score: ${lens.score}/100.` +
        (lens.add.length ? ` Add: ${lens.add.join('; ')}.` : '') +
        (lens.goal.length ? ` End goal: ${lens.goal.join(' ')}` : '') +
        ` Edit it, use the buttons above the box, or press Enter again to send it as it is. /pompy-review off turns this off.`,
    }
  })

  on('ui.render', { component: 'AbovePrompt' }, async ($: any, e: any, next: any) => {
    if (e.props.hasSurvey) return next(e)
    const { Box, Text, Button } = $.ui.resolve(e)
    const hold = await read($, held)
    const v = await read($, verdict)
    const msg = await read($, note)
    const sentV = await read($, lastSent)
    await read($, loadedAt) // redraw once the snapshot loads

    // The row shows exactly three things: the Prompt Score, what to add, and the end goal to
    // think about. The "◆ Pompy" button opens the Pompy platform (the local web app).
    const brand = <Button key="open" label="◆ Pompy" onPress={() => openPressed($)} />
    const scoreLine = (l: Lens, extra?: string) => (
      <Text>
        <Text dimColor>Prompt Score </Text>
        <Text color={gradeColor(l.grade)} bold>
          {l.score}/100 {l.grade}
        </Text>
        <Text dimColor>
          {' '}
          · {TYPE_LABEL[l.type]}
          {extra ? ` · ${extra}` : ''}
        </Text>
      </Text>
    )
    const lists = (l: Lens, listed: boolean) => {
      if (!l.add.length && !l.goal.length) return <Text color={LIME}>Ready to send.</Text>
      const block = (title: string, items: string[], mark: string, color: string) =>
        !items.length ? null : listed ? (
          <Box key={title} flexDirection="column">
            <Text bold>{title}:</Text>
            {items.map(x => (
              <Text key={`${title}-${x}`}>
                {'  '}
                <Text color={color}>{mark}</Text> {x}
              </Text>
            ))}
          </Box>
        ) : (
          <Text key={title}>
            <Text bold>{title}: </Text>
            {items.join(' · ')}
          </Text>
        )
      return (
        <Box flexDirection="column">
          {block('Add', l.add, '+', BLUE)}
          {block('End goal', l.goal, '?', LIME)}
        </Box>
      )
    }

    // A held prompt: the same three things, listed, and the ways on.
    if (hold) {
      const l = hold.lens
      return (
        <Box flexDirection="column" gap={0}>
          <Box flexDirection="row" gap={1}>
            {brand}
            {scoreLine(l, hold.why.length ? `held: ${hold.why.join(', ').toLowerCase()}` : 'held')}
          </Box>
          {lists(l, true)}
          <Box flexDirection="row" gap={1}>
            {l.rewrite ? <Button key="use-improved" label="Use improved" onPress={() => useImproved($)} /> : null}
            <Button key="send-original" label="Send as is" onPress={() => sendHeld($)} />
            <Button key="dismiss" label="Dismiss" onPress={() => update($, held, () => null)} />
            {hold.backInBox ? <Text dimColor>(your prompt is back in the box to edit)</Text> : null}
            {msg ? <Text color={BLUE}>{msg}</Text> : null}
          </Box>
        </Box>
      )
    }

    // While typing (terminal), or for the prompt just sent (desktop, which doesn't share drafts).
    const l = v ? v.lens : sentV?.lens ?? null
    return (
      <Box flexDirection="row" gap={1}>
        {brand}
        {l ? (
          <Box flexDirection="column">
            {scoreLine(l)}
            {lists(l, false)}
          </Box>
        ) : null}
        {msg ? <Text color={BLUE}>{msg}</Text> : null}
      </Box>
    )
  })
}
