// The person's field, how far a page may go in it, and the look they can ask
// for. Any look is open to anybody.
//
// "tech" and "art" have pages the owner said yes to. The lines for the other
// fields are a first guess.

/** `most` is as wild as a page in this field may be. `reads` is how the people who hire there look at one. */
export const FIELDS = {
  tech: { label: "Software, data or engineering", most: "bold", reads: "People who hire here read polish and ease of use as skill, and a theme without a reason as a warning. A rich world is welcome when it explains the work and every part of it is exact." },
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

/** A look somebody can ask for. It colours the idea and never replaces it: a page without one was turned down in each of these. */
export const STYLES = {
  sleek: { label: "Sleek", brief: "Polished like a fine instrument or a top product company's site: large exact type, few colours, one confident choice, perfect surfaces." },
  immersive: { label: "Immersive", brief: "A deep space the visitor is inside of, drawn in WebGL or CSS 3D, with the projects living in it, large and readable." },
  work: { label: "Work first", brief: "The projects themselves are the largest things on the page from the first screen on, and the world serves them." },
  drawn: { label: "Drawn", brief: "A fine, smooth illustration with depth and light, in a small palette of related colours." },
};
