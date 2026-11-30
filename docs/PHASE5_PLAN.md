# Phase 5 Plan: Token optimizer + the hold at Enter

Goal (Sam and Yoshi, 30 Nov 2026): Pompy helps you get better results for fewer tokens. It keeps
Prompt Score, and the mod now steps in **before** a prompt is sent when the prompt needs work,
with what to add, a skill that fits, and a word on your token usage. Everything stays on your Mac.

Owners: Yoshi leads token optimization, Sam leads prompting and Prompt Score; both work on both.

## Step 26: The hold gate ✅
- **Memory concept:** procedural memory as a learned policy. The decision combines working memory
  (the draft), short-term memory (this chat: first prompt? did Claude just ask something? how full
  is the context?) and long-term memory (your weakest checks, what caused your misses).
- **Built:** the mod's code now lives in the repo (`mod/`, was only on the Mac). `mod/hooks/gate.ts`
  is a tiny logistic model: a weighted sum of 8 signals (new task, change of direction, open-ended
  ask, extra steps, missing checks, answering Claude, small ask, length) turned into a probability.
  At 0.5 or more, the prompt is held. Weights are hand-set for now; `out/gate.json` overrides them.
- **Always through:** replies ("yes", an answer to Claude's question), routine commands ("commit",
  "push a PR"), small asks ("open the README"), slash commands, `!!`, the same text sent again
  within 10 minutes, and anything that fails (fail open).
- **When held:** "Before sending this (starting a new task):", up to 3 checks to add, a skill
  (only ones you have installed: `/grill-me` to plan a new build, `/caveman` when 5-hour usage is
  80%+; `/compact` when the context is 70%+ full, `/clear` on a new topic), and the token line.
  "Add it" puts the skill in front of the prompt. Enter again sends it as it is.
- **Logged:** each sent task prompt's log entry now carries the gate's probability (`g`) and
  whether it was held first (`h`). Never the words.
- Review is now **on by default** (`/pompy-review off` turns it off).

## Step 26b: Rubric v3 and the new notch ✅
- **Memory concept:** working memory. The rubric reads only the draft (plus one repo fact, the
  test command, and whether the files it names exist). Nothing about you is needed to grade it.
- **Why:** Sam compared our 7 checks with the PromptLens spec and chose to adopt it (30 Nov).
  It keeps our goal, context, constraints, done and concrete-reference checks (as Symptom/Goal,
  Context, Constraints, Done and Target), drops output format and example, and adds
  Verification and Clarity.
- **Built:** `mod/hooks/rubric.ts`. Seven checks graded 0 to 4, weighted by task type (bug fix,
  feature, refactor, tests, docs, question, ops; weights from the spec), summed to a readiness
  score out of 100 (A 85+, B 70+, C 50+, D below). The gaps are ranked by weight × (4 − level):
  the top one is the main issue, the top three are "Missing", each with its question. The
  rewrite is a per-type template: your words, then labelled ⟨blanks⟩; it never invents facts.
- **The notch now shows only:** readiness, main issue, missing (while typing); the full readout
  (plus Ask, Improved prompt, Success check) when a prompt is held; one line after sending. The
  history lines (similar prompts, project summary, average) and "Plan this in Pompy" are gone.
- **Hold rule added:** a prompt at 70 or more is never held, and questions are never held.
- **Not yet moved:** the panel, the web app and the Python scorer still use the 7-check score
  out of 10. The log keeps both (`s` old, `r` readiness, `t` task type) so they can move later.

## Step 26c: A smaller mod ✅
- Sam (30 Nov): the band shows exactly (1) the Prompt Score, (2) specific things to add, (3) the
  end goal to think about. No "last prompt", project line, similar prompts, skill or token lines.
- The side panel is gone. "◆ Pompy" and `/pompy` open the Pompy platform (the local web app).
- `rubric.ts` now returns `add` (specific inputs, by task type) and `goal` (end-goal questions).

## Step 26d: Rubric v3 everywhere (next)
- Port `rubric.ts` to Python with a parity test (as `scorer.ts` has), score the history with it,
  and show the Prompt Score /100 in the web app.
- Learn per user: rank "Missing" by what made *your* replies miss (the old notch did this), and
  let a "this warning is wrong" press tune the cues.

## Step 27: Train the gate on your history (next)
- `pompy gate --train`: label past task prompts "should have been held" when the reply missed or
  Claude had to ask, compute the same 8 signals in Python (with a parity test against `gate.ts`,
  as the scorer has), fit the weights, and write `out/gate.json`.
- Hold back a small share of would-be holds on purpose, so `pompy impact` can show whether
  holding actually helps (fewer misses, fewer tokens per finished task).

## Step 28: Check the labels by hand (next)
- Sam and Yoshi each label the same 100 prompts (rubric checks; did the reply work; should it
  have been held). Compare with Pompy's labels before trusting either the score or the gate.
