// The two choices that shape a page most: the person's field, and the kind of
// page they want. Any kind is open to anybody; the field sets how far it may go.
//
// Only "tech" has been judged by the owner. The other fields' lines are a first guess.

/** `most` is as wild as a page in this field may be. `reads` is how the people who hire there look at one. */
export const FIELDS = {
  tech: { label: "Software, data or engineering", most: "bold", reads: "People who hire here read polish, restraint and usability as skill, and read a novelty theme as a warning. Be distinctive through type, proportion, light, motion and one memorable detail." },
  design: { label: "Design or architecture", most: "crazy", reads: "The page is itself a work sample: they judge its type, spacing and judgement before they read a word. A strong point of view is welcome, as long as the projects are what people remember." },
  art: { label: "Art, writing, music, film or the stage", most: "crazy", reads: "They look for a voice and a world of its own. The page may be playful and full of character, and it still has to show the work itself, finely made." },
  business: { label: "Business, marketing or finance", most: "bold", reads: "They look for results and clear thinking, fast. Confidence and order win, and decoration without a reason costs trust." },
  care: { label: "Health, teaching or public service", most: "bold", reads: "They look for trust, warmth and plain words. The page must be easy for everybody to use, and never slick or cold." },
  trade: { label: "Craft, food, building or repair", most: "bold", reads: "They look for finished work and somebody they can rely on. Show materials and results plainly and make contact easy." },
  other: { label: "Something else", most: "bold", reads: "Work out from the answers who decides in this field and what they trust, and design for them." },
};

export const WILD = ["safe", "bold", "crazy"];
/** What they asked for, or the most their field allows. */
export const wildFor = (field, asked) => WILD[Math.min(WILD.indexOf(asked), WILD.indexOf(FIELDS[field].most))];

export const STYLES = {
  sleek: { label: "Sleek", brief: "The level of an award-winning studio or a top product company's site. Large, exact type, a restrained palette with one confident choice, superb spacing, and motion that is smooth and has a reason. The work is shown big and beautifully staged." },
  immersive: { label: "Immersive", brief: "Real depth: a scene in WebGL (written raw, no library) or CSS 3D that the visitor moves through or changes by scrolling and pointing. The projects live inside that space, large and readable. It must feel like a premium product, not a game. If WebGL is missing, the page still looks finished." },
  work: { label: "Work first", brief: "The projects lead from the first screen, as large as they can be, with short case studies: the problem, what the person did, the result, using only the facts. Around them, one strong and quiet idea in the layout or type that people remember, so that it does not look like a template." },
  drawn: { label: "Drawn", brief: "Fine, smooth, precise vector illustration with depth, light and a small palette of related colours. It supports the work and never replaces it: the work stays the largest thing in each project. Draw few things, and draw them very well." },
};
