// Contact details never reach the audit's model (lib/presence/audit/redact.mjs,
// docs/PRESENCE-AUDIT.md "Contact details"): what is replaced, what only
// looks like it and is left alone, and that it is quick on a long text.
import { test } from "node:test";
import assert from "node:assert/strict";
import { cpuTimer } from "./helpers/cpu-time.mjs";
import { redactContacts, redactDeep } from "../lib/presence/audit/redact.mjs";

const E = "[email address]";
const P = "[phone number]";

test("email addresses, written plainly or hidden from robots, become a placeholder", () => {
  for (const [text, want] of [
    ["ada@example.com", E],
    ["Mail ada.lovelace+jobs@mail.example.co.uk.", `Mail ${E}.`],
    ["<ada@example.com>, (ADA@EXAMPLE.COM)", `<${E}>, (${E})`],
    ["[write](mailto:ada@example.com?subject=hi)", `[write](mailto:${E}?subject=hi)`],
    ["https://x.example/?email=ada%40example.com&a=1", `https://x.example/?email=${E}&a=1`],
    ["jörg@müller.de", E],
    ["ada&#64;example.com ada&commat;example.com", `${E} ${E}`],
    ["ada [at] example [dot] com", E],
    ["ada(at)example.com", E],
    ["ada {at} mail {dot} example {dot} org", E],
    ["ada at example dot com", E],
    ["ada AT example DOT co DOT uk", E],
    ["Email: ada @ example.com", `Email: ${E}`],
    ["ada.lovelace @ example.com", E],
    ["ada\u200b@example.com", E],
    ["ada@example.com|grace@example.org", `${E}|${E}`],
  ])
    assert.equal(redactContacts(text), want, text);
});

test("phone numbers from many countries become a placeholder", () => {
  for (const phone of [
    "+1 (555) 123-4567", "+1 555 123 4567", "+15551234567", "(555) 123-4567", "555-123-4567", "555.123.4567", "555 123 4567", "1-555-123-4567", "5551234567", "555\u2011123\u20114567",
    "+44 20 7946 0958", "020 7946 0958", "07700 900123", "07700900123", "+44 (0)20 7946 0958", "0044 20 7946 0958",
    "+49 171 1234567", "0171/1234567", "+33 1 23 45 67 89", "01 23 45 67 89", "01.23.45.67.89", "+34 612 345 678", "612 345 678",
    "+91 98765 43210", "98765 43210", "9876543210", "+86 138 1234 5678", "138 1234 5678", "+55 (11) 98765-4321", "(11) 98765-4321", "+61 2 9374 4000", "+971 50 123 4567", "+65 6123 4567", "+47 22 12 34 56",
  ])
    for (const [text, want] of [[phone, P], [`Ada | ${phone} | London`, `Ada | ${P} | London`], [`Call ${phone}.`, `Call ${P}.`], [`${phone}, ada@example.com`, `${P}, ${E}`]]) assert.equal(redactContacts(text), want, text);
  for (const [text, want] of [
    ["Phone: 12 34 56 78", `Phone: ${P}`],
    ["Tel. 6123 4567", `Tel. ${P}`],
    ["M: 555 1234", `M: ${P}`],
    ["[call](tel:+15551234567)", `[call](tel:${P})`],
    ["https://wa.me/15551234567", `https://wa.me/${P}`],
    ["Phone555-123-4567", `Phone${P}`],
    ["Mobile5551234567London", `Mobile${P}London`],
    ["+1 555 123 4567 2019 - 2023 Acme", `${P} 2019 - 2023 Acme`],
    ["555-123-4567 2019 - 2023", `${P} 2019 - 2023`],
  ])
    assert.equal(redactContacts(text), want, text);
});

test("what only looks like contact details is left alone", () => {
  for (const text of [
    "2019 - 2023", "2019-2023", "2019\u20132023", "2019 to 2023", "01/2019 - 03/2021", "03.2019 - 04.2021", "01.02.2019 - 03.04.2021", "2019-04-01", "2023-01-15 10:30:00", "2024 2023 2022 2021", "Jan 2019 - Mar 2021", "Mobile 2019 - 2023", "Phone 2019-04 to 2020-05",
    "v1.20.0", "Node 22.11.0", "react@18.2.0", "@anthropic-ai/sdk@1.20.0", "192.168.100.200", "127.0.0.1:3000",
    "1,700+ portfolios", "2,000,000 users", "$1,200,000", "$250 000 000", "99.99% of 1,000,000 requests", "grew 300% from 2,000 to 8,000", "10+ years, 200+ clients", "1700+ portfolios in 2023", "0.05 0.001", "cut 1200 ms to 300 ms", "460x460px", "390 / 768 / 1440 px",
    "https://github.com/ada/engine/issues/5551234567", "https://example.com/2023-555-123-4567", "linkedin.com/in/ada-5551234567", "https://medium.com/@ada/notes-123",
    "git clone git@github.com:ada/engine.git", "49699333+dependabot[bot]@users.noreply.github.com", "logo@2x.png", "@ada on GitHub", "Engineer @ acme.com", "Full-stack developer at acme.com", "look at the dot on the map",
    "#5551234567", "I reply at any hour", "sha256 1c3981538563a1767c", "0111000000 01111111111",
    `Write to ${E} or ${P}.`,
  ])
    assert.equal(redactContacts(text), text);
});

test("running it twice changes nothing, facts are cleaned value by value, and a long text is quick", () => {
  const once = redactContacts("Ada, ada@example.com, +44 20 7946 0958");
  assert.equal(redactContacts(once), once);
  assert.deepEqual(redactDeep({ a: "Ada\n555-123-4567", b: ["ada@example.com", 5551234567, null], c: { d: true } }), { a: `Ada\n${P}`, b: [E, 5551234567, null], c: { d: true } });
  assert.equal(redactContacts(null), "");
  for (const unit of ["a", "a.", "1", "1 ", "0 1", "a at ", "a@", "+1 ", "email ", "1-", "a dot ", "(", "x_1 "]) {
    const used = cpuTimer();
    redactContacts(unit.repeat(Math.ceil(100_000 / unit.length)));
    const ms = used();
    assert.ok(ms < 1500, `${JSON.stringify(unit)} repeated took ${Math.round(ms)} ms of processor time`);
  }
});
