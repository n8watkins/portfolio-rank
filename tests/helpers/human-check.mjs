// A stand-in for Cloudflare's "are you a person?" widget (Turnstile) in a test
// browser: components/ui/Turnstile.tsx uses an existing window.turnstile
// instead of loading Cloudflare's script. It acts as the real one does with
// appearance "interaction-only" (measured with Cloudflare's test keys on
// 2026-12-25): its element is never empty but takes no room until it asks for
// a tick, a 65 px box comes just after that and stays after the tick, and a
// reset folds it away.
import assert from "node:assert/strict";

/** Longer than a request waits for a check that asks nothing (QUIET_WAIT in components/ui/useHumanCheck.tsx). */
export const PAST_THE_QUIET_WAIT = 20_000;
/** Longer than a request waits for the box to be ticked (TICK_WAIT there). */
export const PAST_THE_TICK_WAIT = 130_000;

/**
 * Leaves for another page through the site's menu (the header, or the phone's
 * tab bar and its More). Without a page load, as a visitor does: the footer's
 * links load the page, which drops everything by itself and proves nothing.
 */
export async function leaveFor(page, link, path) {
  await page.evaluate(() => (window.__sameVisit = true));
  const menu = page.getByRole("navigation", { name: "Main" });
  const direct = menu.getByRole("link", { name: link, exact: true });
  if (await direct.count()) await direct.click();
  else {
    await menu.getByRole("button", { name: "More" }).click();
    await page.getByRole("dialog", { name: "More" }).getByRole("link", { name: link, exact: true }).click();
  }
  await page.waitForURL((url) => url.pathname === path);
  assert.equal(await page.evaluate(() => window.__sameVisit), true, "the page was not loaded again");
}

/**
 * Puts the stand-in into every page `page` opens, with a clock the test can
 * move (`later`). It asks nothing and gives no token by itself.
 */
export async function standInCheck(page) {
  await page.clock.install();
  await page.addInitScript(() => {
    window.__check = { resets: 0, live: null };
    window.turnstile = {
      render(el, opts) {
        const answer = document.createElement("input");
        answer.type = "hidden";
        el.append(answer);
        window.__check.live = { el, opts, id: `w${Math.random()}` };
        return window.__check.live.id;
      },
      reset() {
        window.__check.resets++;
        window.__check.live.el.querySelector("[data-check-box]")?.remove();
      },
      // As the real one: its box goes and none of its callbacks run again.
      remove(id) {
        if (window.__check.live?.id !== id) return;
        window.__check.live.el.replaceChildren();
        window.__check.live = null;
      },
    };
  });
  return {
    /** Waits until the form has put its widget in the page. */
    started: () => page.waitForFunction(() => window.__check.live),
    /** Waits until the form has taken it away again. */
    gone: () => page.waitForFunction(() => !window.__check.live),
    running: () => page.evaluate(() => window.__check.live !== null),
    /** Cloudflare wants a tick: says so, then unfolds its box. */
    ask: () =>
      page.evaluate(() => {
        const { el, opts } = window.__check.live;
        opts["before-interactive-callback"]();
        const box = document.createElement("div");
        box.dataset.checkBox = "";
        box.textContent = "Verify you are human";
        box.style.cssText = "width:300px;max-width:100%;height:65px;box-sizing:border-box;border:1px solid #888;padding:20px;font:14px sans-serif;text-align:left";
        el.append(box);
      }),
    /** The visitor ticks the box, or a check that asked nothing passes. */
    pass: (token = "a-token") => page.evaluate((t) => window.__check.live.opts.callback(t), token),
    /** The widget couldn't run. */
    fail: () => page.evaluate(() => window.__check.live.opts["error-callback"]()),
    /**
     * Moves the page's clock on. A test hears of a request a few milliseconds
     * after it left, too late for a "nothing was sent" on the next line, so
     * this asks for a small file as well, which it hears of after the others.
     */
    later: async (ms) => {
      await page.clock.runFor(ms);
      await page.evaluate(() => fetch("/robots.txt"));
    },
    resets: () => page.evaluate(() => window.__check.resets),
    /** Waits for the form to start its widget over for the nth time. */
    startedOver: (n) => page.waitForFunction((n) => window.__check.resets === n, n),
  };
}
