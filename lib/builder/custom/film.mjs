// Films a page the way a visitor uses it: the first screen left alone, its
// main control in use, every project's demonstration before and after, then
// the same on a phone. A row of still screens shows none of what the owner
// votes for.
//
// The page says which controls to use, with the marks in prompts.mjs (MARKS).
// What a film can tell by itself becomes a problem like those in check.mjs:
// nothing moves, or using a control changes nothing.
import { fail, look, settle, visit } from "./check.mjs";
import { changed, sheet } from "./pictures.mjs";

const DESKTOP = { viewport: { width: 1280, height: 800 } };
const PHONE = { viewport: { width: 375, height: 760 }, hasTouch: true };
/** Projects that get a demonstration (BUILD in prompts.mjs says the same). */
const MAX_LIVE = 5;
const LIMIT_MS = 180_000;

// Uneven gaps: a light that breathes every two seconds would look the same at 2, 4, 6 and 8.
const OPENING_MS = [400, 1100, 2300, 4000, 5900, 8000];
const PRESSED_MS = [250, 800, 1600, 2800, 4400];
/** Less of the screen than this changing is nothing a visitor would notice. */
const NOTHING = 0.01;

/**
 * Runs inside the made page: scrolls until a control and the largest drawing
 * beside it are on screen, together when they fit. The first screen stays the
 * way a visitor finds it when its control is already there.
 */
function bringUp(el) {
  const size = (n) => n.getBoundingClientRect();
  let mover = el.parentElement;
  while (mover && !(/auto|scroll/.test(getComputedStyle(mover).overflowY) && mover.scrollHeight > mover.clientHeight)) mover = mover.parentElement;
  mover ??= document.scrollingElement;
  if (el.matches("[data-world]")) {
    mover.scrollTo({ top: 0, behavior: "instant" });
    if (size(el).top >= 0 && size(el).bottom <= innerHeight) return;
  }
  const around = el.closest("[data-project]") ?? el.parentElement;
  const drawing = [...around.querySelectorAll("canvas,svg,img")].sort((a, b) => size(b).width * size(b).height - size(a).width * size(a).height)[0] ?? el;
  el.scrollIntoView({ block: "center", behavior: "instant" });
  const [a, b] = [size(el), size(drawing)];
  const [top, bottom] = [Math.min(a.top, b.top), Math.max(a.bottom, b.bottom)];
  if (bottom - top <= innerHeight) mover.scrollBy({ top: (top + bottom - innerHeight) / 2, behavior: "instant" });
}

/** Goes to a control and waits for its scene. Twice, because a page may put a control in its place only once the scene is in view. */
async function goTo({ page, frame }, control) {
  for (const ms of [500, 100]) {
    await control.evaluate(bringUp);
    await frame.evaluate(settle);
    await page.waitForTimeout(ms);
  }
}

/** Runs inside the made page: what kind of control this is. */
function describe(el) {
  const number = (...from) => Number(from.find((v) => v !== null && v !== undefined && v !== ""));
  const slides = el.matches("input[type=range],[role=slider]");
  return {
    slides,
    drags: !slides && !el.matches("button,a,summary,label,input,select,[role=button],[role=switch],[role=tab],[role=radio],[role=checkbox]"),
    name: (el.getAttribute("aria-label") || el.textContent || el.id || el.localName).replace(/\s+/g, " ").trim().slice(0, 40),
    now: number(slides ? el.value : null, el.getAttribute("aria-valuenow"), 0),
    min: number(el.getAttribute("min"), el.getAttribute("aria-valuemin"), 0),
    max: number(el.getAttribute("max"), el.getAttribute("aria-valuemax"), 100),
    upright: el.getAttribute("aria-orientation") === "vertical",
  };
}

/**
 * The ways a hand could drag a control, likeliest first, each a function from
 * 0 to 1 to a point on the screen: round a dial, along a track, then straight
 * on in every direction, because a small handle does not show where it goes.
 */
export function dragWays(box, { up, upright, screen }) {
  const [cx, cy] = [box.x + box.width / 2, box.y + box.height / 2];
  const sign = up ? 1 : -1;
  const tall = upright || box.height > box.width * 2;
  const ways = [];
  if (Math.max(box.width, box.height) >= 90) {
    const along = (t) => 0.5 + sign * (t - 0.5) * 0.76;
    if (tall) ways.push((t) => [cx, box.y + box.height * (1 - along(t))]);
    else if (box.width >= box.height * 2) ways.push((t) => [box.x + box.width * along(t), cy]);
    // A dial: over the top, clockwise for more.
    else ways.push((t) => [cx - sign * Math.cos(t * Math.PI) * box.width * 0.36, cy - Math.sin(t * Math.PI) * box.height * 0.36]);
  }
  const [x, y] = ways[0]?.(0) ?? [cx, cy];
  const [right, left, higher, lower] = [[screen.width - 4, y], [4, y], [x, 4], [x, screen.height - 4]];
  const across = up ? [right, left] : [left, right];
  const upDown = up ? [higher, lower] : [lower, higher];
  for (const [toX, toY] of tall ? [...upDown, ...across] : [...across, ...upDown]) ways.push((t) => [x + (toX - x) * t, y + (toY - y) * t]);
  return ways;
}

/** What a control says of itself, once the page has drawn what was just done to it. */
async function nowOf(control) {
  await control.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
  return (await control.evaluate(describe)).now;
}

const lengthOf = (way) => Array.from({ length: 20 }, (_, i) => Math.hypot(way((i + 1) / 20)[0] - way(i / 20)[0], way((i + 1) / 20)[1] - way(i / 20)[1])).reduce((a, b) => a + b);
const PULL_PX = 48;

/**
 * Drags a control from one end to the other, and takes a picture at each
 * third. It pulls a little each way first and follows the one the control
 * answers to, as a visitor would, all without letting go.
 */
async function drag({ page, snap }, control, is) {
  const up = is.now <= (is.min + is.max) / 2;
  const value = () => nowOf(control);
  const ways = dragWays(await control.boundingBox(), { up, upright: is.upright, screen: page.viewportSize() });
  await page.mouse.move(...ways[0](0));
  await page.mouse.down();
  await page.waitForTimeout(60);
  const from = await value();
  const left = Math.abs((up ? is.max : is.min) - from);
  let way = ways[0];
  let share = Math.min(1, 260 / lengthOf(way));
  if (left) {
    for (const w of ways) {
      const little = Math.min(1, PULL_PX / lengthOf(w));
      for (const i of [1, 2, 3, 4]) await page.mouse.move(...w((little * i) / 4));
      await page.waitForTimeout(150);
      const gain = ((await value()) - from) * (up ? 1 : -1);
      for (const i of [3, 2, 1, 0]) await page.mouse.move(...w((little * i) / 4));
      await page.waitForTimeout(80);
      if (gain <= 0) continue;
      [way, share] = [w, Math.min(1, (little * left * 1.1) / gain)];
      break;
    }
  }
  const shots = [];
  for (let i = 1; i <= 30; i++) {
    await page.mouse.move(...way((share * i) / 30));
    await page.waitForTimeout(45);
    // Not at its end yet, so there was further to go than it seemed.
    if (i === 30) for (let t = share; t < 1 && Math.abs((await value()) - from) < left * 0.97; t += 0.03) await page.mouse.move(...way(Math.min(1, t)));
    if (i % 10 === 0) shots.push(await snap());
  }
  await page.mouse.up();
  return shots;
}

/** Where to press a control as it is right now. Playwright's own click waits for a button to hold still, and one that bobs on water never does. */
async function middleOf(control) {
  const box = await control.boundingBox();
  if (!box) throw new Error(`"${(await control.evaluate(describe)).name}" cannot be seen`);
  return [box.x + box.width / 2, box.y + box.height / 2];
}

/** Uses a control with the mouse and takes six pictures: before, on the way, and after. */
async function operate(stage, control) {
  const { page, snap } = stage;
  const is = await control.evaluate(describe);
  const idle = await snap();
  await page.waitForTimeout(500);
  const shots = [await snap()];
  if (!is.slides && !is.drags) {
    await page.mouse.click(...(await middleOf(control)));
    const from = Date.now();
    for (const ms of PRESSED_MS) {
      await page.waitForTimeout(Math.max(0, from + ms - Date.now()));
      shots.push(await snap());
    }
  } else {
    shots.push(...(await drag(stage, control, is)));
    await page.waitForTimeout(300);
    shots.push(await snap());
    await page.waitForTimeout(2000);
    shots.push(await snap());
  }
  const differs = await Promise.all(shots.slice(1).map((s) => changed(shots[0], s)));
  return { is, shots, byItself: await changed(idle, shots[0]), moved: Math.max(...differs) };
}

/** Runs inside the made page: how far everything that scrolls has gone, or null when nothing does. */
function scrolled() {
  const all = [document.scrollingElement, ...document.querySelectorAll("*")].filter((e) => e.scrollHeight > e.clientHeight + 8 && (e === document.scrollingElement || /auto|scroll/.test(getComputedStyle(e).overflowY)));
  return all.length ? all.reduce((sum, e) => sum + e.scrollTop, 0) : null;
}

/** Runs inside the made page: counts the swipes the browser takes away from the page's own controls. */
function countLost() {
  window.lostSwipes = 0;
  addEventListener("pointercancel", () => window.lostSwipes++, true);
}

/**
 * A finger on the screen. It is the browser that decides whether a swipe
 * belongs to a control or scrolls the page, exactly as on a phone. `held` is
 * asked just before the finger lets go.
 */
async function fingerOn(page) {
  const screen = await page.context().newCDPSession(page);
  const touch = (type, at) => screen.send("Input.dispatchTouchEvent", { type, touchPoints: at ? [{ x: at[0], y: at[1] }] : [] });
  return async (way, held = () => {}) => {
    await touch("touchStart", way(0));
    await page.waitForTimeout(40);
    for (let i = 1; i <= 14; i++) {
      await touch("touchMove", way(i / 14));
      await page.waitForTimeout(25);
    }
    const answer = await held();
    await touch("touchEnd");
    await page.waitForTimeout(250);
    return answer;
  };
}

/** Uses a control with a finger. Returns whether it answered. */
async function operateByFinger({ page, frame, swipe }, control) {
  const is = await control.evaluate(describe);
  if (!is.slides && !is.drags) await page.touchscreen.tap(...(await middleOf(control)));
  const up = is.now <= (is.min + is.max) / 2;
  const ways = async () => dragWays(await control.boundingBox(), { up, upright: is.upright, screen: page.viewportSize() });
  let answered = !is.slides;
  if (is.drags) await swipe((await ways())[0]);
  // Every way is a swipe of its own: once the page scrolls, the control gets nothing more.
  for (let i = 0; !answered && i < (await ways()).length; i++) {
    const lost = await frame.evaluate(() => window.lostSwipes);
    const now = await swipe((await ways())[i], () => nowOf(control));
    answered = now !== is.now && (await frame.evaluate(() => window.lostSwipes)) === lost;
    if (!answered) await control.evaluate(bringUp);
  }
  await page.waitForTimeout(1400);
  return answered;
}

/** Whether a thumb gets past what is on the screen: a swipe up or down must scroll it somewhere. */
async function letsPass({ page, frame, swipe }) {
  const { width, height } = page.viewportSize();
  const from = await frame.evaluate(scrolled);
  if (from === null) return true;
  for (const x of [0.5, 0.12, 0.88]) {
    for (const [a, b] of [[0.7, 0.35], [0.35, 0.7]]) {
      await swipe((t) => [width * x, height * (a + (b - a) * t)]);
      if (Math.abs((await frame.evaluate(scrolled)) - from) > 8) return true;
    }
  }
  return false;
}

/** Uses a control with the arrow keys. Returns whether it answered. */
async function operateByKey(control) {
  const is = await control.evaluate(describe);
  if (!is.slides) return true;
  const answered = async () => (await nowOf(control)) !== is.now;
  const up = is.now <= (is.min + is.max) / 2;
  for (const key of up ? ["ArrowRight", "ArrowUp"] : ["ArrowLeft", "ArrowDown"]) {
    // Asked after each press: a dial that goes round ends where it began.
    for (let i = 0; i < 40; i++) {
      await control.press(key);
      if (await answered()) return true;
    }
  }
  return false;
}

/** Runs inside the made page: the marks it carries. */
const readMarks = () => ({
  world: !!document.querySelector("[data-world]"),
  pause: !!document.querySelector("[data-pause]"),
  projects: [...document.querySelectorAll("[data-project]")].map((el) => ({ title: el.dataset.project, play: !!el.querySelector("[data-play]") || el.matches("[data-play]") })),
});

/** Finds what a visitor uses in a project: the section itself, or the first control in it. */
const playOf = (title) => [`[data-project=${JSON.stringify(title)}][data-play]`, `[data-project=${JSON.stringify(title)}] [data-play]`].join();

/**
 * Films everything, or one part: "first", "world", a project's title or
 * "phone". Returns { takes: [{ name, label, data }], problems }; each take is
 * one sheet of pictures, a JPEG as a Buffer. `oneByOne` is for a page that
 * draws slowly: three of them side by side would each run out of time.
 */
export async function filmPage(browser, address, brief, part = "all", { oneByOne = false } = {}) {
  const takes = [];
  const problems = [];
  const wants = (name) => part === "all" || part === name;
  const lively = !brief.answers.taste.includes("still");

  const take = async (stage, name, control, where) => {
    await goTo(stage, control);
    const { is, shots, byItself, moved } = await operate(stage, control);
    const how = is.slides || is.drags ? "before, three moments while it is dragged, just after, and 2 seconds later" : `before, then ${PRESSED_MS.map((ms) => ms / 1000).join(", ")} seconds after the press`;
    takes.push({ name, label: `${where}, using "${is.name}" on a desktop: ${how}`, data: await sheet(shots, { columns: 3, size: 640 }) });
    if (moved < NOTHING) problems.push(fail(`${where}: using "${is.name}" changes almost nothing on the screen`));
    else if (moved < byItself * 1.15) problems.push(look(`${where}: using "${is.name}" changes no more than what moves by itself`));
  };

  const opening = async (stage) => {
    const { page, frame, snap } = stage;
    if (wants("first")) {
      const from = Date.now();
      const shots = [];
      for (const ms of OPENING_MS) {
        await page.waitForTimeout(Math.max(0, from + ms - Date.now()));
        shots.push(await snap());
      }
      takes.push({ name: "first", label: `The first screen on a desktop, left alone: ${OPENING_MS.map((ms) => ms / 1000).join(", ")} seconds after it opened`, data: await sheet(shots, { columns: 3, size: 640 }) });
      const settled = shots.slice(1);
      const alive = Math.max(...(await Promise.all(settled.flatMap((a, i) => settled.slice(i + 1).map((b) => changed(a, b))))));
      if (lively && alive < 0.004) problems.push(fail("nothing moves on the first screen while a visitor looks at it"));
    }
    const marks = await frame.evaluate(readMarks);
    if (wants("world")) {
      if (marks.world) await take(stage, "world", frame.locator("[data-world]").first(), "The first screen");
      else problems.push(fail("no control carries data-world, so the first screen has nothing to use"));
    }
    if (part !== "all") return;
    if (marks.pause) {
      const pause = frame.locator("[data-pause]").first();
      await pause.evaluate((el) => el.scrollIntoView({ block: "center", behavior: "instant" }));
      await page.mouse.click(...(await middleOf(pause)));
      await frame.evaluate(settle);
      await page.waitForTimeout(1200);
      const before = await snap();
      await page.waitForTimeout(1200);
      if ((await changed(before, await snap())) > 0.004) problems.push(fail("something still moves after the data-pause button is pressed"));
    } else if (lively) problems.push(fail("no button carries data-pause, so nobody can stop what moves by itself"));
  };

  const projects = async (stage) => {
    const marks = await stage.frame.evaluate(readMarks);
    const missing = brief.titles.filter((t) => !marks.projects.some((p) => p.title === t));
    if (brief.titles.length - missing.length < Math.min(brief.titles.length, MAX_LIVE)) problems.push(fail(`no section carries data-project for ${missing.join(", ")}`));
    const idle = marks.projects.filter((p) => !p.play).map((p) => p.title);
    if (marks.projects.length - idle.length < Math.min(brief.titles.length, MAX_LIVE) && idle.length) problems.push(fail(`no control carries data-play inside ${idle.join(", ")}`));
    for (const { title } of marks.projects.filter((p) => p.play).slice(0, MAX_LIVE)) {
      if (wants(title)) await take(stage, title, stage.frame.locator(playOf(title)).first(), title);
    }
  };

  /** The control of the first screen, then the first one of each project that has one. */
  const controlsIn = async (frame) => {
    const marks = await frame.evaluate(readMarks);
    return [...(marks.world ? ["[data-world]"] : []), ...marks.projects.filter((p) => p.play).slice(0, MAX_LIVE).map((p) => playOf(p.title))];
  };

  const phone = async (opened) => {
    const { page, frame, snap } = opened;
    const stage = { ...opened, swipe: await fingerOn(page) };
    await frame.evaluate(countLost);
    await page.waitForTimeout(800);
    const shots = [await snap()];
    for (const at of await controlsIn(frame)) {
      const control = frame.locator(at).first();
      await goTo(stage, control);
      if (at !== "[data-world]") shots.push(await snap());
      const { name } = await control.evaluate(describe);
      if (!(await operateByFinger(stage, control))) problems.push(fail(`"${name}" does not answer a finger on a phone (without touch-action the browser takes the swipe to scroll the page)`));
      shots.push(await snap());
      if (!(await letsPass(stage))) problems.push(fail(`on a phone, a swipe beside "${name}" does not scroll the page, so a visitor is stuck there`));
    }
    takes.push({ name: "phone", label: "On a phone, 375 by 760: the first screen before and after a finger uses its control, then each project before and after", data: await sheet(shots, { columns: 7, size: 262 }) });
  };

  const keys = async (stage) => {
    for (const at of await controlsIn(stage.frame)) {
      const control = stage.frame.locator(at).first();
      if (!(await operateByKey(control))) problems.push(fail(`"${(await control.evaluate(describe)).name}" does not answer the arrow keys`));
    }
  };

  // Side by side, unless the page is slow. Each job gets a page nobody has touched, because some controls can be used only once.
  const films = [
    [wants("first") || wants("world"), "desktop", DESKTOP, opening],
    [part === "all" || brief.titles.includes(part), "desktop", DESKTOP, projects],
    [wants("phone"), "phone", PHONE, phone, keys],
  ].filter(([wanted]) => wanted);
  const film = async ([, view, screen, ...jobs]) => {
    const faults = new Set();
    for (const job of jobs) for (const what of await visit(browser, address, screen, job, LIMIT_MS)) faults.add(what);
    for (const what of faults) problems.push(fail(`${view}: ${what} (on film)`));
  };
  if (oneByOne) for (const f of films) await film(f);
  else await Promise.all(films.map(film));
  const order = ["first", "world", ...brief.titles, "phone"];
  return { takes: takes.sort((a, b) => order.indexOf(a.name) - order.indexOf(b.name)), problems };
}
