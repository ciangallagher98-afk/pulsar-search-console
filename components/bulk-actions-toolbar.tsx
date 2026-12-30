"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { ConfirmActionDialog } from "@/components/confirm-action-dialog";
import { BulkDataSourcesDialog } from "@/components/bulk-data-sources-dialog";
import { BulkLicensesDialog } from "@/components/bulk-licenses-dialog";
import { bulkStopSearch } from "@/lib/actions/bulk-actions";
import { queueGoLive } from "@/lib/historic-queue/store";
import { JOB_GAP_MS, JOB_GAP_OPTIONS_MS, describeGap } from "@/lib/pulsar/job-pacing";
import type { SelectedSearch } from "@/lib/pulsar/types";

export type { SelectedSearch };

export function BulkActionsToolbar({
  searches,
  label,
}: {
  searches: SelectedSearch[];
  // Names the go-live batch on the queue page, e.g. the ticked folders.
  label?: string;
}) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const [gapMs, setGapMs] = useState<number>(JOB_GAP_MS);

  // Each start is a new live-collection job on Pulsar, so they go out one at
  // a time from the background queue (see lib/historic-queue/runner.tsx).
  // It keeps going while you change folders or pages, and more folders can
  // be added while it runs.
  function goLive() {
    const name = label ?? (searches.length === 1 ? searches[0].name : `${searches.length} selected searches`);
    const added = queueGoLive(name, searches, gapMs);
    if (added === 0) {
      toast("These searches are already queued to go live.");
      return;
    }
    const skipped = searches.length - added;
    toast.success(
      `Queued ${added} search${added === 1 ? "" : "es"} to go live, ${describeGap(gapMs)} apart${skipped ? ` (${skipped} already queued)` : ""}.`,
      { action: { label: "View queue", onClick: () => router.push("/historics") } },
    );
  }

  function goOffline() {
    startTransition(async () => {
      const result = await bulkStopSearch(searches);
      const succeeded = result.results.filter((r) => r.ok).length;
      if (succeeded === result.results.length) {
        toast.success(`Stopped live collection for ${succeeded} searches`);
      } else {
        toast.error(
          `${succeeded} of ${result.results.length} stopped — check individual searches for errors`,
        );
      }
      router.refresh();
    });
  }

  const minutes = Math.ceil((Math.max(0, searches.length - 1) * gapMs) / 60_000);

  return (
    <div className="space-y-2">
    <div className="flex flex-wrap items-center gap-2 rounded-md border bg-muted/40 px-4 py-2">
      <span className="text-sm font-medium">{searches.length} selected</span>
      <div className="ml-auto flex flex-wrap gap-2">
        <BulkDataSourcesDialog
          searches={searches}
          trigger={<Button variant="outline" size="sm">Edit data sources</Button>}
        />
        <BulkLicensesDialog
          searches={searches}
          trigger={<Button variant="outline" size="sm">Edit news licenses</Button>}
        />
        <Button
          variant="outline"
          size="sm"
          onClick={() => router.push(`/bulk/historics?ids=${searches.map((s) => s.id).join(",")}`)}
        >
          Order historics
        </Button>
        <ConfirmActionDialog
          trigger={
            <Button variant="outline" size="sm" disabled={isPending}>
              Stop live collection
            </Button>
          }
          title={`Stop live collection for ${searches.length} searches?`}
          description="This stops real-time data collection on every selected search."
          confirmLabel="Stop"
          destructive
          onConfirm={goOffline}
        />
        <select
          aria-label="Gap between go-live starts"
          className="h-8 rounded-md border bg-background px-2 text-sm"
          value={gapMs}
          onChange={(e) => setGapMs(Number(e.target.value))}
        >
          {JOB_GAP_OPTIONS_MS.map((ms) => (
            <option key={ms} value={ms}>
              {describeGap(ms)} apart{ms === JOB_GAP_MS ? " (recommended)" : ""}
            </option>
          ))}
        </select>
        <ConfirmActionDialog
          trigger={
            <Button size="sm" disabled={isPending}>
              Go live
            </Button>
          }
          title={`Start live collection for ${searches.length} searches?`}
          description={`This starts real-time data collection using each search's current data sources. This is a production action that may incur usage costs. Starts go out ${describeGap(gapMs)} apart from the background queue, so this takes about ${minutes} minute${minutes === 1 ? "" : "s"}. You can change folders or pages meanwhile; it runs while any console tab is open.`}
          confirmLabel="Go live"
          onConfirm={goLive}
        />
      </div>
    </div>
    </div>
  );
}
