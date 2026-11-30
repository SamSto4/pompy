/** The rubric's readout for a task prompt (mirrors `Lens` in hooks/rubric.ts). */
export type Lens = {
  type: 'bugfix' | 'feature' | 'refactor' | 'test' | 'docs' | 'question' | 'ops'
  confidence: number
  /** Prompt readiness, 0 to 100. */
  score: number
  grade: 'A' | 'B' | 'C' | 'D'
  dims: { key: 'target' | 'symptom' | 'done' | 'constraints' | 'verification' | 'context' | 'clarity'; level: number; weight: number }[]
  main: string | null
  missing: string[]
  ask: string[]
  rewrite: string | null
  blanks: number
  success: string
}

/** What the notch shows for a prompt: its role and, for a task, the rubric's readout. */
export type Verdict = {
  /** 'task' prompts get a score; replies, routines and the like do not. */
  role: string
  /** The old 7-check score (0 to 7), kept for the panel's history; null without Pompy data. */
  score: number | null
  /** The first check to add, weakest habit first. */
  next: { name: string; label: string; tip: string } | null
  /** Up to three checks to add, the ones that made your replies miss first. */
  adds: { name: string; label: string; tip: string }[]
  /** Readiness out of 100, main issue, missing, questions, rewrite, success check (tasks only). */
  lens: Lens | null
}

/** A prompt held at send time by the hold gate (unless /pompy-review is off). */
export type Held = {
  text: string
  /** The rubric's full readout for it. */
  lens: Lens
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
  /** 0 to 7 checks (the old Prompt Score). */
  s: number
  /** Prompt readiness, 0 to 100 (rubric v3). */
  r?: number
  /** The rubric's task type ('bugfix', 'feature'...). */
  t?: string
  /** The checks it lacked, weakest habit first (up to three). */
  missing: string[]
  /** The folder's last name. */
  project: string
  /** The hold gate's probability that it needed work (0 to 1), when the gate ran. */
  g?: number
  /** 1 when it was held first and then sent. */
  h?: 0 | 1
}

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
      reviewOn: boolean
      direction: string | null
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
