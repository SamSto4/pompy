/** What the notch shows for a prompt: its role, score, and the checks to add. */
export type Verdict = {
  /** 'task' prompts get a score; replies, routines and the like do not. */
  role: string
  /** 0 to 7 checks (shown out of 10), or null when the prompt is not a task. */
  score: number | null
  /** The first check to add, weakest habit first. */
  next: { name: string; label: string; tip: string } | null
  /** Up to three checks to add, the ones that made your replies miss first. */
  adds: { name: string; label: string; tip: string }[]
  /** Why the first one matters for you, from your history (or its tip). */
  hint?: string | null
}

/** A prompt held at send time by the hold gate (unless /pompy-review is off). */
export type Held = {
  text: string
  score: number
  tips: { name: string; label: string; tip: string }[]
  improved: string | null
  improvedScore: number | null
  backInBox: boolean
  /** Why the gate held it ("Starting a new task", "A multi-step ask"). */
  why: string[]
  /** The gate's probability that this prompt needed work, 0 to 1. */
  p: number
  /** Skills worth using with it; `insert` puts the skill in front of the prompt. */
  skills: { label: string; insert: string | null }[]
  /** Your token situation, when it is worth a word ("5-hour usage at 84%"). */
  usage: string | null
}

/** One scored prompt in the log the panel reads. Never the prompt's words. */
export type Logged = {
  /** When it was sent, ms since the epoch. */
  at: number
  /** 0 to 7 checks. */
  s: number
  /** The checks it lacked, weakest habit first (up to three). */
  missing: string[]
  /** The folder's last name. */
  project: string
  /** The hold gate's probability that it needed work (0 to 1), when the gate ran. */
  g?: number
  /** 1 when it was held first and then sent. */
  h?: 0 | 1
}

/** What happened with past prompts like the one just sent (from `pompy similar`). */
export type Recall = {
  count: number
  wentWrong: number
  lesson: string | null
  learned?: { statement: string; confidence: number } | null
  advice?: string | null
  project?: string | null
  example: { prompt: string; outcome: string } | null
}

export type Busy = 'idle' | 'improving'

/** The panel's places. */
export type Tab = 'profile' | 'overview' | 'ask' | 'prompts' | 'habits' | 'memory'

/** Which prompts the Prompts tab lists. */
export type Filter = 'all' | 'bad'

declare module 'claude-code' {
  interface PluginState {
    pompy: {
      verdict: Verdict | null
      lastSent: Verdict | null
      held: Held | null
      recall: Recall | null
      reviewOn: boolean
      direction: string | null
      busy: Busy
      note: string | null
      scoreLog: Logged[]
      /** When the snapshot last loaded (its file time). */
      loadedAt: number
      tab: Tab
      page: number
      query: string
      filter: Filter
      open: string | null
      draft: string
    }
  }
}
