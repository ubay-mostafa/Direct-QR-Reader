if (!globalThis.__directQrReaderLoaded) {
  globalThis.__directQrReaderLoaded = true;

  const MIN_DRAG_PX = 10;
  const RESULT_TIMEOUT_MS = 6000;
  const COPIED_TIMEOUT_MS = 2000;

  const STYLES = `
    *, *::before, *::after {
      box-sizing: border-box;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
    }
    .overlay {
      position: fixed;
      inset: 0;
      z-index: 2147483647;
      background: rgba(0, 0, 0, 0.35);
      cursor: crosshair;
      user-select: none;
      touch-action: none;
    }
    .overlay.dragging {
      background: transparent;
    }
    .hint {
      position: fixed;
      top: 16px;
      left: 50%;
      transform: translateX(-50%);
      padding: 8px 14px;
      border-radius: 999px;
      background: rgba(17, 24, 39, 0.92);
      color: #f9fafb;
      font-size: 13px;
      line-height: 1.2;
      pointer-events: none;
      box-shadow: 0 4px 16px rgba(0, 0, 0, 0.3);
      white-space: nowrap;
    }
    .selection {
      position: fixed;
      display: none;
      border: 2px solid #38bdf8;
      background: transparent;
      border-radius: 4px;
      pointer-events: none;
      box-shadow: 0 0 0 9999px rgba(0, 0, 0, 0.35);
    }
    .result {
      position: fixed;
      z-index: 2147483647;
      min-width: min(320px, calc(100vw - 24px));
      max-width: min(520px, calc(100vw - 24px));
      max-height: calc(100vh - 24px);
      overflow-y: auto;
      padding: 20px 24px;
      border-radius: 14px;
      background: #111827;
      color: #f9fafb;
      border: 1px solid rgba(255, 255, 255, 0.14);
      box-shadow: 0 16px 36px rgba(0, 0, 0, 0.4);
      font-size: 18px;
      line-height: 1.5;
      text-align: left;
      cursor: pointer;
    }
    .result.error {
      background: #450a0a;
      border-color: rgba(248, 113, 113, 0.4);
      cursor: default;
    }
    .header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 16px;
      margin-bottom: 12px;
    }
    .title {
      font-size: 13px;
      font-weight: 600;
      letter-spacing: 0.05em;
      text-transform: uppercase;
      color: #9ca3af;
    }
    .result.error .title {
      color: #fca5a5;
    }
    .close {
      border: none;
      background: transparent;
      color: #9ca3af;
      font-size: 24px;
      line-height: 1;
      padding: 0 4px;
      cursor: pointer;
    }
    .close:hover {
      color: #ffffff;
    }
    .qr-text,
    .qr-link {
      display: block;
      font-size: 18px;
      font-weight: 500;
      word-break: break-word;
      white-space: pre-wrap;
      margin: 0;
    }
    .qr-link {
      color: #38bdf8;
      text-decoration: underline;
    }
    .qr-link:hover {
      color: #7dd3fc;
    }
    .footer {
      margin-top: 14px;
      padding-top: 10px;
      border-top: 1px solid rgba(255, 255, 255, 0.1);
      font-size: 14px;
      color: #9ca3af;
    }
    .footer.copied {
      color: #4ade80;
      font-weight: 600;
    }
  `;

  let host = null;
  let overlayActive = false;
  let overlayEl = null;
  let dragging = false;
  let startX = 0;
  let startY = 0;
  let selectionEl = null;
  let autoRemoveTimer = null;
  let currentRect = null;

  function createShadowHost() {
    const el = document.createElement("div");
    el.setAttribute("data-direct-qr-reader", "true");
    el.style.cssText =
      "position:fixed;top:0;left:0;width:0;height:0;z-index:2147483647;";
    const shadow = el.attachShadow({ mode: "closed" });
    const style = document.createElement("style");
    style.textContent = STYLES;
    shadow.appendChild(style);
    document.documentElement.appendChild(el);
    return { el, shadow };
  }

  function clearAutoRemove() {
    if (autoRemoveTimer !== null) {
      clearTimeout(autoRemoveTimer);
      autoRemoveTimer = null;
    }
  }

  function scheduleAutoRemove(ms) {
    clearAutoRemove();
    autoRemoveTimer = setTimeout(() => {
      closeAll();
    }, ms);
  }

  function getSafeHttpUrl(text) {
    try {
      const parsed = new URL(text.trim());
      if (parsed.protocol === "http:" || parsed.protocol === "https:") {
        return parsed.href;
      }
    } catch {
      // Not an absolute URL.
    }
    return null;
  }

  function waitForRepaint() {
    return new Promise((resolve) => {
      requestAnimationFrame(() => {
        requestAnimationFrame(() => {
          setTimeout(resolve, 25);
        });
      });
    });
  }

  function handleKeyDown(e) {
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      closeAll();
    }
  }

  function handleMouseMove(e) {
    if (!dragging || !selectionEl) return;

    const clampedX = Math.max(0, Math.min(e.clientX, window.innerWidth));
    const clampedY = Math.max(0, Math.min(e.clientY, window.innerHeight));

    const x = Math.min(startX, clampedX);
    const y = Math.min(startY, clampedY);
    const w = Math.abs(clampedX - startX);
    const h = Math.abs(clampedY - startY);

    currentRect = { x, y, w, h };

    selectionEl.style.left = `${x}px`;
    selectionEl.style.top = `${y}px`;
    selectionEl.style.width = `${w}px`;
    selectionEl.style.height = `${h}px`;
    selectionEl.style.display = "block";
  }

  async function handleMouseUp() {
    if (!dragging) return;
    dragging = false;

    window.removeEventListener("mousemove", handleMouseMove, true);
    window.removeEventListener("mouseup", handleMouseUp, true);

    const rect = currentRect;
    currentRect = null;

    if (!rect || rect.w < MIN_DRAG_PX || rect.h < MIN_DRAG_PX) {
      if (selectionEl) selectionEl.style.display = "none";
      if (overlayEl) overlayEl.classList.remove("dragging");
      return;
    }

    const region = {
      x: rect.x,
      y: rect.y,
      w: rect.w,
      h: rect.h,
      viewportW: window.innerWidth,
      viewportH: window.innerHeight
    };

    closeAll();
    await waitForRepaint();

    try {
      const response = await chrome.runtime.sendMessage({
        type: "SCAN_REGION",
        region
      });

      if (response?.ok && response.data) {
        showResult(response.data, region, false, response.bounds || null);
      } else {
        showResult(
          response?.error || "No QR code found in the selected area.",
          region,
          true
        );
      }
    } catch {
      showResult("Could not communicate with the extension. Try again.", region, true);
    }
  }

  function closeAll() {
    overlayActive = false;
    dragging = false;
    currentRect = null;
    overlayEl = null;
    selectionEl = null;

    clearAutoRemove();

    window.removeEventListener("mousemove", handleMouseMove, true);
    window.removeEventListener("mouseup", handleMouseUp, true);
    window.removeEventListener("keydown", handleKeyDown, true);

    if (host) {
      host.remove();
      host = null;
    }
  }

  function startOverlay() {
    closeAll();
    overlayActive = true;

    const created = createShadowHost();
    host = created.el;

    overlayEl = document.createElement("div");
    overlayEl.className = "overlay";

    const hint = document.createElement("div");
    hint.className = "hint";
    hint.textContent = "Draw a box around a QR code — press Esc to cancel";

    selectionEl = document.createElement("div");
    selectionEl.className = "selection";

    overlayEl.addEventListener("mousedown", (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      e.stopPropagation();

      dragging = true;
      startX = Math.max(0, Math.min(e.clientX, window.innerWidth));
      startY = Math.max(0, Math.min(e.clientY, window.innerHeight));
      currentRect = { x: startX, y: startY, w: 0, h: 0 };

      overlayEl.classList.add("dragging");
      selectionEl.style.left = `${startX}px`;
      selectionEl.style.top = `${startY}px`;
      selectionEl.style.width = "0px";
      selectionEl.style.height = "0px";
      selectionEl.style.display = "block";

      window.addEventListener("mousemove", handleMouseMove, true);
      window.addEventListener("mouseup", handleMouseUp, true);
    });

    created.shadow.append(overlayEl, hint, selectionEl);
    window.addEventListener("keydown", handleKeyDown, true);
  }

  function showResult(text, region, isError, qrBounds = null) {
    closeAll();

    const created = createShadowHost();
    host = created.el;

    const box = document.createElement("div");
    box.className = isError ? "result error" : "result";
    box.style.visibility = "hidden";

    const header = document.createElement("div");
    header.className = "header";

    const title = document.createElement("span");
    title.className = "title";
    title.textContent = isError ? "Scan failed" : "QR code result";

    const closeBtn = document.createElement("button");
    closeBtn.className = "close";
    closeBtn.type = "button";
    closeBtn.setAttribute("aria-label", "Close");
    closeBtn.textContent = "×";
    closeBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      closeAll();
    });

    header.append(title, closeBtn);
    box.appendChild(header);

    const safeUrl = !isError ? getSafeHttpUrl(text) : null;
    if (safeUrl) {
      const link = document.createElement("a");
      link.className = "qr-link";
      link.href = safeUrl;
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      link.textContent = text;
      link.addEventListener("click", (e) => e.stopPropagation());
      box.appendChild(link);
    } else {
      const content = document.createElement("div");
      content.className = "qr-text";
      content.textContent = text;
      box.appendChild(content);
    }

    if (!isError) {
      const footer = document.createElement("div");
      footer.className = "footer";
      footer.textContent = "Click this card to copy";
      box.appendChild(footer);

      box.addEventListener("click", () => {
        navigator.clipboard
          .writeText(text)
          .then(() => {
            footer.textContent = "Copied!";
            footer.classList.add("copied");
            scheduleAutoRemove(COPIED_TIMEOUT_MS);
          })
          .catch(() => {
            footer.textContent = "Copy blocked — select the text manually";
          });
      });
    }

    box.addEventListener("mouseenter", clearAutoRemove);
    box.addEventListener("mouseleave", () => scheduleAutoRemove(RESULT_TIMEOUT_MS));

    created.shadow.appendChild(box);

    box.style.left = "0px";
    box.style.top = "0px";
    const boxRect = box.getBoundingClientRect();
    const pad = 12;
    const gap = 12;

    let left;
    let top;

    if (!isError) {
      const target = qrBounds || region;
      const centerX = target.x + target.w / 2;
      left = Math.max(
        pad,
        Math.min(centerX - boxRect.width / 2, window.innerWidth - boxRect.width - pad)
      );

      const belowTop = target.y + target.h + gap;
      const aboveTop = target.y - boxRect.height - gap;

      if (belowTop + boxRect.height + pad <= window.innerHeight) {
        top = belowTop;
      } else if (aboveTop >= pad) {
        top = aboveTop;
      } else {
        left = Math.max(pad, (window.innerWidth - boxRect.width) / 2);
        top = Math.max(pad, (window.innerHeight - boxRect.height) / 2);
      }
    } else {
      const centerX = region.x + region.w / 2;
      const centerY = region.y + region.h / 2;
      left = Math.max(
        pad,
        Math.min(centerX - boxRect.width / 2, window.innerWidth - boxRect.width - pad)
      );
      top = Math.max(
        pad,
        Math.min(centerY - boxRect.height / 2, window.innerHeight - boxRect.height - pad)
      );
    }

    box.style.left = `${left}px`;
    box.style.top = `${top}px`;
    box.style.visibility = "visible";

    window.addEventListener("keydown", handleKeyDown, true);
    scheduleAutoRemove(RESULT_TIMEOUT_MS);
  }

  chrome.runtime.onMessage.addListener((message) => {
    if (message?.type === "TOGGLE_QR_SCANNER") {
      if (overlayActive) {
        closeAll();
      } else {
        startOverlay();
      }
    }
  });
}