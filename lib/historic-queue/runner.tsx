"use client";

// Sends the background job queue to Pulsar, one job at a time.
//
// Mounted once in the root layout, so it keeps going while you move between
// pages. Only one tab sends jobs at a time (a Web Lock), so opening the
// console in two tabs can't double-send; if that tab closes, another open
// console tab takes over. If no console tab is open, the queue simply waits
// and carries on from where it was next time the console is opened.

import { useEffect } from "react";
import { bulkRefreshHistorics } from "@/lib/actions/bulk-actions";
import { createHistoricPreviewJob, launchHistoricJob, startSearchJob } from "@/lib/actions/job-actions";
import { SESSION_EXPIRED_MESSAGE } from "@/lib/pulsar/bulk-result";
import { MAX_ACTIVE_PREVIEWS, clampJobGap, describeGap } from "@/lib/pulsar/job-pacing";
import {
  getQueue,
  launchFinished,
  previewSettled,
  updateItem,
  updateQueue,
  type Batch,
  type LaunchBatch,
  type LaunchItem,
  type PreviewBatch,
  type PreviewItem,
  type QueueItem,
  type QueueState,
} from "./store";

const LOCK_NAME = "pulsar-console-historic-queue";
const TICK_MS = 1_000;
const HEARTBEAT_MS = 5_000;
// Status checks for previews still generating and ingestions still running.
// Kept well above the old wizard's 5 seconds: product flagged frequent
// polling as load on Pulsar too.
const POLL_MS = 20_000;
const MAX_CONSECUTIVE_FAILURES = 3;
// A request to Pulsar that hasn't answered by then is treated as lost, so
// one hung request can't freeze the whole queue (and every other tab,
// which waits on this tab's lock).
const REQUEST_TIMEOUT_MS = 90_000;

function withTimeout<T>(promise: Promise<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error("timeout")), REQUEST_TIMEOUT_MS);
    promise.then(
      (v) => {
        clearTimeout(t);
        resolve(v);
      },
      (e) => {
        clearTimeout(t);
        reject(e);
      },
    );
  });
}

const LOST_REPLY = "Lost the reply from Pulsar. Check this search's historics before retrying.";

export const RUNNER_STALE_MS = 15_000;

function setWaiting(nextAt: number | null, waitingFor: string | null) {
  const s = getQueue();
  if (s.nextAt === nextAt && s.waitingFor === waitingFor) return;
  updateQueue((q) => ({ ...q, nextAt, waitingFor }));
}

// Why `item` can't go out yet because Pulsar already has enough of this
// queue's work in progress, or null if there's room.
function capacityBlock(state: QueueState, item: QueueItem): string | null {
  if (item.kind === "live") return null;
  if (item.kind === "preview") {
    const generating = state.items.filter(
      (i): i is PreviewItem => i.kind === "preview" && i.state === "sent" && !previewSettled(i),
    ).length;
    return generating >= MAX_ACTIVE_PREVIEWS ? `Waiting for ${generating} previews to finish generating` : null;
  }
  const batch = state.batches.find((b) => b.id === item.batchId) as LaunchBatch | undefined;
  const max = batch?.maxActive ?? 0;
  if (max === 0) return null;
  const running = state.items.filter(
    (i): i is LaunchItem => i.kind === "launch" && i.batchId === item.batchId && i.state === "sent" && !launchFinished(i),
  ).length;
  return running >= max ? `${running} ingestions from this batch still running (max ${max} at once)` : null;
}

let consecutiveFailures = 0;

async function sendNext(): Promise<void> {
  const state = getQueue();
  if (state.paused || state.haltReason) return setWaiting(null, null);

  const queued = state.items.filter((i) => i.state === "queued");
  if (queued.length === 0) return setWaiting(null, null);

  // The first queued item that has room on Pulsar. A launch batch waiting
  // for ingestions to finish doesn't hold up previews queued behind it.
  const item = queued.find((candidate) => capacityBlock(state, candidate) === null);
  if (!item) return setWaiting(null, capacityBlock(state, queued[0]));

  const batch = state.batches.find((b) => b.id === item.batchId);
  if (!batch) {
    updateItem(item.id, { state: "failed", error: "Its batch was removed" });
    return;
  }
  const gap = clampJobGap(batch.gapMs);
  const dueAt = state.lastJobAt + gap;
  if (state.lastJobAt > 0 && Date.now() < dueAt) {
    return setWaiting(dueAt, `Leaving ${describeGap(gap)} between jobs`);
  }

  setWaiting(null, null);
  updateItem(item.id, { state: "sending", error: undefined });

  try {
    await withTimeout(sendItem(item, batch, gap));
  } catch {
    // The request itself failed or hung (network drop, or a new deployment
    // of the console mid-request). It may or may not have reached Pulsar, so it's
    // marked failed rather than left showing "Sending…" for ever.
    updateQueue((q) => ({ ...q, lastJobAt: Date.now() }));
    updateItem(item.id, { state: "failed", error: LOST_REPLY });
    afterResult(false, LOST_REPLY);
  }
}

async function sendItem(item: QueueItem, batch: Batch, gap: number): Promise<void> {
  if (item.kind === "preview") {
    const b = batch as PreviewBatch;
    const result = await createHistoricPreviewJob(
      { id: item.searchId, name: item.name },
      item.categories,
      b.startDate,
      b.endDate,
      undefined,
      undefined,
      gap,
    );
    if (result.retryAfterMs !== undefined) {
      updateItem(item.id, { state: "queued" });
      return setWaiting(Date.now() + result.retryAfterMs + 500, "Another job went out from this browser recently");
    }
    updateQueue((q) => ({ ...q, lastJobAt: Date.now() }));
    if (result.ok) {
      updateItem(item.id, { state: "sent", sentAt: Date.now(), historicIds: result.historicIds, historics: [] });
    } else {
      updateItem(item.id, { state: "failed", error: result.error });
    }
    afterResult(result.ok, result.error);
    return;
  }

  if (item.kind === "live") {
    const result = await startSearchJob({ id: item.searchId, name: item.name }, gap);
    if (result.retryAfterMs !== undefined) {
      updateItem(item.id, { state: "queued" });
      return setWaiting(Date.now() + result.retryAfterMs + 500, "Another job went out from this browser recently");
    }
    updateQueue((q) => ({ ...q, lastJobAt: Date.now() }));
    updateItem(item.id, result.ok ? { state: "sent", sentAt: Date.now() } : { state: "failed", error: result.error });
    afterResult(result.ok, result.error);
    return;
  }

  const result = await launchHistoricJob({
    searchId: item.searchId,
    historicId: item.historicId,
    name: item.name,
    action: item.action,
    gapMs: gap,
  });
  if (result.retryAfterMs !== undefined) {
    updateItem(item.id, { state: "queued" });
    return setWaiting(Date.now() + result.retryAfterMs + 500, "Another job went out from this browser recently");
  }
  updateQueue((q) => ({ ...q, lastJobAt: Date.now() }));
  updateItem(item.id, result.ok ? { state: "sent", sentAt: Date.now() } : { state: "failed", error: result.error });
  afterResult(result.ok, result.error);
}

function afterResult(ok: boolean, error?: string) {
  if (error === SESSION_EXPIRED_MESSAGE) {
    updateQueue((q) => ({ ...q, haltReason: `${SESSION_EXPIRED_MESSAGE} The queue is paused until you do.` }));
    return;
  }
  consecutiveFailures = ok ? 0 : consecutiveFailures + 1;
  if (consecutiveFailures >= MAX_CONSECUTIVE_FAILURES) {
    consecutiveFailures = 0;
    updateQueue((q) => ({
      ...q,
      paused: true,
      haltReason: `Paused after ${MAX_CONSECUTIVE_FAILURES} jobs in a row failed. Check the errors, then resume.`,
    }));
  }
}

// Refreshes status for previews still generating and ingestions still
// running. Finished ones are never polled again.
async function pollStatuses(): Promise<void> {
  const state = getQueue();
  const bySearch = new Map<string, Set<number>>();
  const add = (searchId: string, ids: number[]) => {
    const set = bySearch.get(searchId) ?? new Set<number>();
    ids.forEach((id) => set.add(id));
    bySearch.set(searchId, set);
  };

  for (const item of state.items) {
    if (item.kind === "preview" && item.state === "sent" && !previewSettled(item)) add(item.searchId, item.historicIds);
    if (item.kind === "launch" && item.state === "sent" && !launchFinished(item)) add(item.searchId, [item.historicId]);
  }
  if (bySearch.size === 0) return;

  const result = await bulkRefreshHistorics(
    Array.from(bySearch, ([searchId, ids]) => ({ searchId, historicIds: Array.from(ids), name: searchId })),
  );
  if (result.sessionExpired) {
    updateQueue((q) => ({ ...q, haltReason: `${SESSION_EXPIRED_MESSAGE} The queue is paused until you do.` }));
    return;
  }

  const historics = new Map(result.statuses.flatMap((s) => s.historics.map((h) => [h.id, h] as const)));
  updateQueue((q) => ({
    ...q,
    items: q.items.map((item) => {
      if (item.kind === "preview" && item.state === "sent" && !previewSettled(item)) {
        const found = item.historicIds.map((id) => historics.get(id)).filter((h) => h !== undefined);
        return found.length > 0 ? { ...item, historics: found } : item;
      }
      if (item.kind === "launch" && item.state === "sent" && !launchFinished(item)) {
        const h = historics.get(item.historicId);
        return h ? { ...item, status: h.status, progress: h.progress } : item;
      }
      return item;
    }),
  }));
}

export function HistoricQueueRunner() {
  useEffect(() => {
    let stopped = false;
    let releaseLock: (() => void) | null = null;

    const warnOnClose = (event: BeforeUnloadEvent) => {
      if (getQueue().items.some((i) => i.state === "queued" || i.state === "sending")) event.preventDefault();
    };

    async function run() {
      // A job marked "sending" when this tab took over was interrupted by a
      // closed tab mid-request. It may or may not have reached Pulsar, so it
      // isn't resent automatically.
      updateQueue((q) => ({
        ...q,
        items: q.items.map((i) =>
          i.state === "sending"
            ? { ...i, state: "failed", error: "Interrupted while sending. Check this search's historics before retrying." }
            : i,
        ),
      }));
      window.addEventListener("beforeunload", warnOnClose);

      let lastPoll = 0;
      let lastBeat = 0;
      while (!stopped) {
        const now = Date.now();
        if (now - lastBeat >= HEARTBEAT_MS) {
          lastBeat = now;
          updateQueue((q) => ({ ...q, runnerSeenAt: now }));
        }
        try {
          if (now - lastPoll >= POLL_MS) {
            lastPoll = now;
            await withTimeout(pollStatuses());
          }
          await sendNext();
        } catch {
          // A network blip shouldn't kill the loop; the next tick retries.
        }
        await new Promise((resolve) => setTimeout(resolve, TICK_MS));
      }
      window.removeEventListener("beforeunload", warnOnClose);
    }

    if (typeof navigator !== "undefined" && "locks" in navigator) {
      void navigator.locks.request(
        LOCK_NAME,
        () =>
          new Promise<void>((resolve) => {
            releaseLock = resolve;
            if (stopped) return resolve();
            void run().finally(resolve);
          }),
      );
    } else {
      void run();
    }

    return () => {
      stopped = true;
      releaseLock?.();
    };
  }, []);

  return null;
}
