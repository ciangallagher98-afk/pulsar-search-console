"use client";

// The background job queue's state (historic previews, launches and
// go-live starts). It lives in localStorage so it
// survives navigating between pages and reloading, and every open tab sees
// the same queue (only one tab actually sends jobs — see runner.tsx).

import { useSyncExternalStore } from "react";
import { TRANSIENT_STATUSES } from "@/lib/pulsar/historic-status";
import { FINISHED_INGESTION_STATUSES } from "@/lib/pulsar/job-pacing";
import type {
  Historic,
  HistoricAvailableAction,
  HistoricCategory,
  HistoricStatus,
} from "@/lib/pulsar/types";

export type ItemState = "queued" | "sending" | "sent" | "failed" | "cancelled";

export interface PreviewBatch {
  id: string;
  kind: "preview";
  label: string;
  createdAt: number;
  gapMs: number;
  startDate: string;
  endDate: string;
  categories: HistoricCategory[];
}

export interface LaunchBatch {
  id: string;
  kind: "launch";
  label: string;
  createdAt: number;
  gapMs: number;
  // 0 = no limit beyond the gap.
  maxActive: number;
}

// Starting real-time collection for a set of searches.
export interface LiveBatch {
  id: string;
  kind: "live";
  label: string;
  createdAt: number;
  gapMs: number;
}

export type Batch = PreviewBatch | LaunchBatch | LiveBatch;

export interface PreviewItem {
  id: string;
  batchId: string;
  kind: "preview";
  searchId: string;
  name: string;
  folderName?: string;
  // This search's own sources, intersected with the batch's chosen sources.
  categories: HistoricCategory[];
  state: ItemState;
  error?: string;
  sentAt?: number;
  historicIds: number[];
  // Latest status Pulsar returned for each historic this preview created.
  historics: Historic[];
}

export interface LaunchItem {
  id: string;
  batchId: string;
  kind: "launch";
  searchId: string;
  name: string;
  historicId: number;
  category: HistoricCategory;
  action: HistoricAvailableAction;
  estimate: number | null;
  state: ItemState;
  error?: string;
  sentAt?: number;
  // Latest ingestion status after launch.
  status?: HistoricStatus;
  progress?: number | null;
}

export interface LiveItem {
  id: string;
  batchId: string;
  kind: "live";
  searchId: string;
  name: string;
  state: ItemState;
  error?: string;
  sentAt?: number;
}

export type QueueItem = PreviewItem | LaunchItem | LiveItem;

export interface QueueState {
  batches: Batch[];
  items: QueueItem[];
  paused: boolean;
  // Set when the queue stopped itself (session expired, repeated failures).
  haltReason: string | null;
  // When the next job may go out, and why we're waiting — for the countdown.
  nextAt: number | null;
  waitingFor: string | null;
  lastJobAt: number;
  // Heartbeat from the tab that is sending jobs.
  runnerSeenAt: number;
}

const KEY = "pulsar-console:historic-queue:v1";

const EMPTY: QueueState = {
  batches: [],
  items: [],
  paused: false,
  haltReason: null,
  nextAt: null,
  waitingFor: null,
  lastJobAt: 0,
  runnerSeenAt: 0,
};

let cache: QueueState | null = null;
const listeners = new Set<() => void>();

function read(): QueueState {
  if (cache) return cache;
  try {
    const raw = typeof window === "undefined" ? null : window.localStorage.getItem(KEY);
    cache = raw ? { ...EMPTY, ...(JSON.parse(raw) as Partial<QueueState>) } : EMPTY;
  } catch {
    cache = EMPTY;
  }
  return cache;
}

function emit() {
  listeners.forEach((l) => l());
}

export function getQueue(): QueueState {
  return read();
}

export function updateQueue(fn: (state: QueueState) => QueueState): QueueState {
  const next = fn(read());
  cache = next;
  try {
    window.localStorage.setItem(KEY, JSON.stringify(next));
  } catch {
    // Storage full or blocked: the queue still works in this tab.
  }
  emit();
  return next;
}

export function updateItem(id: string, patch: Partial<PreviewItem> | Partial<LaunchItem> | Partial<LiveItem>) {
  updateQueue((s) => ({
    ...s,
    items: s.items.map((item) => (item.id === id ? ({ ...item, ...patch } as QueueItem) : item)),
  }));
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  const onStorage = (event: StorageEvent) => {
    if (event.key !== KEY) return;
    cache = null;
    listener();
  };
  window.addEventListener("storage", onStorage);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("storage", onStorage);
  };
}

export function useQueue(): QueueState {
  return useSyncExternalStore(subscribe, read, () => EMPTY);
}

export function newId(prefix: string): string {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

// ---- Derived helpers shared by the runner and the pages ----

// A sent preview is settled once Pulsar has returned every historic it
// created and none of them is still generating.
export function previewSettled(item: PreviewItem): boolean {
  if (item.state !== "sent") return item.state !== "queued" && item.state !== "sending";
  if (item.historicIds.length === 0) return true;
  if (item.historics.length < item.historicIds.length) return false;
  return item.historics.every((h) => !TRANSIENT_STATUSES.has(h.status));
}

export function launchFinished(item: LaunchItem): boolean {
  if (item.state !== "sent") return true;
  return item.status !== undefined && FINISHED_INGESTION_STATUSES.has(item.status);
}

export function launchAction(h: Historic): HistoricAvailableAction | null {
  if (h.availableActions.includes("AUTHORIZE_AND_START")) return "AUTHORIZE_AND_START";
  if (h.availableActions.includes("LAUNCH")) return "LAUNCH";
  return null;
}

export function pendingCount(state: QueueState): number {
  return state.items.filter((i) => i.state === "queued" || i.state === "sending").length;
}

// Adds one go-live job per search to the background queue. Searches already
// queued to go live are skipped, so ticking the same folder twice is safe.
export function queueGoLive(label: string, searches: { id: string; name: string }[], gapMs: number): number {
  const batchId = newId("batch");
  let added = 0;
  updateQueue((q) => {
    const waiting = new Set(
      q.items.filter((i) => i.kind === "live" && (i.state === "queued" || i.state === "sending")).map((i) => i.searchId),
    );
    const items: LiveItem[] = searches
      .filter((s) => !waiting.has(s.id))
      .map((s) => ({ id: newId("item"), batchId, kind: "live", searchId: s.id, name: s.name, state: "queued" }));
    added = items.length;
    if (items.length === 0) return q;
    return {
      ...q,
      batches: [...q.batches, { id: batchId, kind: "live", label, createdAt: Date.now(), gapMs }],
      items: [...q.items, ...items],
    };
  });
  return added;
}
