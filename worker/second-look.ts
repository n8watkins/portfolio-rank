// Tries, from Cloudflare's network, the sites GitHub's machine could not
// connect to (../pipeline/second-look.mjs): the health check counts such a
// site as failing only when neither network gets an answer. Hourly
// (./index.ts); one indexed read when nobody asked.
import { answerSecondLooks } from "../pipeline/second-look.mjs";
import type { Client } from "@libsql/client";

export async function secondLookTick(scheduledTime: number, deps: { db: Pick<Client, "execute" | "batch">; fetchImpl?: typeof fetch }) {
  const out = await answerSecondLooks(deps.db, { now: new Date(scheduledTime), ...(deps.fetchImpl ? { fetchImpl: deps.fetchImpl } : {}) });
  if (out.asked) console.log(JSON.stringify({ event: "second_look", ...out }));
  if (out.offline) throw new Error(`second look: none of ${out.asked} sites nor the control address answered; nothing recorded`);
  return out;
}
