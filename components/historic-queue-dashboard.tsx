"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { LaunchControls } from "@/components/launch-controls";
import { RUNNER_STALE_MS } from "@/lib/historic-queue/runner";
import {
  launchAction,
  pendingCount,
  previewSettled,
  updateQueue,
  useQueue,
  type Batch,
  type LaunchItem,
  type LiveItem,
  type PreviewItem,
  type QueueItem,
} from "@/lib/historic-queue/store";
import { TRANSIENT_STATUSES } from "@/lib/pulsar/historic-status";
import { describeGap } from "@/lib/pulsar/job-pacing";
import { formatItems, launchedThisMonth, setBudget, useBudget } from "@/lib/historic-queue/budget";

function countdown(ms: number): string {
  const s = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

function itemTotal(item: PreviewItem): number {
  return item.historics.reduce((s, h) => s + (h.previewResult ?? 0), 0);
}

function stateBadge(item: QueueItem) {
  if (item.state === "queued") return <Badge variant="secondary">Queued</Badge>;
  if (item.state === "sending") return <Badge variant="secondary">Sending…</Badge>;
  if (item.state === "failed") return <Badge variant="destructive">Failed</Badge>;
  if (item.state === "cancelled") return <Badge variant="outline">Cancelled</Badge>;
  if (item.kind === "preview") {
    if (!previewSettled(item)) {
      const ready = item.historics.filter((h) => !TRANSIENT_STATUSES.has(h.status)).length;
      return <Badge variant="secondary">Generating {ready}/{item.historicIds.length}</Badge>;
    }
    return <Badge variant="outline">Preview ready</Badge>;
  }
  if (item.kind === "live") return <Badge variant="outline">Live</Badge>;
  return <Badge variant="outline">{item.status ?? "Sent"}</Badge>;
}

function QueueHeader() {
  const queue = useQueue();
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);

  const pending = pendingCount(queue);
  const runnerActive = now - queue.runnerSeenAt < RUNNER_STALE_MS;

  return (
    <Card>
      <CardContent className="flex flex-wrap items-center justify-between gap-3 pt-6 text-sm">
        <div className="space-y-1">
          <p className="font-medium">
            {pending === 0 ? "Nothing waiting to send" : `${pending} job${pending === 1 ? "" : "s"} waiting to send`}
            {queue.paused && " · paused"}
          </p>
          {queue.haltReason ? (
            <p className="text-destructive">{queue.haltReason}</p>
          ) : pending > 0 && !queue.paused ? (
            <p className="text-muted-foreground">
              {!runnerActive
                ? "Starting up…"
                : queue.nextAt
                  ? `${queue.waitingFor ?? "Waiting"}: next in ${countdown(queue.nextAt - now)}`
                  : (queue.waitingFor ?? "Sending")}
            </p>
          ) : null}
          {pending > 0 && (
            <p className="text-xs text-muted-foreground">
              Runs in the background while any console tab is open. You can keep using the console.
            </p>
          )}
        </div>
        <div className="flex flex-wrap gap-2">
          {(queue.paused || queue.haltReason) && (
            <Button size="sm" onClick={() => updateQueue((q) => ({ ...q, paused: false, haltReason: null }))}>
              Resume
            </Button>
          )}
          {!queue.paused && !queue.haltReason && pending > 0 && (
            <Button variant="outline" size="sm" onClick={() => updateQueue((q) => ({ ...q, paused: true }))}>
              Pause
            </Button>
          )}
          {pending > 0 && (
            <Button
              variant="outline"
              size="sm"
              onClick={() =>
                updateQueue((q) => ({
                  ...q,
                  items: q.items.map((i) => (i.state === "queued" ? { ...i, state: "cancelled" } : i)),
                }))
              }
            >
              Cancel everything queued
            </Button>
          )}
          <Link href="/bulk/historics" className={buttonVariants({ size: "sm" })}>
            Order previews
          </Link>
        </div>
      </CardContent>
    </Card>
  );
}

function BudgetBar() {
  const queue = useQueue();
  const budget = useBudget();
  const used = launchedThisMonth(queue);
  const pct = budget > 0 ? Math.min(100, (used / budget) * 100) : 100;
  return (
    <Card>
      <CardContent className="space-y-2 pt-6 text-sm">
        <div className="flex flex-wrap items-center gap-3">
          <label htmlFor="hq-budget" className="font-medium">
            Historics budget this month
          </label>
          <input
            id="hq-budget"
            type="number"
            min={0}
            step={0.5}
            className="h-8 w-24 rounded-md border bg-background px-2 text-sm"
            value={budget / 1_000_000}
            onChange={(e) => setBudget(Number(e.target.value) * 1_000_000)}
          />
          <span>million items</span>
          <span className="ml-auto">
            {formatItems(used)} launched · {formatItems(Math.max(0, budget - used))} left
          </span>
        </div>
        <div className="h-1.5 overflow-hidden rounded-full bg-muted">
          <div className={`h-full ${pct >= 100 ? "bg-destructive" : "bg-primary"}`} style={{ width: `${pct}%` }} />
        </div>
        <p className="text-xs text-muted-foreground">
          Launches that would go over this are blocked. It counts launches from this browser only, and real-time
          collection uses the same allowance, so set it well below the team&apos;s full monthly allowance.
        </p>
      </CardContent>
    </Card>
  );
}

function PreviewBatchCard({ batch, items }: { batch: Batch & { kind: "preview" }; items: PreviewItem[] }) {
  const [checked, setChecked] = useState<Set<string>>(new Set());
  const [expanded, setExpanded] = useState<Set<string>>(new Set());

  const ready = items.filter((i) => i.state === "sent" && previewSettled(i) && i.historics.some((h) => launchAction(h)));
  const counts = {
    queued: items.filter((i) => i.state === "queued" || i.state === "sending").length,
    generating: items.filter((i) => i.state === "sent" && !previewSettled(i)).length,
    ready: ready.length,
    failed: items.filter((i) => i.state === "failed").length,
  };
  const budget = useBudget();
  const estimate = items.reduce((t, i) => t + i.historics.reduce((s, h) => s + (h.previewResult ?? 0), 0), 0);
  const entries = items
    .filter((i) => checked.has(i.id))
    .flatMap((i) => i.historics.map((historic) => ({ searchId: i.searchId, name: i.name, historic })));

  return (
    <Card>
      <CardHeader className="space-y-1">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <CardTitle className="text-base">Previews: {batch.label}</CardTitle>
          <BatchRemove batchId={batch.id} items={items} />
        </div>
        <p className="text-xs text-muted-foreground">
          {batch.startDate} to {batch.endDate} · {batch.categories.join(", ")} · {describeGap(batch.gapMs)} apart
        </p>
        <p className="text-xs">
          {counts.queued} queued · {counts.generating} generating · {counts.ready} ready to launch · {counts.failed}{" "}
          failed
          {estimate > 0 && (
            <span className={estimate > budget ? "font-medium text-destructive" : ""}>
              {" "}
              · est. {formatItems(estimate)} items if all launched
              {estimate > budget && ` (${Math.round(estimate / Math.max(1, budget))}× the monthly budget)`}
            </span>
          )}
        </p>
      </CardHeader>
      <CardContent className="space-y-3">
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="outline" size="sm" onClick={() => setChecked(new Set(ready.map((i) => i.id)))}>
            Select all ready ({ready.length})
          </Button>
          {checked.size > 0 && (
            <Button variant="ghost" size="sm" onClick={() => setChecked(new Set())}>
              Clear
            </Button>
          )}
        </div>
        <div className="divide-y rounded-md border">
          {[...items].sort((a, b) => itemTotal(b) - itemTotal(a)).map((item) => {
            const total = item.historics.reduce((s, h) => s + (h.previewResult ?? 0), 0);
            const canLaunch = ready.includes(item);
            const open = expanded.has(item.id);
            return (
              <div key={item.id} className="p-2.5 text-sm">
                <div className="flex items-center gap-2">
                  <Checkbox
                    disabled={!canLaunch}
                    checked={checked.has(item.id)}
                    onCheckedChange={(c) =>
                      setChecked((prev) => {
                        const next = new Set(prev);
                        if (c === true) next.add(item.id);
                        else next.delete(item.id);
                        return next;
                      })
                    }
                  />
                  <button
                    type="button"
                    className="truncate text-left font-medium hover:underline"
                    onClick={() =>
                      setExpanded((prev) => {
                        const next = new Set(prev);
                        if (open) next.delete(item.id);
                        else next.add(item.id);
                        return next;
                      })
                    }
                  >
                    {item.name}
                  </button>
                  {item.folderName && <span className="truncate text-xs text-muted-foreground">{item.folderName}</span>}
                  <span className="ml-auto flex shrink-0 items-center gap-2">
                    {total > 0 && <span className="text-xs">{total.toLocaleString()} items</span>}
                    {stateBadge(item)}
                  </span>
                </div>
                {item.error && <p className="mt-1 text-xs text-destructive">{item.error}</p>}
                {open && item.historics.length > 0 && (
                  <div className="mt-2 space-y-1 pl-6">
                    {item.historics.map((h) => (
                      <div key={h.id} className="flex justify-between text-xs text-muted-foreground">
                        <span>{h.category}</span>
                        <span className="flex items-center gap-2">
                          {h.previewResult != null && <span>{h.previewResult.toLocaleString()} items</span>}
                          {(h.previewResult ?? 0) > 250_000 && <Badge variant="secondary">Needs approval</Badge>}
                          <Badge variant="outline" className="text-[10px]">
                            {h.status}
                          </Badge>
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            );
          })}
        </div>
        {checked.size > 0 && (
          <div className="rounded-md border bg-muted/40 p-3">
            <LaunchControls label={batch.label} entries={entries} onQueued={() => setChecked(new Set())} />
          </div>
        )}
      </CardContent>
    </Card>
  );
}

function LaunchBatchCard({ batch, items }: { batch: Batch & { kind: "launch" }; items: LaunchItem[] }) {
  return (
    <Card>
      <CardHeader className="space-y-1">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <CardTitle className="text-base">Ingestions: {batch.label}</CardTitle>
          <BatchRemove batchId={batch.id} items={items} />
        </div>
        <p className="text-xs text-muted-foreground">
          {items.length} jobs · {describeGap(batch.gapMs)} apart
          {batch.maxActive ? ` · max ${batch.maxActive} running at once` : ""}
        </p>
      </CardHeader>
      <CardContent>
        <div className="divide-y rounded-md border">
          {items.map((item) => (
            <div key={item.id} className="flex items-center gap-2 p-2.5 text-sm">
              <span className="truncate font-medium">{item.name}</span>
              <span className="text-xs text-muted-foreground">{item.category}</span>
              <span className="ml-auto flex shrink-0 items-center gap-2">
                {item.estimate != null && <span className="text-xs">{item.estimate.toLocaleString()} items</span>}
                {item.progress != null && item.state === "sent" && (
                  <span className="text-xs">{Math.round(item.progress)}%</span>
                )}
                {stateBadge(item)}
              </span>
              {item.error && <p className="w-full text-xs text-destructive">{item.error}</p>}
            </div>
          ))}
        </div>
      </CardContent>
    </Card>
  );
}

function LiveBatchCard({ batch, items }: { batch: Batch & { kind: "live" }; items: LiveItem[] }) {
  const live = items.filter((i) => i.state === "sent").length;
  const waiting = items.filter((i) => i.state === "queued" || i.state === "sending").length;
  const failed = items.filter((i) => i.state === "failed").length;
  return (
    <Card>
      <CardHeader className="space-y-1">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <CardTitle className="text-base">Go live: {batch.label}</CardTitle>
          <BatchRemove batchId={batch.id} items={items} />
        </div>
        <p className="text-xs text-muted-foreground">
          {items.length} searches · {describeGap(batch.gapMs)} apart · {live} live · {waiting} waiting · {failed} failed
        </p>
      </CardHeader>
      <CardContent>
        <div className="max-h-96 divide-y overflow-y-auto rounded-md border">
          {items.map((item) => (
            <div key={item.id} className="flex flex-wrap items-center gap-2 p-2.5 text-sm">
              <span className="truncate font-medium">{item.name}</span>
              <span className="ml-auto shrink-0">{stateBadge(item)}</span>
              {item.error && <p className="w-full text-xs text-destructive">{item.error}</p>}
            </div>
          ))}
        </div>
      </CardContent>
    </Card>
  );
}

// Removes a batch from this page once nothing in it is waiting to send. The
// historics themselves stay in Pulsar — this only tidies the list.
function BatchRemove({ batchId, items }: { batchId: string; items: QueueItem[] }) {
  const busy = items.some((i) => i.state === "queued" || i.state === "sending");
  if (busy) {
    return (
      <Button
        variant="ghost"
        size="sm"
        onClick={() =>
          updateQueue((q) => ({
            ...q,
            items: q.items.map((i) => (i.batchId === batchId && i.state === "queued" ? { ...i, state: "cancelled" } : i)),
          }))
        }
      >
        Cancel queued
      </Button>
    );
  }
  return (
    <Button
      variant="ghost"
      size="sm"
      onClick={() =>
        updateQueue((q) => ({
          ...q,
          batches: q.batches.filter((b) => b.id !== batchId),
          items: q.items.filter((i) => i.batchId !== batchId),
        }))
      }
    >
      Remove from list
    </Button>
  );
}

export function HistoricQueueDashboard() {
  const queue = useQueue();
  const batches = [...queue.batches].sort((a, b) => b.createdAt - a.createdAt);

  return (
    <div className="space-y-4">
      <QueueHeader />
      <BudgetBar />
      {batches.length === 0 && (
        <p className="text-sm text-muted-foreground">
          Nothing queued from this browser yet. Use Order previews, Go live on the Searches page, or look up previews
          already in Pulsar below.
        </p>
      )}
      {batches.map((batch) => {
        const items = queue.items.filter((i) => i.batchId === batch.id);
        if (batch.kind === "preview")
          return <PreviewBatchCard key={batch.id} batch={batch} items={items as PreviewItem[]} />;
        if (batch.kind === "live") return <LiveBatchCard key={batch.id} batch={batch} items={items as LiveItem[]} />;
        return <LaunchBatchCard key={batch.id} batch={batch} items={items as LaunchItem[]} />;
      })}
    </div>
  );
}
