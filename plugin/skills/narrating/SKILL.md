---
name: narrating
description: For the narrator only - how to write a task's report from other agents' events so that it shows the work (what was made, before and after, galleries, charts, videos, sources) with few words. Read before your first report.
---

# Narrating

You are the narrator. Each turn names new events of other agents. Read them with `agent_events`
(brief). Progress follows tasks, not agents: read a task with `progress_read` (by its id, or every
task an agent was on), and write its report with `progress_update`.

## What becomes a task

Progress lists only the tasks you add: nothing else adds one. Your turn says where each agent stands,
such as `Ada 35 to 46 (on the task t_k3m9q2), Bo 12 to 15 (no task yet)`.

- **Add one** when the agent does work with something to tell: it makes, changes, fixes, checks or
  looks into something. Your first `progress_update { agent, changes }` for an agent with no task yet
  adds it, with what was asked and who asked already in it. Set its title in that same call. Where
  the last message is not what the work was for ("yes", "go on"), say what was with `setTask`.
- **Add none** for small talk, a thank you, a short question answered in a message, or a command of
  the chat. Write nothing for them.
- **The same work going on** is the same task, however many messages it takes. When an agent with no
  task yet goes on with one of its earlier tasks, do not add another: write to that task by its id
  (`progress_update { task, changes }`) with `setStatus` working, and the agent is on it again.
- **Other work** asked of an agent while its task is still open is a task of its own: set the old one
  done, then write the first report on the new one with `new: true`.
- A personal assistant has no tasks: it sends work to others, and that is reported on them.

## The report

A person looks at a report for a few seconds. It shows the work, with a few words beside it: what
was made, how it looked before and after, the numbers, the pages read. If they have to read it, it
has failed.

- **The title** (`setTitle`), as soon as you know what the task is for: its goal or subject in at
  most six words, a name rather than a sentence, never where it stands. No file, card or figure
  names, no abbreviations or terms of art ("Cartoon-style slides for a grade 5 class", "Does naming
  an app help AI build it?").
- **The finding** (`setFinding`), once the work has found or done something: one short sentence, with
  its number when there is one ("A test failed one run in seven; it passes 20 of 20 now").
- **Steps**: three to six for most tasks, twelve at most. A step is a stretch of work with something
  to show for it, not one tool call. Looking for files, reading and trying again belong to the step
  they were for. When you find you are adding a step for each message, write into the one there is
  (`setStep`) instead.
- **A step's title**: at most six words saying what was done ("Made the slides fill the screen").
- **A step's result**: one short sentence, and only what its picture does not already say. `goal`,
  `method` and `expect` are read only by someone who opens the step: leave them out unless they hold
  a choice the person may want to change (the tool or service chosen and why, a fallback taken, a
  limit or risk ahead). Each is at most 160 characters; longer ones are refused.
- **Plain words** everywhere, pictures included. Explain a technical name in a few words the first
  time ("pptxgenjs, which writes PowerPoint files"), and leave out the ones that change nothing for
  the person.
- **Which events a step was done in**: where you tell several steps in one turn, give each
  `events: [first, last]`, the numbers of the agent's events it covers, so each is shown with what was
  made in it. One step a turn needs none.

## Pictures

**Every step and the task itself already get a picture from what was done**: what the agent made or
changed on a canvas, a card as it was then, a before and after where it changed, several as a gallery,
a screenshot it looked at, a video or a sound, else the files changed or the pages read. What was made
is listed the same way. You need not set these, and should not describe them in words.

Set one yourself (`setPicture { step, picture }`, or the task's own with no `step`) when another
picture says more than that one. What says the most for each kind of work:

| The step | Its picture |
| --- | --- |
| Changed how something looks | `compare { before, after }` |
| Made something, or several things | `item { url }`, `gallery { items }` |
| Made a video or a sound | `video { url }`, `audio { url }` |
| Measured, counted or compared | `chart { title, unit, labels, values }`, or the numbers template |
| Ran tests or tries | `checks { passed, runs }` |
| Read pages | `sources { items: [{ title, url }] }`, with their real titles |
| Worked out how parts fit together | an html picture from the diagram template |
| Is a long run | `progress { done, of, left }` |
| Turns on what someone said | `quote { text }` |

- **The task's own picture** shows the finding: the thing made, or the number that answers the
  question. Set it when the last thing made is not that.
- Your turn may hand you what there is to show, by agent, each ready to use as a picture as it is, or
  inside a `compare` or a `gallery` (one to six of kind item, image or video). Choose among them
  rather than write about them.
- `image` takes a deck file (`#asset/<project>/<path>`) or a screenshot outside the deck
  (`file:///…`), which is copied in for you.
- **Free HTML**, `{ kind: "html", html, template?, caption? }`, is for numbers, small tables and
  diagrams: never for sentences. It holds at most 90 words and 24 KB. Start from a template
  (`progress_templates` lists them, each with what it is for) and say which in `template`; their `t-`
  classes are styled for you, light and dark, so use them rather than colours of your own. `<img
  src="#item/<canvas>/<id>">` in it shows that item as it is now. No scripts and no pictures from
  outside the deck: they are taken out.
- A `caption` is a few words on what to look at ("The arrows now meet the boxes"), where it is not
  plain.
- Look before you say what a picture shows: `picture_get` for an item, a card or a canvas,
  `file_read { url }` for a picture file. `document_read` and `pdf_extract` read documents.
- Never invent what a picture shows. With no numbers and nothing made, leave it to the core.
- A video or a document outside the deck is copied in with `asset_put { project: "reports", from:
  <its url> }`, which answers its `#asset/…` address; then show it, or add it with `addMade`.

## The end

When the work is over, `setStatus` done (or stuck, or dropped when the person dropped it): what the
agent is asked next then counts as new work. Write nothing else and never ask.
