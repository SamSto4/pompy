# Pompy mod

Pompy in Claude Code, in one mod: a notch above the prompt box and a panel beside the chat.

- **Notch.** Shows only what you need about the prompt you are writing: **Prompt readiness**
  (out of 100, graded A to D, with the kind of task), the **main issue**, and what is **missing**.
  In the terminal it updates as you type; the desktop app doesn't share the draft, so there it
  shows the moment you send.
- **The rubric** (`hooks/rubric.ts`, v3, after the PromptLens spec). Seven checks, each graded 0
  to 4: **Target** (which file or function), **Symptom / Goal** (what fails, or what should
  exist), **Done** (when it is finished), **Constraints** (what must not change),
  **Verification** (which test or command proves it), **Context** (what you tried) and
  **Clarity** (one task, no vague words). Their weights depend on the kind of task (bug fix,
  feature, refactor, tests, docs, question, ops); a question isn't marked down for lacking
  "done when". A file path that exists in the repo counts as verified. Runs locally in about
  0.1 ms, no model.
- **The hold at Enter** (on by default; `/pompy-review off` turns it off). A small decision model
  (`hooks/gate.ts`) decides whether the prompt needs work first. It holds a **new task**, a
  **change of direction** and a **vague multi-step ask**, and shows "Before sending this": what to
  add, a skill that fits (only ones you have installed, like `/grill-me` to plan first or
  `/caveman` when your 5-hour usage is high), and `/compact` or `/clear` when the context window is
  filling up. Replies to Claude ("yes", or an answer to its question), routine commands
  ("commit", "push a PR") and small asks ("open the README") always go straight through. Press
  Enter again to send it as it is, or start a prompt with `!!` to skip. A held prompt shows the
  full readout: readiness, main issue, missing, up to three questions to answer, an **improved
  prompt** (your words plus labelled ⟨blanks⟩ only you can fill; it never invents files or
  errors; **Use improved** puts it in the box) and a **success check** (the repo's test command,
  from `package.json`, `pyproject.toml` or `Makefile`, plus your own "done when"). A prompt that
  already scores 70 or more is never held, and questions are never held.
- **The decision model** is a tiny logistic model: a weighted sum of a few signals (is this the
  first prompt of the chat, did Claude just ask a question, how many steps, how many checks are
  missing...). Its weights are hand-set for now; put trained ones in `out/gate.json` and the mod
  uses those instead. It runs on your Mac in well under a millisecond and never calls a model.
- **Panel.** Click "◆ Pompy" in the notch, or type `/pompy`. "My profile" shows your latest
  score, your average, today's average, what your score is made of, your tone, projects and usage.
  It updates after every prompt you send.

- **The Pompy app.** `/pompy-web` opens the full app (`pompy serve`) in your browser, starting it
  in the background if it isn't running. While it runs it reads new chats every 90 s and keeps
  `out/dashboard/data.json` fresh, so the notch and panel see them too.
- **Feedback.** `/pompy-feedback <note>` saves a note on your Mac, next to the app's Feedback
  button's notes. `pompy feedback` prints them all.

Each score is saved on your Mac (time, readiness, task type, the old 7-check score, folder name,
and the hold model's verdict). Never the prompt's words. The panel and the web app still show the
old 7-check score out of 10 until they move to the new rubric.

## Install and test

The Pompy folder is `$POMPY_HOME`, or `~/Pompy Pattern Recognizer` when that isn't set.

- Install: `rsync -a --delete mod/ ~/.claude/skills/pompy/` (or wherever your mod is installed), then restart Claude Code.
- Test: `claude plugin test mod` (and `claude plugin validate mod`).
Reads Pompy's local `out/dashboard/data.json`. Talks only to the Pompy app on this Mac (127.0.0.1).
