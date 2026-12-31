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

const step = ({ person, run }, name, phase, effort, schema = DONE) =>
  agent(
    `You do one step of a larger job, by yourself. Run this command:\n\n${command} ask ${name} --run ${run} --person ${person}\n\nIt names a file. Read that file to its end, open every picture it names, and do what it says. It is the whole job: do not look for other instructions, do not change the page maker itself, and commit nothing.`,
    { label: `${name}: ${run.split('/').pop()}`, phase, effort, schema },
  )

async function think(p) {
  const ideas = await parallel(['change', 'place', 'work'].map((start) => () => step(p, `concepts-${start}`, 'Ideas', 'high')))
  if (!ideas.some(Boolean)) throw new Error(`${p.person}: nobody had an idea`)
  const pick = (await step(p, 'pick', 'Pick', 'high'))?.line
  if (!pick) throw new Error(`${p.person}: nothing was picked`)
  log(`${p.person}: ${pick}`)
  return { ...p, pick }
}

async function make(p) {
  const built = await step(p, 'build', 'Build', 'medium')
  if (!built) throw new Error('the page was not built')
  const critics = []
  for (const round of [1, 2]) {
    const verdict = await step(p, `critique-${round}`, 'Critic', 'high', VERDICT)
    if (!verdict) break
    critics.push(verdict.line)
    log(`${p.person}, critic ${round}: ${verdict.back ? 'back to the builder. ' : 'good to go. '}${verdict.line}`)
    if (!verdict.back) break
    await step(p, `fix-${round}`, 'Fix', 'medium')
  }
  return { ...p, built: built.line, critics }
}

// Thinking needs no browser, so everybody's ideas are made at once. The pages
// are made one after another: a step that waits more than five minutes for
// somebody else's film has its whole conversation written to the cache again,
// and with four people side by side that was a sixth to a third of the price.
const plans = from === 'build' ? people : (await parallel(people.map((p) => () => think(p)))).filter(Boolean)
if (until === 'pick') return plans
const pages = []
for (const p of plans) {
  try {
    pages.push(await make(p))
  } catch (error) {
    log(`${p.person}: ${error.message}`)
  }
}
return pages
