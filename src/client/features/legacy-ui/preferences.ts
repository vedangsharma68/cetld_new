"use client";

import { useSyncExternalStore } from "react";

const preferenceEvent = "cetld:preference";

function subscribePreference(callback: () => void) {
  window.addEventListener(preferenceEvent, callback);
  window.addEventListener("storage", callback);
  return () => {
    window.removeEventListener(preferenceEvent, callback);
    window.removeEventListener("storage", callback);
  };
}

function readPreference(key: string) {
  try {
    return localStorage.getItem(key) ?? "";
  } catch {
    return "";
  }
}

export function writePreference(key: string, value: string) {
  try {
    localStorage.setItem(key, value);
    window.dispatchEvent(new Event(preferenceEvent));
  } catch {
    // Storage may be unavailable in private or restricted web views.
  }
}

export function usePreference(key: string) {
  return useSyncExternalStore(
    subscribePreference,
    () => readPreference(key),
    () => "",
  );
}
