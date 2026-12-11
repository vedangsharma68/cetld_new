"use client";

import { type RefObject, useEffect } from "react";

const controlSelector =
  "button:not(:disabled),input:not(:disabled),select:not(:disabled),textarea:not(:disabled),a[href],summary";

// Port of the deployed launcher clearance and scroll visibility behavior.
export function useAssistantClearance(
  root: RefObject<HTMLDivElement | null>,
  content: RefObject<HTMLDivElement | null>,
  launcher: RefObject<HTMLAnchorElement | null>,
  pathname: string,
) {
  useEffect(() => {
    const shell = root.current;
    const viewport = content.current;
    const button = launcher.current;
    if (!shell || !viewport || !button) return;

    const mobile = matchMedia("(max-width: 800px)");
    let frame = 0;
    let idleTimer = 0;
    let previousY = viewport.scrollTop;
    function update() {
      if (!shell || !viewport || !button || !mobile.matches || frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        if (shell.classList.contains("assistant-fab-hidden")) return;
        const area = button.getBoundingClientRect();
        if (!area.height) return;
        const shift =
          parseFloat(button.style.getPropertyValue("--assistant-fab-shift")) ||
          0;
        const anchor = area.top - shift;
        const limit = Math.max(
          viewport.getBoundingClientRect().top,
          anchor - 96,
        );
        const obstacles = Array.from(viewport.querySelectorAll(controlSelector))
          .flatMap((control) => {
            const bounds = control.getBoundingClientRect();
            return bounds.width &&
              bounds.height &&
              bounds.left < area.right &&
              bounds.right > area.left &&
              bounds.top < anchor + area.height &&
              bounds.bottom > limit &&
              getComputedStyle(control).visibility === "visible"
              ? [bounds]
              : [];
          })
          .sort((a, b) => b.bottom - a.bottom);
        let top = anchor;
        for (const bounds of obstacles) {
          if (bounds.bottom <= top) break;
          if (bounds.top < top + area.height)
            top = bounds.top - area.height - 4;
        }
        const fits = top >= limit;
        button.style.setProperty(
          "--assistant-fab-shift",
          `${fits ? top - anchor : 0}px`,
        );
        button.classList.toggle("assistant-fab-obscured", !fits);
      });
    }
    function reveal() {
      shell?.classList.remove("assistant-fab-hidden");
      update();
    }
    function reset() {
      previousY = viewport?.scrollTop ?? 0;
      clearTimeout(idleTimer);
      reveal();
    }
    function scroll() {
      if (!shell || !viewport || !mobile.matches) return;
      const y = Math.max(
        0,
        Math.min(
          viewport.scrollTop,
          viewport.scrollHeight - viewport.clientHeight,
        ),
      );
      if (y > previousY) shell.classList.add("assistant-fab-hidden");
      if (y < previousY) reveal();
      previousY = y;
      clearTimeout(idleTimer);
      if (y <= 64) idleTimer = window.setTimeout(reveal, 160);
    }
    const page = viewport.firstElementChild;
    const resize = new ResizeObserver(update);
    if (page) resize.observe(page);
    const changes = new MutationObserver(update);
    changes.observe(viewport, { childList: true, subtree: true });
    viewport.addEventListener("scroll", scroll, { passive: true });
    window.addEventListener("resize", update, { passive: true });
    mobile.addEventListener("change", reset);
    reset();
    return () => {
      clearTimeout(idleTimer);
      cancelAnimationFrame(frame);
      resize.disconnect();
      changes.disconnect();
      viewport.removeEventListener("scroll", scroll);
      window.removeEventListener("resize", update);
      mobile.removeEventListener("change", reset);
    };
  }, [root, content, launcher, pathname]);
}
