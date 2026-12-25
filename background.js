if (typeof window === "undefined") {
  globalThis.window = globalThis;
}
importScripts("jsQR.js");

const BADGE_RESET_MS = 3000;
const DEFAULT_TITLE = "Direct QR Reader";

function showRestrictedBadge(tabId) {
  chrome.action.setBadgeText({ tabId, text: "!" }).catch(() => {});
  chrome.action.setBadgeBackgroundColor({ tabId, color: "#D93025" }).catch(() => {});
  chrome.action
    .setTitle({
      tabId,
      title: "Direct QR Reader cannot run on this browser-restricted page."
    })
    .catch(() => {});

  setTimeout(() => {
    chrome.action.setBadgeText({ tabId, text: "" }).catch(() => {});
    chrome.action.setTitle({ tabId, title: DEFAULT_TITLE }).catch(() => {});
  }, BADGE_RESET_MS);
}

chrome.action.onClicked.addListener(async (tab) => {
  if (!tab?.id) return;

  try {
    await chrome.tabs.sendMessage(tab.id, { type: "TOGGLE_QR_SCANNER" });
  } catch {
    try {
      await chrome.scripting.executeScript({
        target: { tabId: tab.id },
        files: ["content.js"]
      });
      await chrome.tabs.sendMessage(tab.id, { type: "TOGGLE_QR_SCANNER" });
    } catch {
      showRestrictedBadge(tab.id);
    }
  }
});

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (sender.id !== chrome.runtime.id) return false;
  if (message?.type !== "SCAN_REGION") return false;

  const tab = sender.tab;
  const region = message.region;

  if (
    typeof tab?.windowId !== "number" ||
    !region ||
    !Number.isFinite(region.x) ||
    !Number.isFinite(region.y) ||
    !Number.isFinite(region.w) ||
    !Number.isFinite(region.h) ||
    !Number.isFinite(region.viewportW) ||
    !Number.isFinite(region.viewportH) ||
    region.w <= 0 ||
    region.h <= 0 ||
    region.viewportW <= 0 ||
    region.viewportH <= 0
  ) {
    sendResponse({ ok: false, error: "Invalid scan region." });
    return false;
  }

  (async () => {
    let bitmap;
    try {
      if (typeof jsQR !== "function") {
        throw new Error("QR decoder library (jsQR.js) is missing or incomplete.");
      }

      const dataUrl = await chrome.tabs.captureVisibleTab(tab.windowId, {
        format: "png"
      });

      const response = await fetch(dataUrl);
      const blob = await response.blob();
      bitmap = await createImageBitmap(blob);

      const scaleX = bitmap.width / region.viewportW;
      const scaleY = bitmap.height / region.viewportH;

      const sx = Math.max(0, Math.min(Math.round(region.x * scaleX), bitmap.width - 1));
      const sy = Math.max(0, Math.min(Math.round(region.y * scaleY), bitmap.height - 1));
      const sw = Math.max(1, Math.min(Math.round(region.w * scaleX), bitmap.width - sx));
      const sh = Math.max(1, Math.min(Math.round(region.h * scaleY), bitmap.height - sy));

      const canvas = new OffscreenCanvas(sw, sh);
      const ctx = canvas.getContext("2d", { willReadFrequently: true });
      if (!ctx) {
        throw new Error("Could not initialize image canvas.");
      }

      ctx.drawImage(bitmap, sx, sy, sw, sh, 0, 0, sw, sh);
      const imageData = ctx.getImageData(0, 0, sw, sh);

      const code = jsQR(imageData.data, imageData.width, imageData.height, {
        inversionAttempts: "attemptBoth"
      });

      if (code?.data) {
        let bounds = null;
        const loc = code.location;
        if (
          loc?.topLeftCorner &&
          loc?.topRightCorner &&
          loc?.bottomRightCorner &&
          loc?.bottomLeftCorner
        ) {
          const pts = [
            loc.topLeftCorner,
            loc.topRightCorner,
            loc.bottomRightCorner,
            loc.bottomLeftCorner
          ];
          const minX = Math.min(...pts.map((p) => p.x));
          const maxX = Math.max(...pts.map((p) => p.x));
          const minY = Math.min(...pts.map((p) => p.y));
          const maxY = Math.max(...pts.map((p) => p.y));

          if ([minX, maxX, minY, maxY].every(Number.isFinite)) {
            bounds = {
              x: (sx + minX) / scaleX,
              y: (sy + minY) / scaleY,
              w: Math.max(0, (maxX - minX) / scaleX),
              h: Math.max(0, (maxY - minY) / scaleY)
            };
          }
        }
        sendResponse({ ok: true, data: code.data, bounds });
      } else {
        sendResponse({ ok: false, error: "No QR code found in the selected area." });
      }
    } catch (err) {
      sendResponse({
        ok: false,
        error: err instanceof Error ? err.message : "Failed to scan the selected area."
      });
    } finally {
      if (bitmap) bitmap.close();
    }
  })();

  return true;
});