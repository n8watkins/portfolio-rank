// The page maker's memory: every page the owner has judged, and why.
// prompts.mjs gives it to each step that has an opinion, so a vote on one
// page changes the next. After a new vote, add a line here.

/** `page` is what a visitor saw and did, `because` is what the vote taught. */
export const JUDGED = [
  { yes: false, who: "five different people, two pages each", page: "One wild theme, taken from a hobby, carried the whole page.", because: "Too arty and too jagged, and the work was hard to find. Fun, but bad portfolios." },
  { yes: false, who: "a full-stack engineer, four pages", page: "Large product screenshots: on a flat colour, hung in a grey room, in a quiet white case study, and before a painted bridge that stood still.", because: "Clean and correct, and it could be anybody's. Nothing was alive and there was nothing to do." },
  { yes: true, who: "the same engineer, whose tools are for people on call at night", page: "The bridge came alive: moving water, a boat, soft light, and the product playing its own story in front. One press takes the whole scene to three in the morning, the hour this work is for, and the lamps along the cables come on.", because: "Deep, rich, moving by itself, and one press changes everything." },
  { yes: false, who: "an engineer who keeps payment systems running", page: "A button makes the page fail over to its second copy, drawn as a yellow line on flat green.", because: "The right mechanism with no world: nothing a visitor wants to look at or touch." },
  { yes: true, who: "a picture book maker", page: "A paper theatre in loud colours. Pulling a tab makes each book's story act itself out, on a stage of its own.", because: "Every book is its own toy, and the page feels like the books." },
  { yes: false, who: "a nurse who became a web developer", page: "A painted tin by lamplight, with a lid that opens.", because: "A world with no mechanism. The tin is a skin: opening it says nothing about the work, and behind it was a plainer page. Interesting, but too simple an idea." },
  { yes: true, who: "a map engineer", page: "A sea chart from above, with moving water and boats on their routes. One control, the tide, changes the coast and every project's own map.", because: "One hand on one thing runs the whole page, and each map answers a question when it is used." },
  { yes: true, who: "a data scientist", page: "One heavy metal dial beside a tangle of lit threads. Turning it pulls the tangle into a single clear line. Each project is another signal to play with, in its own colour.", because: "The most exciting so far: the control is the job itself, felt in the hand, and it pays off at once." },
];
