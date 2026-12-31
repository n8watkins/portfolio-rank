// Replays a recorded fixture (n8watkins.json) in place of the network, for
// the presence audit's tests. An address that was not recorded throws, so a
// test never reaches a real service and a new request shows up as a failure.
import fs from "node:fs";

export const fixture = JSON.parse(fs.readFileSync(new URL("./n8watkins.json", import.meta.url), "utf8"));

// What the audit asks for since the recording was made: the READMEs of
// repositories that are not pinned, and the links in the READMEs. Not
// recorded: made up here, so that the recording itself stays what was seen.
for (const name of ["pulse", "RiverwoodRanch2.0", "tube-vault", "tl-dw", "voicedock", "solara"]) {
  fixture.responses[`GET https://api.github.com/repos/${fixture.login}/${name}/readme`] = { status: 200, body: `# ${name}\nA README made up for the tests.\n` };
}
for (const url of ["https://www.youtube.com/@n8watkins", "https://openping.n8builds.dev/#pricing", "https://github.com/ggml-org/whisper.cpp", "https://techforpros.com", "https://github.com/emmabostian", "https://twitter.com/ASpittel", "https://twitter.com/ASpittel/status/1171604728951779328", "https://n8builds.dev/blog/making-a-giant-list-fun-to-browse"]) {
  fixture.responses[`HEAD ${url}`] = { status: 200 };
}

/** A Response, or a stand-in for the statuses the Response constructor refuses (LinkedIn's 999). */
function answer(/** @type {{ status: number, body?: string }} */ r, /** @type {string} */ method) {
  if (r.status < 200 || r.status > 599) return /** @type {Response} */ (/** @type {unknown} */ ({ status: r.status, ok: false, body: null, headers: new Headers() }));
  return new Response(method === "HEAD" || r.status === 204 ? null : (r.body ?? ""), { status: r.status });
}

/** The fetchers the audit takes, answering from the recording. `requests` collects what was asked. */
export function replay(responses = fixture.responses) {
  /** @type {string[]} */
  const requests = [];
  const find = (/** @type {string} */ method, /** @type {string} */ url) => {
    const key = `${method} ${url}`;
    requests.push(key);
    if (!(key in responses)) throw new Error(`not in the recording: ${key}`);
    return responses[key];
  };
  return {
    requests,
    /** @type {import("../../../lib/presence/audit/types").SiteFetcher} */
    fetcher: async (url, { method = "GET" }) => {
      const r = find(method, url);
      return r ? { res: answer(r, method), finalUrl: r.finalUrl ?? url } : null;
    },
    fetchImpl: /** @type {typeof fetch} */ (
      async (url, init = {}) => {
        const r = find(init.method ?? "GET", String(url));
        return r ? answer(r, init.method ?? "GET") : new Response("", { status: 404 });
      }
    ),
  };
}
