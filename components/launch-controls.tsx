"use client";

import { useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { ConfirmActionDialog } from "@/components/confirm-action-dialog";
import {
  DEFAULT_MAX_ACTIVE_INGESTIONS,
  JOB_GAP_MS,
  JOB_GAP_OPTIONS_MS,
  MAX_ACTIVE_INGESTION_OPTIONS,
  describeGap,
} from "@/lib/pulsar/job-pacing";
import { queueLaunch, type LaunchEntry } from "@/lib/historic-queue/launch";
import { launchAction, useQueue } from "@/lib/historic-queue/store";
import { formatItems, launchedThisMonth, useBudget } from "@/lib/historic-queue/budget";

// Pace settings plus a confirmed "Launch" for a set of previewed historics.
export function LaunchControls({
  label,
  entries,
  onQueued,
}: {
  label: string;
  entries: LaunchEntry[];
  onQueued?: () => void;
}) {
  const [gapMs, setGapMs] = useState<number>(JOB_GAP_MS);
  const [maxActive, setMaxActive] = useState<number>(DEFAULT_MAX_ACTIVE_INGESTIONS);

  const launchable = entries.filter((e) => launchAction(e.historic));
  const searches = new Set(launchable.map((e) => e.searchId)).size;
  const total = launchable.reduce((sum, e) => sum + (e.historic.previewResult ?? 0), 0);
  const needsApproval = launchable.filter((e) => (e.historic.previewResult ?? 0) > 250_000).length;
  const budget = useBudget();
  const used = launchedThisMonth(useQueue());
  const remaining = Math.max(0, budget - used);
  const overBy = total - remaining;

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-3 text-sm">
        <span>
          {launchable.length} jobs across {searches} searches · est. <span className="font-medium">{total.toLocaleString()}</span>{" "}
          items
        </span>
        <select
          aria-label="Gap between launches"
          className="h-8 rounded-md border bg-background px-2 text-sm"
          value={gapMs}
          onChange={(e) => setGapMs(Number(e.target.value))}
        >
          {JOB_GAP_OPTIONS_MS.map((ms) => (
            <option key={ms} value={ms}>
              {describeGap(ms)} apart
            </option>
          ))}
        </select>
        <select
          aria-label="Ingestions running at once"
          className="h-8 rounded-md border bg-background px-2 text-sm"
          value={maxActive}
          onChange={(e) => setMaxActive(Number(e.target.value))}
        >
          {MAX_ACTIVE_INGESTION_OPTIONS.map((n) => (
            <option key={n} value={n}>
              {n === 0 ? "No running limit" : `Max ${n} running`}
            </option>
          ))}
        </select>
        <ConfirmActionDialog
          trigger={
            <Button size="sm" disabled={launchable.length === 0 || overBy > 0}>
              Launch {launchable.length}
            </Button>
          }
          title={`Launch ${launchable.length} historic ingestions?`}
          description={`This queues ${launchable.length} real ingestion jobs (${searches} searches, est. ${total.toLocaleString()} items). This is a billable, production action and uses the team's allowance.${needsApproval ? ` ${needsApproval} of them are over 250K items and will wait for Pulsar approval.` : ""} They go out ${describeGap(gapMs)} apart in the background${maxActive ? `, with no more than ${maxActive} running at once` : ""}.`}
          confirmLabel="Launch"
          destructive
          onConfirm={() => {
            const queued = queueLaunch(label, launchable, gapMs, maxActive);
            toast.success(`Queued ${queued} ingestions. They'll go out in the background.`);
            onQueued?.();
          }}
        />
      </div>
      <p className={`text-xs ${overBy > 0 ? "text-destructive" : "text-muted-foreground"}`}>
        {overBy > 0
          ? `Over budget by ${formatItems(overBy)}. This month's historics budget has ${formatItems(remaining)} left (${formatItems(used)} of ${formatItems(budget)} already launched). Untick the biggest searches, or preview again with shorter dates or fewer sources.`
          : `Within budget: ${formatItems(remaining)} of ${formatItems(budget)} left this month, ${formatItems(remaining - total)} after this launch.`}
      </p>
    </div>
  );
}
