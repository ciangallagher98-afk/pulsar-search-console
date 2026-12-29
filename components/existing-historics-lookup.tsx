"use client";

import { useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { LaunchControls } from "@/components/launch-controls";
import { listFolderHistorics, type SearchHistorics } from "@/lib/actions/historic-queue-actions";
import { launchAction } from "@/lib/historic-queue/store";
import type { Folder } from "@/lib/pulsar/types";

function shortDate(iso: string | null): string {
  return iso ? iso.slice(0, 10) : "–";
}

// Shows every historic Pulsar already holds for the searches in a folder —
// previews waiting to be launched, ingestions running or finished — so you
// can see what's been previewed before, and launch from here.
export function ExistingHistoricsLookup({ folders }: { folders: Folder[] }) {
  const [folderId, setFolderId] = useState<number | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [rows, setRows] = useState<SearchHistorics[] | null>(null);
  const [onlyReady, setOnlyReady] = useState(true);
  // Most searches build up several previews over time (different dates,
  // re-runs). By default only each search's most recent preview is shown,
  // so "select all" can't pick up stale ones.
  const [latestOnly, setLatestOnly] = useState(true);
  const [checked, setChecked] = useState<Set<number>>(new Set());

  async function load(id: number) {
    setFolderId(id);
    setLoading(true);
    setError(null);
    setChecked(new Set());
    const result = await listFolderHistorics(id);
    setLoading(false);
    if (result.ok) setRows(result.searches);
    else setError(result.error);
  }

  const folderName = folders.find((f) => f.id === folderId)?.name ?? "";
  const visible = (rows ?? [])
    .map((r) => {
      let historics = r.historics;
      if (latestOnly && historics.length > 0) {
        const latest = historics.reduce((a, b) => ((b.createdAt ?? "") > (a.createdAt ?? "") ? b : a));
        const day = (latest.createdAt ?? "").slice(0, 10);
        historics = historics.filter(
          (h) => h.startDate === latest.startDate && h.endDate === latest.endDate && (h.createdAt ?? "").slice(0, 10) === day,
        );
      }
      if (onlyReady) historics = historics.filter((h) => launchAction(h));
      return { ...r, historics };
    })
    .sort((a, b) => a.name.localeCompare(b.name));
  const readyIds = visible.flatMap((r) => r.historics.filter((h) => launchAction(h)).map((h) => h.id));
  const entries = visible.flatMap((r) =>
    r.historics.filter((h) => checked.has(h.id)).map((historic) => ({ searchId: r.searchId, name: r.name, historic })),
  );

  return (
    <Card>
      <CardHeader className="space-y-1">
        <CardTitle className="text-base">Previews already in Pulsar</CardTitle>
        <p className="text-xs text-muted-foreground">
          Every historic Pulsar holds for a folder&apos;s searches, including ones ordered elsewhere or earlier.
        </p>
      </CardHeader>
      <CardContent className="space-y-3">
        <div className="flex flex-wrap items-center gap-3 text-sm">
          <select
            aria-label="Folder"
            className="h-8 min-w-56 rounded-md border bg-background px-2 text-sm"
            value={folderId ?? ""}
            onChange={(e) => e.target.value && void load(Number(e.target.value))}
          >
            <option value="">Choose a folder…</option>
            {folders.map((f) => (
              <option key={f.id} value={f.id}>
                {f.name} ({f.searchIds.length})
              </option>
            ))}
          </select>
          <label className="flex items-center gap-2">
            <Checkbox checked={latestOnly} onCheckedChange={(c) => setLatestOnly(c === true)} />
            Latest preview per search only
          </label>
          <label className="flex items-center gap-2">
            <Checkbox checked={onlyReady} onCheckedChange={(c) => setOnlyReady(c === true)} />
            Only previews ready to launch
          </label>
          {folderId !== null && (
            <Button variant="ghost" size="sm" disabled={loading} onClick={() => void load(folderId)}>
              Refresh
            </Button>
          )}
        </div>

        {loading && (
          <p className="text-sm text-muted-foreground">
            Loading historics for each search in the folder. Large folders take up to a minute…
          </p>
        )}
        {error && <p className="text-sm text-destructive">{error}</p>}

        {rows && !loading && (
          <>
            {readyIds.length > 0 && (
              <div className="flex gap-2">
                <Button variant="outline" size="sm" onClick={() => setChecked(new Set(readyIds))}>
                  Select all ready ({readyIds.length})
                </Button>
                {checked.size > 0 && (
                  <Button variant="ghost" size="sm" onClick={() => setChecked(new Set())}>
                    Clear
                  </Button>
                )}
              </div>
            )}
            <div className="divide-y rounded-md border">
              {visible.map((r) => (
                <div key={r.searchId} className="p-2.5 text-sm">
                  <div className="flex items-center gap-2">
                    <span className="font-medium">{r.name}</span>
                    <span className="ml-auto text-xs text-muted-foreground">
                      {r.error ??
                        (r.historics.length === 0
                          ? onlyReady
                            ? "No previews ready"
                            : "No historics yet"
                          : `${r.historics.reduce((t, h) => t + (h.previewResult ?? 0), 0).toLocaleString()} items`)}
                    </span>
                  </div>
                  {r.historics.length > 0 && (
                    <div className="mt-1.5 space-y-1 pl-1">
                      {r.historics.map((h) => (
                        <label key={h.id} className="flex items-center gap-2 text-xs text-muted-foreground">
                          <Checkbox
                            disabled={!launchAction(h)}
                            checked={checked.has(h.id)}
                            onCheckedChange={(c) =>
                              setChecked((prev) => {
                                const next = new Set(prev);
                                if (c === true) next.add(h.id);
                                else next.delete(h.id);
                                return next;
                              })
                            }
                          />
                          <span className="w-36 shrink-0 text-foreground">{h.category}</span>
                          <span>
                            {shortDate(h.startDate)} to {shortDate(h.endDate)}
                          </span>
                          <span className="ml-auto flex items-center gap-2">
                            {h.previewResult != null && <span>{h.previewResult.toLocaleString()} items</span>}
                            {(h.previewResult ?? 0) > 250_000 && <Badge variant="secondary">Needs approval</Badge>}
                            <span>ordered {shortDate(h.createdAt)}</span>
                            <Badge variant="outline" className="text-[10px]">
                              {h.status}
                            </Badge>
                          </span>
                        </label>
                      ))}
                    </div>
                  )}
                </div>
              ))}
            </div>
            {checked.size > 0 && (
              <div className="rounded-md border bg-muted/40 p-3">
                <LaunchControls label={`${folderName} (existing previews)`} entries={entries} onQueued={() => setChecked(new Set())} />
              </div>
            )}
          </>
        )}
      </CardContent>
    </Card>
  );
}
