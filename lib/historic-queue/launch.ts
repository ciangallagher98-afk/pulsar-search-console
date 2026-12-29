"use client";

import { newId, updateQueue, launchAction, type LaunchItem } from "./store";
import type { Historic } from "@/lib/pulsar/types";

export interface LaunchEntry {
  searchId: string;
  name: string;
  historic: Historic;
}

// Adds one launch job per previewed historic (one per data source per
// search) to the background queue. Returns how many jobs were queued.
export function queueLaunch(label: string, entries: LaunchEntry[], gapMs: number, maxActive: number): number {
  const batchId = newId("batch");
  const items: LaunchItem[] = entries.flatMap(({ searchId, name, historic }) => {
    const action = launchAction(historic);
    if (!action) return [];
    return [
      {
        id: newId("item"),
        batchId,
        kind: "launch",
        searchId,
        name,
        historicId: historic.id,
        category: historic.category,
        action,
        estimate: historic.previewResult ?? null,
        state: "queued",
      },
    ];
  });
  if (items.length === 0) return 0;

  updateQueue((q) => ({
    ...q,
    batches: [...q.batches, { id: batchId, kind: "launch", label, createdAt: Date.now(), gapMs, maxActive }],
    items: [...q.items, ...items],
  }));
  return items.length;
}
