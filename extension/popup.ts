/// <reference lib="dom" />
/// <reference types="@types/chrome" />

/** Popup shown when the toolbar icon is clicked outside the iSKI sites. */

import { type Message, MSG, SITES } from "./messages.ts";

for (
  const button of document.querySelectorAll<HTMLButtonElement>(
    "button[data-site]",
  )
) {
  button.addEventListener("click", async () => {
    const site = button.dataset.site as keyof typeof SITES;
    await chrome.runtime.sendMessage(
      { type: MSG.openSite, site } satisfies Message,
    );
    globalThis.close();
  });
}
