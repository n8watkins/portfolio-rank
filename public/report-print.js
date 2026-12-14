// The report card's buttons (lib/report-card.mjs): "Save as PDF" opens the
// browser's print, and each "Copy" puts an instruction (or all of them, as one
// prompt) on the clipboard. A file of its own, not onclick attributes: the CSP
// allows no inline event handlers (script-src-attr 'none', next.config.ts).
document.querySelector("button.print")?.addEventListener("click", () => window.print());
for (const button of document.querySelectorAll("button[data-copy]")) {
  const label = button.querySelector("span");
  const was = label?.textContent ?? "";
  button.addEventListener("click", async () => {
    const from = document.getElementById(button.getAttribute("data-copy") ?? "");
    const text = from ? ("value" in from ? from.value : from.textContent) : "";
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      // No clipboard (an insecure page, or refused): select the text so it can be copied by hand.
      const range = document.createRange();
      range.selectNodeContents(from);
      const sel = window.getSelection();
      sel?.removeAllRanges();
      sel?.addRange(range);
      return;
    }
    button.setAttribute("data-done", "");
    if (label) label.textContent = "Copied";
    setTimeout(() => {
      button.removeAttribute("data-done");
      if (label) label.textContent = was;
    }, 1800);
  });
}
