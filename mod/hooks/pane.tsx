import { atom, read, update } from 'claude-code'

import type { Filter, Logged, Tab } from '../types'
import { average, profilePath, openApp, openPanel, readLog, ten, tenText } from './notch'
import { make } from './scorer'

// Pompy, in a pane beside the chat. It reads the bundle `pompy publish` writes on this Mac and
// the notch's own score log, nothing else: no network, no model calls. My profile comes first
// and updates after every prompt you send; the rest mirrors the web dashboard.

const PANE = 'pompy' // the same id the notch opens
const PAGE = 12 // prompts per page
const RECENT = 6 // latest prompts on the Overview

const TABS: { id: Tab; label: string }[] = [
  { id: 'profile', label: 'My profile' },
  { id: 'overview', label: 'Overview' },
  { id: 'ask', label: 'Better prompt' },
  { id: 'prompts', label: 'Prompts' },
  { id: 'habits', label: 'Habits' },
  { id: 'memory', label: 'Memory' },
]

const VERDICT: Record<string, string> = {
  useful: 'Useful',
  'moved on': 'Moved on',
  unclear: 'Claude had to ask',
  missed: 'Missed',
  'no reaction': 'No reaction',
}
const ORDER = ['useful', 'moved on', 'unclear', 'missed', 'no reaction']

const tab = atom({ plugin: 'pompy', key: 'tab' } as const, 'profile' as Tab)
const page = atom({ plugin: 'pompy', key: 'page' } as const, 0)
const query = atom({ plugin: 'pompy', key: 'query' } as const, '')
const filter = atom({ plugin: 'pompy', key: 'filter' } as const, 'all' as Filter)
const open = atom({ plugin: 'pompy', key: 'open' } as const, null as string | null)
const scoreLog = atom({ plugin: 'pompy', key: 'scoreLog' } as const, [] as Logged[])
const draft = atom({ plugin: 'pompy', key: 'draft' } as const, '')

// The bundle, parsed once per `pompy publish` (keyed by the file's time). A module variable,
// so a reload just reads the file again.
type Bundle = { data: any; scorer: any; mtime: number }
let cache: Bundle | null = null

async function load($: any): Promise<Bundle | null> {
  try {
    const { mtimeMs } = await $.fs.stat(await profilePath($))
    if (cache && cache.mtime === mtimeMs) return cache
    const data = JSON.parse(String(await $.fs.read(await profilePath($))))
    cache = { data, scorer: make(data.rules), mtime: mtimeMs }
    return cache
  } catch {
    return null
  }
}

const isBad = (r: any) => r.v === 'unclear' || r.v === 'missed'
const judged = (rows: any[]) => rows.filter(r => r.v && r.v !== 'no reaction')
const pctBad = (rows: any[]) => {
  const j = judged(rows)
  return j.length ? Math.round((100 * j.filter(isBad).length) / j.length) : 0
}
const lacked = (r: any): string | null => {
  const m = r.c && /never said (.*)\.$/.exec(String(r.c[1] ?? ''))
  return m ? m[1] : null
}
function top(xs: (string | null)[]): [string, number] | null {
  const n = new Map<string, number>()
  for (const x of xs) if (x) n.set(x, (n.get(x) ?? 0) + 1)
  return [...n].sort((a, b) => b[1] - a[1])[0] ?? null
}
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const niceDate = (iso: string) => {
  const [, m, d] = iso.split('-').map(Number)
  return `${d} ${MON[(m ?? 1) - 1]}`
}
const clip = (s: string, n: number) => {
  const one = String(s ?? '').replace(/\s+/g, ' ').trim()
  return one.length > n ? one.slice(0, n - 1) + '…' : one
}
// Task prompts from the last `days` days of the bundle.
function recentDays(rows: any[], today: string, days: number) {
  const end = Date.parse(today + 'T00:00:00Z')
  return rows.filter(r => end - Date.parse(r.d + 'T00:00:00Z') < days * 86400000)
}

export function pane(on: any): void {
  on('command.run', { command: 'pompy-dashboard' }, async ($: any) => ({ text: await openPanel($) }))

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($: any, e: any) => {
    const { Box, Text, Button, Input, Progress } = $.ui.resolve(e)
    const b = await load($)
    const cols = Math.max(30, e.props.bodyColumns ?? 60)

    if (!b) {
      return (
        <Box flexDirection="column">
          <Text bold>Pompy</Text>
          <Text dimColor>No Pompy data yet. Type /pompy-web to start the Pompy app, then reopen with /pompy.</Text>
        </Box>
      )
    }

    const D = b.data
    const tasks: any[] = D.prompts.filter((r: any) => r.v)

    // The small form on the desktop app: one glance, no clicks.
    // The saved log holds every chat's scores; this chat's atom redraws the panel when it grows.
    // Every chat's log, read fresh; this chat's atom redraws the panel when it grows.
    await read($, scoreLog)
    const log: Logged[] = await readLog($)
    let nowMs = log.length ? log[log.length - 1]!.at : 0
    try {
      nowMs = await $.clock.now()
    } catch {}
    if (e.props.placement === 'widget') {
      const last = log[log.length - 1]
      return (
        <Box flexDirection="column">
          <Text bold>Pompy</Text>
          <Text>{last ? `Last prompt ${tenText(last.s)}/10` : 'Prompt Score ready'}</Text>
        </Box>
      )
    }

    const current = await read($, tab)
    const openId = await read($, open)
    const head = (
      <Box flexDirection="column" marginBottom={1}>
        <Text>
          <Text bold>Pompy</Text>
          <Text dimColor>
            {'  '}
            {D.meta.prompts} prompts · snapshot {niceDate(String(D.meta.generated_at).slice(0, 10))}
          </Text>
        </Text>
        <Box flexDirection="row" flexWrap="wrap" gap={1}>
          {TABS.map(t => (
            <Button
              key={`tab-${t.id}`}
              label={t.id === current ? `[${t.label}]` : t.label}
              onPress={() => update($, tab, () => t.id)}
            />
          ))}
        </Box>
      </Box>
    )

    let body: any
    if (current === 'profile') body = profileView()
    else if (current === 'ask') body = await askView()
    else if (current === 'prompts') body = await promptsView()
    else if (current === 'habits') body = habitsView()
    else if (current === 'memory') body = memoryView()
    else body = await overviewView()

    return (
      <Box flexDirection="column">
        {head}
        {body}
      </Box>
    )

    // ── My profile: your Prompt Score, live ───────────────────────────────────
    // The snapshot's task prompts plus every prompt the notch scored since, so the average
    // and the latest score move after each prompt you send.
    function profileView() {
      const snapAt = Date.parse(String(D.meta.generated_at))
      const snap: number[] = D.prompts.filter((r: any) => r.k === 'typed' && r.r === 'task' && r.s != null).map((r: any) => r.s)
      const avgAll = average(snap, snapAt || 0, log)
      const mean = avgAll.mean
      const all = { length: avgAll.n }
      const fresh = { length: avgAll.fresh }
      // Today: since local midnight on this Mac.
      const midnight = new Date(nowMs)
      midnight.setHours(0, 0, 0, 0)
      const today = log.filter(x => x.at >= midnight.getTime())
      const todayMean = today.length ? today.reduce((t, x) => t + x.s, 0) / today.length : null
      const last = log[log.length - 1]
      const lastSnap = [...D.prompts].reverse().find((r: any) => r.k === 'typed' && r.r === 'task' && r.s != null)
      const lastScore = last ? last.s : lastSnap ? lastSnap.s : null
      const lastMissing: string[] = last ? last.missing : lastSnap ? D.rules.features.map((f: any) => f.name).filter((n: string) => !(lastSnap.f ?? []).includes(n)) : []
      const label = (n: string) => String(D.rules.features.find((f: any) => f.name === n)?.label ?? n).replace(/-/g, ' ').toLowerCase()
      const feats: any[] = D.rules.features
      const share = (n: string) => D.score?.features?.[n]?.present_pct ?? 0
      const word = (p: number) => (p >= 60 ? 'Strong' : p >= 35 ? 'Good' : p >= 15 ? 'Weak' : 'Missing')
      const os = D.keywords?.opening_style ?? {}
      const toneTop = ['command', 'request', 'question', 'statement'].sort((a, b) => (os[b] ?? 0) - (os[a] ?? 0))[0]
      const tone: Record<string, string> = {
        command: 'You mostly give direct instructions.',
        request: 'You mostly ask politely for what you want.',
        question: 'You mostly ask questions and think out loud.',
        statement: 'You mostly describe the situation and let Claude decide.',
      }
      const projects: any[] = (D.stats?.projects ?? []).slice(0, 4)
      return (
        <Box flexDirection="column">
          <Text bold>Your Prompt Score</Text>
          {lastScore != null ? (
            <Progress label="Latest prompt" value={ten(lastScore)} max={10} valueText={`${tenText(lastScore)}/10`} />
          ) : (
            <Text dimColor>No scored prompt yet.</Text>
          )}
          {lastMissing.length ? (
            <Text>
              <Text dimColor>Next time add: </Text>
              {lastMissing.slice(0, 3).map(label).join(', ')}
            </Text>
          ) : lastScore != null ? (
            <Text>Clear and complete.</Text>
          ) : null}
          {mean != null ? (
            <Progress label="Your average" value={ten(mean)} max={10} valueText={`${tenText(mean)}/10 · ${all.length} prompts`} />
          ) : null}
          {todayMean != null ? (
            <Progress label="Today" value={ten(todayMean)} max={10} valueText={`${tenText(todayMean)}/10 · ${today.length} prompts`} />
          ) : null}
          <Text dimColor>
            {fresh.length ? `${fresh.length} prompts scored since the snapshot. ` : ''}Out of 10 from 7 checks; replies and routine commands are not scored.
          </Text>

          <Box flexDirection="column" marginTop={1}>
            <Text bold>What your score is made of</Text>
            {feats.map(f => (
              <Progress
                label={String(f.label).replace(/-/g, ' ')}
                value={share(f.name)}
                max={100}
                valueText={`${word(share(f.name))} · ${Math.round(share(f.name))}%`}
              />
            ))}
          </Box>

          {(D.habits ?? []).length ? (
            <Box flexDirection="column" marginTop={1}>
              <Text bold>How to improve</Text>
              {(D.habits ?? []).map((hb: any, i: number) => (
                <Text>
                  {i + 1}. Add {String(hb.label).replace(/-/g, ' ').toLowerCase()}. <Text dimColor>{hb.tip}</Text>
                </Text>
              ))}
            </Box>
          ) : null}

          {toneTop && os[toneTop] ? (
            <Box flexDirection="column" marginTop={1}>
              <Text bold>Your tone</Text>
              <Text>{tone[toneTop]}</Text>
              <Text dimColor>
                Commands {os.command ?? 0} · requests {os.request ?? 0} · questions {os.question ?? 0} · statements {os.statement ?? 0}
              </Text>
            </Box>
          ) : null}

          {projects.length ? (
            <Box flexDirection="column" marginTop={1}>
              <Text bold>Projects you work in</Text>
              {projects.map(x => (
                <Text>
                  {String(x.name).replace(/[-_]+/g, ' ')} <Text dimColor>· {x.prompts} prompts</Text>
                </Text>
              ))}
            </Box>
          ) : null}

          <Box flexDirection="column" marginTop={1}>
            <Text bold>Usage</Text>
            <Text dimColor>
              Busiest at {D.stats?.time?.peak_hour}:00 on {D.stats?.time?.peak_weekday}s · {D.stats?.time?.active_days} active days ·
              mostly {modelTop()}
            </Text>
            <Text dimColor>Top words: {(D.keywords?.top_terms ?? []).slice(0, 6).map((t: any) => t.term).join(', ')}</Text>
          </Box>
          <Box marginTop={1}>
            <Button key="web" label="Open the full Pompy app ↗" onPress={() => openApp($)} />
          </Box>
        </Box>
      )
    }

    function modelTop() {
      const share: Record<string, number> = D.stats?.models?.share ?? {}
      const id = Object.keys(share).sort((a, b) => share[b] - share[a])[0]
      if (!id) return 'no model yet'
      const m = /^claude-([a-z]+)-(\d+)(?:-(\d{1,2}))?/.exec(id)
      return m ? `${m[1][0].toUpperCase()}${m[1].slice(1)} ${m[2]}${m[3] ? '.' + m[3] : ''} (${Math.round(share[id])}%)` : id
    }

    // ── Overview: how Claude's replies went, and why ────────────────────────
    async function overviewView() {
      const rows = recentDays(tasks, D.meta.today, 30)
      const n = Object.fromEntries(ORDER.map(v => [v, rows.filter(r => r.v === v).length]))
      const why = top(rows.filter(isBad).map(lacked))
      const latest = tasks.slice(-RECENT).reverse()
      return (
        <Box flexDirection="column">
          <Text>
            <Text bold>{pctBad(rows)}%</Text> of Claude's replies missed or had to ask what you meant (last 30 days).
          </Text>
          {rows.length ? (
            <Box flexDirection="column" marginTop={1}>
              {ORDER.filter(v => n[v]).map(v => (
                <Progress label={VERDICT[v] ?? v} value={n[v] ?? 0} max={rows.length} valueText={String(n[v])} />
              ))}
            </Box>
          ) : (
            <Text dimColor>No task prompts in the last 30 days.</Text>
          )}
          {why ? (
            <Text>
              Most common reason: the prompt never said {why[0]} ({why[1]} times).
            </Text>
          ) : null}
          <Box marginTop={1} flexDirection="column">
            <Text bold>Your latest prompts</Text>
            {latest.map(r => promptRow(r))}
          </Box>
        </Box>
      )
    }

    // ── Better prompt: score a draft with your own rubric, locally ──────────
    async function askView() {
      const text = await read($, draft)
      const result = text.trim() ? b!.scorer.scoreText(text, false, false) : null
      const features: any[] = D.rules.features
      const missing = new Set<string>(result?.missing ?? [])
      return (
        <Box flexDirection="column">
          <Text dimColor>Write or paste a prompt. Pompy scores it out of 10 with your 7 checks, here on your Mac.</Text>
          <Input
            key="draft"
            rows={4}
            value={text}
            placeholder="What do you want Claude to do?"
            submitLabel="score"
            onInput={v => void update($, draft, () => v)}
            onSubmit={v => void update($, draft, () => v)}
          />
          {result ? (
            <Box flexDirection="column" marginTop={1}>
              {result.role === 'task' ? (
                <Progress label="Prompt Score" value={ten(result.score ?? 0)} max={10} valueText={`${tenText(result.score ?? 0)}/10`} />
              ) : (
                <Text dimColor>This reads as a {result.role}, not a task, so it is not scored.</Text>
              )}
              {result.role === 'task' &&
                features.map(f =>
                  missing.has(f.name) ? (
                    <Text>
                      <Text color="yellow">Missing {f.label.toLowerCase()}:</Text> {f.tip}
                    </Text>
                  ) : (
                    <Text dimColor>Has {f.label.toLowerCase()}</Text>
                  ),
                )}
            </Box>
          ) : null}
          {text ? <Button key="clear" label="Clear" onPress={() => update($, draft, () => '')} /> : null}
        </Box>
      )
    }

    // ── Prompts: every task prompt, searchable, a page at a time ────────────
    async function promptsView() {
      const words = (await read($, query)).toLowerCase().trim()
      const only = await read($, filter)
      const pool = tasks
        .filter(r => only === 'all' || isBad(r))
        .filter(r => !words || String(r.t).toLowerCase().includes(words) || String(r.p).toLowerCase().includes(words))
        .reverse()
      const pages = Math.max(1, Math.ceil(pool.length / PAGE))
      const at = Math.min(await read($, page), pages - 1)
      const rows = pool.slice(at * PAGE, at * PAGE + PAGE)
      return (
        <Box flexDirection="column">
          <Input
            key="query"
            label="Search"
            value={words}
            placeholder="words or project"
            submitLabel="search"
            onSubmit={v => {
              void update($, query, () => v)
              void update($, page, () => 0)
            }}
          />
          <Box flexDirection="row" gap={1}>
            <Button
              key="f-all"
              label={only === 'all' ? '[All]' : 'All'}
              onPress={() => {
                void update($, filter, () => 'all' as Filter)
                void update($, page, () => 0)
              }}
            />
            <Button
              key="f-bad"
              label={only === 'bad' ? '[Missed or unclear]' : 'Missed or unclear'}
              onPress={() => {
                void update($, filter, () => 'bad' as Filter)
                void update($, page, () => 0)
              }}
            />
          </Box>
          {rows.length ? rows.map(r => promptRow(r)) : <Text dimColor>No prompts match.</Text>}
          <Box flexDirection="row" gap={1} marginTop={1}>
            {at > 0 ? <Button key="prev" label="Newer" onPress={() => update($, page, p => Math.max(0, p - 1))} /> : null}
            <Text dimColor>
              Page {at + 1} of {pages} · {pool.length} prompts
            </Text>
            {at < pages - 1 ? <Button key="next" label="Older" onPress={() => update($, page, p => p + 1)} /> : null}
          </Box>
        </Box>
      )
    }

    // ── Habits: which parts you include, and whether they help ──────────────
    function habitsView() {
      const habits: any[] = D.habits ?? []
      const cmp = D.compare
      return (
        <Box flexDirection="column">
          <Text dimColor>Share of your task prompts with each part, and how often replies went wrong with and without it.</Text>
          {habits.map(hb => (
            <Box flexDirection="column" marginTop={1}>
              <Progress label={hb.label} value={hb.present_pct} max={100} valueText={`${hb.present_pct}%`} />
              <Text dimColor>
                Went wrong {hb.with?.rate ?? '?'}% with it{hb.with?.low_n ? ' (few prompts)' : ''}, {hb.without?.rate ?? '?'}% without.
                {' '}This month {hb.this_month}%, before {hb.before}%.
              </Text>
              <Text>{hb.tip}</Text>
            </Box>
          ))}
          {cmp?.rows?.length ? (
            <Box flexDirection="column" marginTop={1}>
              <Text bold>Are you improving?</Text>
              {cmp.rows.map((r: any) => (
                <Text>
                  {r.label}: {fmt(r.a)} → {fmt(r.b)}
                  {r.verdict ? <Text dimColor> ({r.verdict})</Text> : null}
                </Text>
              ))}
            </Box>
          ) : null}
        </Box>
      )
    }

    // ── Memory: what Pompy holds about you, short- and long-term ────────────
    function memoryView() {
      const L = D.learned ?? { patterns: [], retired: [] }
      const live: any[] = (L.patterns ?? []).filter((p: any) => p.status === 'supported')
      const learning: any[] = (L.patterns ?? []).filter((p: any) => p.status !== 'supported')
      const ws = D.working_set
      return (
        <Box flexDirection="column">
          <Text bold>Long-term memory: what Pompy believes</Text>
          <Text dimColor>
            {live.length} supported, {learning.length} still being tested, {(L.retired ?? []).length} retired (fade after{' '}
            {L.half_life_days} days without evidence).
          </Text>
          {live.map(p => (
            <Box flexDirection="column" marginTop={1}>
              <Text>{clip(p.s, Math.max(60, cols * 3))}</Text>
              <Progress
                label={`${p.kind} · ${p.scope}`}
                value={Math.round((p.c ?? 0) * 100)}
                max={100}
                valueText={`${Math.round((p.c ?? 0) * 100)}% sure · ${p.n_for ?? 0} for, ${p.n_against ?? 0} against`}
              />
            </Box>
          ))}
          {ws ? (
            <Box flexDirection="column" marginTop={1}>
              <Text bold>Short-term memory: a working set</Text>
              <Text dimColor>
                For "{clip(ws.question, 80)}": {ws.counts?.candidates ?? 0} of {ws.counts?.prompts_in_memory ?? 0} past prompts
                picked, about {ws.tokens_used_estimate} of {ws.budget_tokens_estimate} tokens.
              </Text>
            </Box>
          ) : null}
        </Box>
      )
    }


    function fmt(v: any) {
      return typeof v === 'number' ? String(Math.round(v * 10) / 10) : String(v ?? '–')
    }

    // One prompt: a line you can open for what it lacked and why it went wrong.
    function promptRow(r: any) {
      const isOpen = openId === r.u
      const has = new Set<string>(r.f ?? [])
      return (
        <Box flexDirection="column" marginTop={1}>
          <Box flexDirection="row" gap={1}>
            <Button
              key={`row-${r.u}`}
              label={isOpen ? '−' : '+'}
              onPress={() => update($, open, o => (o === r.u ? null : r.u))}
            />
            <Text color={isBad(r) ? 'yellow' : undefined}>{VERDICT[r.v] ?? r.v}</Text>
            <Text dimColor>
              {niceDate(r.d)} {r.hh} · {r.p} · {r.s == null ? 'not scored' : `${tenText(r.s)}/10`}
            </Text>
          </Box>
          <Text>{isOpen ? clip(r.t, 1500) : clip(r.t, Math.max(60, cols * 2))}</Text>
          {isOpen ? (
            <Box flexDirection="column">
              <Text dimColor>
                Has: {D.rules.features.filter((f: any) => has.has(f.name)).map((f: any) => f.label).join(', ') || 'none of the 7 checks'}
              </Text>
              {(r.c ?? []).map((x: string, i: number) => (
                <Text>
                  {i + 1}. {x}
                </Text>
              ))}
              {r.nx ? <Text dimColor>Then you said: {clip(r.nx, 300)}</Text> : null}
            </Box>
          ) : null}
        </Box>
      )
    }
  })
}
