"use client";

// A monthly budget for historic ingestions, so a big launch can't blow
// through a team's fair-use allowance. Stored in this browser only.
//
// It only counts launches made from this browser this calendar month.
// Real-time collection and launches made elsewhere also use the allowance,
// so the budget should be set below the team's full allowance.

import { useSyncExternalStore } from "react";
import type { QueueState } from "./store";

const KEY = "pulsar-console:historic-budget:v1";
export const DEFAULT_MONTHLY_BUDGET = 13_000_000;

const listeners = new Set<() => void>();

function read(): number {
  try {
    const raw = window.localStorage.getItem(KEY);
    const n = raw === null ? NaN : Number(raw);
    return Number.isFinite(n) && n >= 0 ? n : DEFAULT_MONTHLY_BUDGET;
  } catch {
    return DEFAULT_MONTHLY_BUDGET;
  }
}

export function setBudget(n: number) {
  try {
    window.localStorage.setItem(KEY, String(Math.max(0, Math.round(n))));
  } catch {
    // Blocked storage: nothing to persist to.
  }
  listeners.forEach((l) => l());
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  const onStorage = (e: StorageEvent) => e.key === KEY && listener();
  window.addEventListener("storage", onStorage);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("storage", onStorage);
  };
}

export function useBudget(): number {
  return useSyncExternalStore(subscribe, read, () => DEFAULT_MONTHLY_BUDGET);
}

// Estimated items from launches queued or sent this calendar month. Failed
// and cancelled launches never reached Pulsar, so they don't count.
export function launchedThisMonth(queue: QueueState, now = Date.now()): number {
  const d = new Date(now);
  const monthStart = new Date(d.getFullYear(), d.getMonth(), 1).getTime();
  const thisMonth = new Set(
    queue.batches.filter((b) => b.kind === "launch" && b.createdAt >= monthStart).map((b) => b.id),
  );
  return queue.items.reduce(
    (sum, i) =>
      i.kind === "launch" && thisMonth.has(i.batchId) && i.state !== "failed" && i.state !== "cancelled"
        ? sum + (i.estimate ?? 0)
        : sum,
    0,
  );
}

export function formatItems(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(n >= 10_000_000 ? 0 : 1)}M`;
  if (n >= 1_000) return `${Math.round(n / 1_000)}K`;
  return String(n);
}
