# Pompy mod

Pompy in Claude Code, in one mod: a notch above the prompt box and a panel beside the chat.

- **Notch.** Scores each task prompt out of 10 (7 checks, one point each) and names up to three
  things to add. In the terminal it scores as you type; the desktop app doesn't share the draft,
  so there the score shows the moment you send.
- **The hold at Enter** (on by default; `/pompy-review off` turns it off). A small decision model
  (`hooks/gate.ts`) decides whether the prompt needs work first. It holds a **new task**, a
  **change of direction** and a **vague multi-step ask**, and shows "Before sending this": what to
  add, a skill that fits (only ones you have installed, like `/grill-me` to plan first or
  `/caveman` when your 5-hour usage is high), and `/compact` or `/clear` when the context window is
  filling up. Replies to Claude ("yes", or an answer to its question), routine commands
  ("commit", "push a PR") and small asks ("open the README") always go straight through. Press
  Enter again to send it as it is, or start a prompt with `!!` to skip.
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
- **Plan this in Pompy.** When a task prompt scores 5.7/10 or less, the notch offers to open it in
  the app's Better prompt, to rework. It hands the words over once (the app deletes them on read).
- **Feedback.** `/pompy-feedback <note>` saves a note on your Mac, next to the app's Feedback
  button's notes. `pompy feedback` prints them all.

Each score is saved on your Mac (time, score, missing checks, folder name, and the hold model's
verdict). Never the prompt's words.

## Install and test

The Pompy folder is `$POMPY_HOME`, or `~/Pompy Pattern Recognizer` when that isn't set.

- Install: `rsync -a --delete mod/ ~/.claude/skills/pompy/` (or wherever your mod is installed), then restart Claude Code.
- Test: `claude plugin test mod` (and `claude plugin validate mod`).
Reads Pompy's local `out/dashboard/data.json`. Talks only to the Pompy app on this Mac (127.0.0.1).
