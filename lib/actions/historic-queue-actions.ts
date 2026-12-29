"use server";

// Read-only lookups for the background historics queue and the Historics
// status page. None of these create jobs on Pulsar, so they aren't paced by
// the job gap — just concurrency-capped like the other bulk reads.

import { getFolders, getHistorics, getSearch, getSearches } from "@/lib/pulsar/api";
import { PulsarAuthError } from "@/lib/pulsar/client";
import { runInBatches } from "@/lib/pulsar/batch";
import { SESSION_EXPIRED_MESSAGE } from "@/lib/pulsar/bulk-result";
import type { Category, Folder, Historic, Search } from "@/lib/pulsar/types";

export interface QueueSearch {
  id: string;
  name: string;
  categories: Category[];
  folderName?: string;
}

export type ResolveResult = { ok: true; searches: QueueSearch[] } | { ok: false; error: string };

function describe(error: unknown): string {
  if (error instanceof PulsarAuthError) return SESSION_EXPIRED_MESSAGE;
  return error instanceof Error ? error.message : "Something went wrong talking to Pulsar.";
}

function toQueueSearch(s: Search, folderName?: string): QueueSearch {
  return { id: String(s.id), name: s.name || `Search ${s.id}`, categories: s.categories ?? [], folderName };
}

// Turns a mix of folder IDs and search IDs into one de-duplicated list of
// searches with their data sources, so the order form can show what will be
// queued and default the data sources to the ones those searches use.
export async function resolveSearchesForHistorics(input: {
  searchIds: string[];
  folderIds: number[];
}): Promise<ResolveResult> {
  try {
    const byId = new Map<string, QueueSearch>();

    if (input.folderIds.length > 0) {
      const folders = await getFolders();
      const names = new Map(folders.map((f) => [f.id, f.name]));
      for (const folderId of input.folderIds) {
        const connection = await getSearches({ folderId: String(folderId), first: Infinity });
        for (const search of connection.nodes) {
          const id = String(search.id);
          if (!byId.has(id)) byId.set(id, toQueueSearch(search, names.get(folderId)));
        }
      }
    }

    const loose = input.searchIds.filter((id) => !byId.has(id));
    const { results } = await runInBatches(loose, async (id) => getSearch(id), { concurrency: 3, delayMs: 200 });
    for (const search of results) {
      if (search) byId.set(String(search.id), toQueueSearch(search));
    }

    return { ok: true, searches: Array.from(byId.values()) };
  } catch (error) {
    return { ok: false, error: describe(error) };
  }
}

export type FoldersResult = { ok: true; folders: Folder[] } | { ok: false; error: string };

export async function listFoldersAction(): Promise<FoldersResult> {
  try {
    return { ok: true, folders: await getFolders() };
  } catch (error) {
    return { ok: false, error: describe(error) };
  }
}

export interface SearchHistorics {
  searchId: string;
  name: string;
  historics: Historic[];
  error?: string;
}

export type FolderHistoricsResult =
  | { ok: true; searches: SearchHistorics[] }
  | { ok: false; error: string };

// Every historic Pulsar already holds for each search in a folder: previews
// waiting to be launched, ingestions running, finished pulls. This is what
// lets the status page show "already previewed" even for previews created
// somewhere else, or before the browser's queue was cleared.
export async function listFolderHistorics(folderId: number): Promise<FolderHistoricsResult> {
  try {
    const connection = await getSearches({ folderId: String(folderId), first: Infinity });
    const { results } = await runInBatches(
      connection.nodes,
      async (search): Promise<SearchHistorics> => {
        const name = search.name || `Search ${search.id}`;
        try {
          return { searchId: String(search.id), name, historics: await getHistorics(String(search.id)) };
        } catch (error) {
          return { searchId: String(search.id), name, historics: [], error: describe(error) };
        }
      },
      { concurrency: 3, delayMs: 200 },
    );
    if (results.some((r) => r.error === SESSION_EXPIRED_MESSAGE)) {
      return { ok: false, error: SESSION_EXPIRED_MESSAGE };
    }
    return { ok: true, searches: results };
  } catch (error) {
    return { ok: false, error: describe(error) };
  }
}
