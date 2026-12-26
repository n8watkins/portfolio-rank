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
const LIMIT_MS = 150_000;

const OPENING_MS = [400, 1000, 2000, 4000, 6000, 8000];
const PRESSED_MS = [250, 800, 1600, 2800, 4400];
/** Less of the screen than this changing is nothing a visitor would notice. */
const NOTHING = 0.01;

/** Runs inside the made page: scrolls until a control and the largest drawing beside it are on screen, together when they fit. */
function bringUp(el) {
  const around = el.closest("[data-project]") ?? el.parentElement;
  const size = (n) => n.getBoundingClientRect();
  const drawing = [...around.querySelectorAll("canvas,svg,img")].sort((a, b) => size(b).width * size(b).height - size(a).width * size(a).height)[0] ?? el;
  el.scrollIntoView({ block: "center", behavior: "instant" });
  const [a, b] = [size(el), size(drawing)];
  const [top, bottom] = [Math.min(a.top, b.top), Math.max(a.bottom, b.bottom)];
  if (bottom - top > innerHeight) return;
  let mover = el.parentElement;
  while (mover && !(/auto|scroll/.test(getComputedStyle(mover).overflowY) && mover.scrollHeight > mover.clientHeight)) mover = mover.parentElement;
  (mover ?? document.scrollingElement).scrollBy({ top: (top + bottom - innerHeight) / 2, behavior: "instant" });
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

const lengthOf = (way) => Array.from({ length: 20 }, (_, i) => Math.hypot(way((i + 1) / 20)[0] - way(i / 20)[0], way((i + 1) / 20)[1] - way(i / 20)[1])).reduce((a, b) => a + b);
const PULL_PX = 48;

/**
 * Drags a control from one end to the other, and takes a picture at each
 * third. It pulls a little each way first and follows the one the control
 * answers to, as a visitor would, all without letting go.
 */
async function drag({ page, snap }, control, is) {
  const up = is.now <= (is.min + is.max) / 2;
  const value = async () => (await control.evaluate(describe)).now;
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

/** Uses a control with the mouse and takes six pictures: before, on the way, and after. */
async function operate(stage, control) {
  const { page, snap } = stage;
  const is = await control.evaluate(describe);
  const idle = await snap();
  await page.waitForTimeout(500);
  const shots = [await snap()];
  if (!is.slides && !is.drags) {
    await control.click({ timeout: 3000 });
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

/** Uses a control the way somebody on a phone or a keyboard does. Returns whether it answered. */
async function operateByKey({ page }, control) {
  const is = await control.evaluate(describe);
  if (!is.slides) {
    if (is.drags) return true;
    await control.click({ timeout: 3000 });
    await page.waitForTimeout(1500);
    return true;
  }
  const up = is.now <= (is.min + is.max) / 2;
  let now = is.now;
  for (const key of up ? ["ArrowRight", "ArrowUp"] : ["ArrowLeft", "ArrowDown"]) {
    for (let i = 0; i < 40; i++) await control.press(key, { timeout: 3000 });
    now = (await control.evaluate(describe)).now;
    if (now !== is.now) break;
  }
  await page.waitForTimeout(1200);
  return now !== is.now;
}

/** Runs inside the made page: the marks it carries. */
const readMarks = () => ({
  world: !!document.querySelector("[data-world]"),
  pause: !!document.querySelector("[data-pause]"),
  projects: [...document.querySelectorAll("[data-project]")].map((el) => ({ title: el.dataset.project, play: !!el.querySelector("[data-play]") || el.matches("[data-play]") })),
});

/**
 * Films everything, or one part: "first", "world", a project's title or
 * "phone". Returns { takes: [{ name, label, data }], problems }; each take is
 * one sheet of pictures, a JPEG as a Buffer.
 */
export async function filmPage(browser, address, brief, part = "all") {
  const takes = [];
  const problems = [];
  const wants = (name) => part === "all" || part === name;
  const lively = !brief.answers.taste.includes("still");

  const take = async (stage, name, control, where) => {
    await control.evaluate(bringUp);
    await stage.frame.evaluate(settle);
    await stage.page.waitForTimeout(500);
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
      const alive = Math.max(await changed(shots[2], shots[4]), await changed(shots[3], shots[5]));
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
      await pause.click({ timeout: 3000 });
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
    if (idle.length) problems.push(fail(`no control carries data-play inside ${idle.join(", ")}`));
    for (const { title } of marks.projects.filter((p) => p.play).slice(0, MAX_LIVE)) {
      if (wants(title)) await take(stage, title, stage.frame.locator(`[data-project=${JSON.stringify(title)}]`).locator("[data-play]").first(), title);
    }
  };

  const phone = async (stage) => {
    const { page, frame, snap } = stage;
    await page.waitForTimeout(800);
    const shots = [await snap()];
    const marks = await frame.evaluate(readMarks);
    const controls = [...(marks.world ? ["[data-world]"] : []), ...marks.projects.filter((p) => p.play).slice(0, MAX_LIVE).map((p) => `[data-project=${JSON.stringify(p.title)}] [data-play]`)];
    for (const at of controls) {
      const control = frame.locator(at).first();
      await control.evaluate(bringUp);
      await frame.evaluate(settle);
      await page.waitForTimeout(400);
      if (at !== "[data-world]") shots.push(await snap());
      if (!(await operateByKey(stage, control))) problems.push(fail(`"${(await control.evaluate(describe)).name}" does not answer the arrow keys`));
      shots.push(await snap());
    }
    takes.push({ name: "phone", label: "On a phone, 375 by 760: the first screen before and after its control is used, then each project before and after", data: await sheet(shots, { columns: 7, size: 262 }) });
  };

  // Side by side, each from a page nobody has touched.
  const films = [
    [wants("first") || wants("world"), "desktop", DESKTOP, opening],
    [part === "all" || brief.titles.includes(part), "desktop", DESKTOP, projects],
    [wants("phone"), "phone", PHONE, phone],
  ].filter(([wanted]) => wanted);
  for (const faults of await Promise.all(films.map(async ([, view, screen, job]) => (await visit(browser, address, screen, job, LIMIT_MS)).map((w) => `${view}: ${w} (on film)`)))) problems.push(...faults.map(fail));
  const order = ["first", "world", ...brief.titles, "phone"];
  return { takes: takes.sort((a, b) => order.indexOf(a.name) - order.indexOf(b.name)), problems };
}
