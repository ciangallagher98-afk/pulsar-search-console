"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { resolveSearchesForHistorics, type QueueSearch } from "@/lib/actions/historic-queue-actions";
import { JOB_GAP_MS, JOB_GAP_OPTIONS_MS, MAX_ACTIVE_PREVIEWS, describeGap } from "@/lib/pulsar/job-pacing";
import { newId, updateQueue, type PreviewItem } from "@/lib/historic-queue/store";
import { HISTORIC_CATEGORY_VALUES, type Folder, type HistoricCategory } from "@/lib/pulsar/types";

const HISTORIC = new Set<string>(HISTORIC_CATEGORY_VALUES);

function today(): string {
  return new Date().toISOString().slice(0, 10);
}

// Picks folders and/or searches, dates, data sources and pace, then adds one
// preview per search to the background queue and goes to the status page.
export function HistoricOrderForm({
  folders,
  initialSearchIds,
}: {
  folders: Folder[];
  initialSearchIds: string[];
}) {
  const router = useRouter();
  const [folderFilter, setFolderFilter] = useState("");
  const [folderIds, setFolderIds] = useState<Set<number>>(new Set());
  const [searchIds, setSearchIds] = useState<string[]>(initialSearchIds);
  const [resolved, setResolved] = useState<QueueSearch[]>([]);
  const [resolving, setResolving] = useState(initialSearchIds.length > 0);
  const [resolveError, setResolveError] = useState<string | null>(null);
  const [startDate, setStartDate] = useState("");
  const [endDate, setEndDate] = useState(today());
  // Sources the person unticked; everything else the searches use is ticked.
  const [excluded, setExcluded] = useState<Set<HistoricCategory>>(new Set());
  const [gapMs, setGapMs] = useState<number>(JOB_GAP_MS);
  const [showSearches, setShowSearches] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const requestNo = useRef(0);

  // Looks up the searches for the current selection, debounced so ticking
  // several folders quickly sends one request.
  const resolve = useCallback((nextFolders: Set<number>, nextSearches: string[]) => {
    if (timer.current) clearTimeout(timer.current);
    const mine = ++requestNo.current;
    timer.current = setTimeout(async () => {
      if (nextFolders.size === 0 && nextSearches.length === 0) {
        setResolved([]);
        setResolveError(null);
        setResolving(false);
        return;
      }
      setResolving(true);
      const result = await resolveSearchesForHistorics({ folderIds: Array.from(nextFolders), searchIds: nextSearches });
      if (mine !== requestNo.current) return;
      setResolving(false);
      if (result.ok) {
        setResolved(result.searches);
        setResolveError(null);
      } else {
        setResolveError(result.error);
      }
    }, 400);
  }, []);

  // Searches passed in from the Searches page are looked up once on load.
  useEffect(() => {
    if (initialSearchIds.length > 0) resolve(new Set(), initialSearchIds);
    return () => {
      if (timer.current) clearTimeout(timer.current);
    };
  }, [initialSearchIds, resolve]);

  // Data sources the chosen searches use that have historic data.
  const available = useMemo(() => {
    const set = new Set<HistoricCategory>();
    resolved.forEach((s) => s.categories.forEach((c) => HISTORIC.has(c) && set.add(c as HistoricCategory)));
    return HISTORIC_CATEGORY_VALUES.filter((c) => set.has(c));
  }, [resolved]);
  const categories = new Set(available.filter((c) => !excluded.has(c)));

  const shownFolders = folders.filter((f) => f.name.toLowerCase().includes(folderFilter.trim().toLowerCase()));
  const withSources = resolved.filter((s) => s.categories.some((c) => categories.has(c as HistoricCategory)));
  const minutes = Math.ceil((Math.max(0, withSources.length - 1) * gapMs) / 60_000);

  function toggleFolder(id: number, on: boolean) {
    const next = new Set(folderIds);
    if (on) next.add(id);
    else next.delete(id);
    setFolderIds(next);
    resolve(next, searchIds);
  }

  function addToQueue() {
    if (!startDate || !endDate) return toast.error("Pick a start and end date first");
    if (startDate > endDate) return toast.error("The start date is after the end date");
    if (categories.size === 0) return toast.error("Select at least one data source");
    if (resolved.length === 0) return toast.error("Choose at least one folder or search");

    const chosenFolders = folders.filter((f) => folderIds.has(f.id)).map((f) => f.name);
    const looseCount = searchIds.length;
    const label = [
      chosenFolders.join(", "),
      looseCount ? `${looseCount} selected search${looseCount === 1 ? "" : "es"}` : "",
    ]
      .filter(Boolean)
      .join(" + ");

    const batchId = newId("batch");
    const items: PreviewItem[] = resolved.map((s) => {
      const own = s.categories.filter((c): c is HistoricCategory => categories.has(c as HistoricCategory));
      return {
        id: newId("item"),
        batchId,
        kind: "preview",
        searchId: s.id,
        name: s.name,
        folderName: s.folderName,
        categories: own,
        state: own.length ? "queued" : "failed",
        error: own.length ? undefined : "None of the chosen data sources are on this search",
        historicIds: [],
        historics: [],
      };
    });

    updateQueue((q) => ({
      ...q,
      batches: [
        ...q.batches,
        {
          id: batchId,
          kind: "preview",
          label: label || "Historic previews",
          createdAt: Date.now(),
          gapMs,
          startDate,
          endDate,
          categories: Array.from(categories),
        },
      ],
      items: [...q.items, ...items],
    }));
    toast.success(`Queued previews for ${withSources.length} searches. They'll run in the background.`);
    router.push("/historics");
  }

  return (
    <div className="space-y-6">
      <Card>
        <CardHeader>
          <CardTitle className="text-base">1. What to preview</CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="space-y-2">
            <Label>Folders</Label>
            <Input
              placeholder="Filter folders"
              value={folderFilter}
              onChange={(e) => setFolderFilter(e.target.value)}
              className="max-w-xs"
            />
            <div className="grid max-h-64 grid-cols-1 gap-1.5 overflow-y-auto rounded-md border p-3 sm:grid-cols-2">
              {shownFolders.map((folder) => (
                <label key={folder.id} className="flex cursor-pointer items-center gap-2 text-sm">
                  <Checkbox
                    checked={folderIds.has(folder.id)}
                    onCheckedChange={(c) => toggleFolder(folder.id, c === true)}
                  />
                  <span className="truncate">{folder.name}</span>
                  <span className="ml-auto text-xs text-muted-foreground">{folder.searchIds.length}</span>
                </label>
              ))}
              {shownFolders.length === 0 && <p className="text-sm text-muted-foreground">No folders match.</p>}
            </div>
          </div>

          {searchIds.length > 0 && (
            <div className="flex flex-wrap items-center gap-2 text-sm">
              <span>
                Plus {searchIds.length} search{searchIds.length === 1 ? "" : "es"} you selected on the Searches page.
              </span>
              <Button
                variant="ghost"
                size="sm"
                onClick={() => {
                  setSearchIds([]);
                  resolve(folderIds, []);
                }}
              >
                Remove
              </Button>
            </div>
          )}

          <div className="text-sm">
            {resolving ? (
              <span className="text-muted-foreground">Loading searches…</span>
            ) : resolveError ? (
              <span className="text-destructive">{resolveError}</span>
            ) : (
              <span>
                <span className="font-medium">{resolved.length}</span> searches selected
                {resolved.length > 0 && (
                  <Button variant="link" size="sm" className="h-auto px-2" onClick={() => setShowSearches((v) => !v)}>
                    {showSearches ? "Hide" : "Show"}
                  </Button>
                )}
              </span>
            )}
          </div>
          {showSearches && resolved.length > 0 && (
            <ul className="max-h-56 overflow-y-auto rounded-md border p-3 text-sm">
              {resolved.map((s) => (
                <li key={s.id} className="flex justify-between gap-3 py-0.5">
                  <span className="truncate">{s.name}</span>
                  <span className="shrink-0 text-xs text-muted-foreground">{s.folderName ?? `#${s.id}`}</span>
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">2. Dates and data sources</CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="flex flex-wrap items-end gap-4">
            <div className="space-y-1.5">
              <Label htmlFor="hq-start">Start date</Label>
              <Input id="hq-start" type="date" value={startDate} onChange={(e) => setStartDate(e.target.value)} />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="hq-end">End date</Label>
              <Input id="hq-end" type="date" value={endDate} onChange={(e) => setEndDate(e.target.value)} />
            </div>
          </div>

          <div className="space-y-1.5">
            <Label>Data sources to preview</Label>
            {available.length === 0 ? (
              <p className="text-sm text-muted-foreground">
                Choose folders or searches first. Only sources those searches use, and that have historic data, are
                listed.
              </p>
            ) : (
              <div className="grid grid-cols-2 gap-x-6 gap-y-1.5 sm:grid-cols-4">
                {available.map((c) => (
                  <label key={c} className="flex cursor-pointer items-center gap-2 text-sm">
                    <Checkbox
                      checked={categories.has(c)}
                      onCheckedChange={(on) =>
                        setExcluded((prev) => {
                          const next = new Set(prev);
                          if (on === true) next.delete(c);
                          else next.add(c);
                          return next;
                        })
                      }
                    />
                    {c}
                  </label>
                ))}
              </div>
            )}
            <p className="text-xs text-muted-foreground">
              Each search only previews the chosen sources it actually uses.
            </p>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">3. Pace</CardTitle>
        </CardHeader>
        <CardContent className="space-y-3">
          <div className="flex flex-wrap items-center gap-3 text-sm">
            <Label htmlFor="hq-gap">Gap between searches</Label>
            <select
              id="hq-gap"
              className="h-8 rounded-md border bg-background px-2 text-sm"
              value={gapMs}
              onChange={(e) => setGapMs(Number(e.target.value))}
            >
              {JOB_GAP_OPTIONS_MS.map((ms) => (
                <option key={ms} value={ms}>
                  {describeGap(ms)}
                  {ms === JOB_GAP_MS ? " (recommended)" : ""}
                </option>
              ))}
            </select>
          </div>
          <p className="text-xs text-muted-foreground">
            Pulsar Product asked for bulk jobs to go out one a minute, as bursts slow Pulsar down for other clients.
            Use a shorter gap only when you need to. Previews also wait while {MAX_ACTIVE_PREVIEWS} are still
            generating.
          </p>
          <div className="flex flex-wrap items-center justify-between gap-3 border-t pt-4">
            <p className="text-sm">
              {withSources.length} previews · at least {minutes} minute{minutes === 1 ? "" : "s"} at this pace. They run
              in the background, so you can keep working.
            </p>
            <Button onClick={addToQueue} disabled={resolving || withSources.length === 0}>
              Add {withSources.length} to background queue
            </Button>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
