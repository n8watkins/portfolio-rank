export const meta = {
  name: 'portfolio-page',
  description: 'Make a one-of-a-kind portfolio page for each person: ideas, pick, build, critic, fix',
  whenToUse: 'To make pages with the page maker (lib/builder/custom) on a Claude plan, without an API key',
  phases: [
    { title: 'Ideas', detail: 'three designers with three ideas each, who never see each other' },
    { title: 'Pick', detail: 'a fresh judge picks one idea and makes it better' },
    { title: 'Build', detail: 'the builder films the page, looks, and changes it until it holds up' },
    { title: 'Critic', detail: 'somebody who has never seen the page looks at the film' },
    { title: 'Fix', detail: 'only when the critic sends the page back, twice at most' },
  ],
}

// args:
//   people   [{ person: 'ines', run: 'builder-runs/ines' }]: a name from
//            lib/builder/custom/people or a path to such a file, and a new
//            folder for each. At most nine agents a person.
//   command  how to call scripts/builder-custom.mjs, when it needs more than node
//   until    'pick' stops there, so that somebody can read the ideas first
//   from     'build' starts there, with the idea the run folder already holds.
//            Use this and not resumeFromRunId to go on after 'pick': steps of
//            several people finish in a different order each time, so a resumed
//            run would think up new ideas for all but the first.
//
// What each agent is told is written by `ask`, from the same prompts a paid
// run uses (lib/builder/custom/prompts.mjs). Change it there, not here.
const { people, command = 'node scripts/builder-custom.mjs', until, from } = args

const LINE = { type: 'string', description: 'What you made or decided, in one plain sentence.' }
const DONE = { type: 'object', additionalProperties: false, required: ['line'], properties: { line: LINE } }
const VERDICT = { type: 'object', additionalProperties: false, required: ['line', 'back'], properties: { line: LINE, back: { type: 'boolean', description: 'True when the command said your answer sends the page back.' } } }

async function makePage({ person, run }) {
  const step = (name, phase, effort, schema = DONE) =>
    agent(
      `You do one step of a larger job, by yourself. Run this command:\n\n${command} ask ${name} --run ${run} --person ${person}\n\nIt names a file. Read that file to its end, open every picture it names, and do what it says. It is the whole job: do not look for other instructions, do not change the page maker itself, and commit nothing.`,
      { label: `${name}: ${run.split('/').pop()}`, phase, effort, schema },
    )

  let pick
  if (from !== 'build') {
    const ideas = await parallel(['change', 'place', 'work'].map((start) => () => step(`concepts-${start}`, 'Ideas', 'high')))
    if (!ideas.some(Boolean)) throw new Error(`${person}: nobody had an idea`)
    pick = (await step('pick', 'Pick', 'high'))?.line
    if (!pick) throw new Error(`${person}: nothing was picked`)
    log(`${person}: ${pick}`)
    if (until === 'pick') return { person, run, pick }
  }

  const built = await step('build', 'Build', 'medium')
  if (!built) throw new Error(`${person}: the page was not built`)
  const critics = []
  for (const round of [1, 2]) {
    const verdict = await step(`critique-${round}`, 'Critic', 'high', VERDICT)
    if (!verdict) break
    critics.push(verdict.line)
    log(`${person}, critic ${round}: ${verdict.back ? 'back to the builder. ' : 'good to go. '}${verdict.line}`)
    if (!verdict.back) break
    await step(`fix-${round}`, 'Fix', 'medium')
  }
  return { person, run, pick, built: built.line, critics }
}

return await parallel(people.map((p) => () => makePage(p)))
