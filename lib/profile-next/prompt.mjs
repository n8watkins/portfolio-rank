// The recommendations as a prompt for an AI coding tool. On its own, with no
// imports, so the page's "Copy N as a prompt" button (a client component)
// builds the prompt for the ticked recommendations without pulling the
// report's code into the browser.

/**
 * What was checked, when, and each change with what "done" looks like.
 * @param {{ url: string, checkedOn: string | null, items: string[] }} p
 */
export function fixPrompt({ url, checkedOn, items }) {
  const addr = String(url).replace(/\/$/, "");
  const head = `My portfolio at ${addr} was checked${checkedOn ? ` on ${checkedOn}` : ""}. Please make the changes below in its code. Each says what was found and what done looks like. Do not change anything else, and tell me which files you changed.`;
  return `${head}\n\n${items.map((t, i) => `${i + 1}. ${t}`).join("\n\n") || "Nothing was found to fix."}`;
}
