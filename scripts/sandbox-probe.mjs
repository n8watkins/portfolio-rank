// TEMPORARY (.github/workflows/sandbox-probe.yml): starts Chromium exactly as
// the capture does and says what its processes run under.
import fs from "node:fs";
import http from "node:http";
import { chromium } from "playwright";
import { captureLaunch } from "../lib/presence/audit/capture.mjs";

const site = http.createServer((_req, res) => res.end("<h1>probe</h1>")).listen(0, "127.0.0.1");
await new Promise((ok) => site.once("listening", ok));
const { proxy: _proxy, ...options } = captureLaunch("http://127.0.0.1:9");
const server = await chromium.launchServer(options);
const browser = await chromium.connect(server.wsEndpoint());
const page = await browser.newPage();
await page.goto(`http://127.0.0.1:${site.address().port}/`);
console.log("page:", await page.textContent("h1"), "screenshot bytes:", (await page.screenshot()).length);
const field = (pid, name) => new RegExp(`^${name}:\\s*(.*)$`, "m").exec(fs.readFileSync(`/proc/${pid}/status`, "utf8"))?.[1];
const pids = fs.readdirSync("/proc").filter((n) => /^\d+$/.test(n));
const family = [String(server.process().pid)];
for (let i = 0; i < family.length; i++) {
  for (const pid of pids) {
    try {
      if (field(pid, "PPid") === family[i]) family.push(pid);
    } catch {}
  }
}
for (const pid of family) {
  let environ;
  try {
    environ = `readable (${fs.readFileSync(`/proc/${pid}/environ`).length})`;
  } catch (e) {
    environ = e.code;
  }
  console.log(pid, field(pid, "Name"), "seccomp:", field(pid, "Seccomp"), "filters:", field(pid, "Seccomp_filters"), "pid namespaces:", field(pid, "NSpid").split(/\s+/).length, "environ:", environ);
}
await browser.close();
await server.close();
site.close();
