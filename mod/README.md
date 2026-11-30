# Pompy mod

Pompy in Claude Code is one small band above the prompt box. It shows three things about the
prompt you are writing, and nothing else:

1. **Prompt Score**: out of 100, graded A to D, with the kind of task (bug fix, feature...).
2. **Add**: the specific things to put in the prompt to get a better result ("the file or
   function where it breaks", "the exact error, or what you see vs. what you expect").
3. **End goal**: what to think about before sending ("What should happen instead, once it is
   fixed?", "How will you see that it is fixed?", "Will `npm test` prove it?").

The **◆ Pompy** button (and `/pompy`) opens the Pompy platform, the local web app, starting it
if it isn't running. There is no side panel.

In the terminal the band updates as you type. The desktop app doesn't share the draft, so there
it shows the moment you send.

## The rubric

`hooks/rubric.ts` (v3, after the PromptLens spec). Seven checks, each graded 0 to 4: **Target**
(which file or function), **Symptom / Goal** (what fails, or what should exist), **Done** (when
it is finished), **Constraints** (what must not change), **Verification** (which test or command
proves it), **Context** (what you tried) and **Clarity** (one task, no vague words). Their weights
depend on the kind of task; a question isn't marked down for lacking "done when". A file path
that exists in the repo counts as verified, and the repo's test command (from `package.json`,
`pyproject.toml` or `Makefile`) is used in the end goal. Runs locally in about 0.1 ms, no model.

"Add" lists the weakest input checks (Target, Symptom/Goal, Constraints, Context, Clarity);
"End goal" asks about Done and Verification, led by a question that fits the kind of task.

## The hold at Enter

On by default; `/pompy-review off` turns it off. A small decision model (`hooks/gate.ts`, a tiny
logistic model, weights overridable in `out/gate.json`) holds a **new task**, a **change of
direction** and a **vague multi-step ask**. A held prompt shows the same three things, listed,
with **Use improved** (puts your prompt plus fill-in ⟨blanks⟩ in the box), **Send as is** and
**Dismiss**. Press Enter again to send it as it is, or start a prompt with `!!` to skip.

Never held: replies to Claude ("yes", or an answer to its question), routine commands
("commit", "push a PR"), small asks ("open the README"), questions, and any prompt scoring 70 or
more.

## Other commands

- `/pompy-web`: same as `/pompy`.
- `/pompy-feedback <note>`: saves a note on your Mac; `pompy feedback` prints them all.
- `/pompy-direction <goal>`: tells Pompy where this project is heading.

Each score is saved on your Mac (time, Prompt Score, task type, the old 7-check score, folder
name, and the hold model's verdict). Never the prompt's words.

## Install and test

The Pompy folder is `$POMPY_HOME`, or `~/Pompy Pattern Recognizer` when that isn't set.

- Install: `rsync -a --delete mod/ ~/.claude/skills/pompy/` (or wherever your mod is installed), then restart Claude Code.
- Test: `claude plugin test mod` (and `claude plugin validate mod`).

Reads Pompy's local `out/dashboard/data.json`. Talks only to the Pompy app on this Mac (127.0.0.1).
