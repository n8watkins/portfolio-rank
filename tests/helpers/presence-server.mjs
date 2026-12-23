// A second server on the test run's own build with the presence profile
// switched on, for tests that compare the site with it on and off
// (tests/legal-pages.test.mjs, tests/account-api.test.mjs). The run's own
// server has it off, as production does. `env` adds or changes variables.
import net from "node:net";
import { spawn } from "node:child_process";

const freePort = () =>
  new Promise((ok, no) => {
    const s = net.createServer();
    s.once("error", no);
    s.listen(0, "127.0.0.1", () => {
      const { port } = s.address();
      s.close(() => ok(port));
    });
  });

/** @returns {Promise<{ base: string, stop: () => void }>} */
export async function startWithProfileOn(env = {}) {
  const port = await freePort();
  const base = `http://localhost:${port}`;
  const server = spawn(process.execPath, ["node_modules/next/dist/bin/next", "start", "-p", String(port)], {
    env: { ...process.env, PRESENCE_PROFILE_ENABLED: "true", PRESENCE_OPEN: "true", PORT: String(port), E2E_BASE_URL: base, SITE_URL: base, ...env },
    stdio: "ignore",
    detached: true,
  });
  const stop = () => {
    try {
      process.kill(-server.pid);
    } catch {}
  };
  for (let i = 0; i < 90; i++) {
    if (await fetch(`${base}/`).then(() => true, () => false)) return { base, stop };
    await new Promise((r) => setTimeout(r, 1000));
  }
  stop();
  throw new Error("the server with the presence profile on did not start");
}
