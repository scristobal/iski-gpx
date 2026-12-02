/// <reference types="@types/chrome" />

/**
 * Background worker: clicking the toolbar icon toggles the export panel on an
 * iSKI page. Anywhere else (no content script answers), a small popup offers
 * to open iski.cc or iski.app, and the panel opens there once the page loads.
 * Uses no permissions.
 */

import { type HelloReply, type Message, MSG, SITES } from "./messages.ts";

/** Tabs opened from the popup whose panel should open on load. */
const openPanelOnLoad = new Set<number>();

async function openSite(site: keyof typeof SITES) {
  const tab = await chrome.tabs.create({ url: SITES[site] });
  if (tab.id !== undefined) openPanelOnLoad.add(tab.id);
}

export async function onActionClicked(tab: chrome.tabs.Tab) {
  if (tab.id === undefined) return;
  try {
    await chrome.tabs.sendMessage(
      tab.id,
      { type: MSG.toggle } satisfies Message,
    );
  } catch {
    // Not an iSKI page, or one opened before the extension was installed.
    await chrome.action.setPopup({ tabId: tab.id, popup: "popup.html" });
    try {
      await chrome.action.openPopup({ windowId: tab.windowId });
    } catch {
      await openSite("iski.app"); // browsers without openPopup
    }
  }
}

chrome.action.onClicked.addListener(onActionClicked);

chrome.runtime.onMessage.addListener(
  (msg: Message, sender, sendResponse: (r?: HelloReply) => void) => {
    const tabId = sender.tab?.id;
    if (msg.type === MSG.hello && tabId !== undefined) {
      // An iSKI page: clicks toggle its panel again, and the badge shows we're active.
      chrome.action.setPopup({ tabId, popup: "" });
      chrome.action.setBadgeBackgroundColor({ tabId, color: "#0a5cc2" });
      chrome.action.setBadgeText({ tabId, text: "⬇" });
      sendResponse({ openPanel: openPanelOnLoad.delete(tabId) });
    } else if (msg.type === MSG.openSite && msg.site in SITES) {
      openSite(msg.site).finally(() => sendResponse());
      return true; // async response
    }
  },
);

// For the headless load test (see the chrome-extension skill).
(globalThis as { iskiExportOnActionClicked?: unknown })
  .iskiExportOnActionClicked = onActionClicked;
