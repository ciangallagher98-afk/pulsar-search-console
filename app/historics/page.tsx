import { getFolders } from "@/lib/pulsar/api";
import { withAuthGuard } from "@/lib/pulsar/guard";
import { AppHeader } from "@/components/app-header";
import { HistoricQueueDashboard } from "@/components/historic-queue-dashboard";
import { ExistingHistoricsLookup } from "@/components/existing-historics-lookup";

export const dynamic = "force-dynamic";

export default async function HistoricsPage() {
  const folders = await withAuthGuard(() => getFolders());

  return (
    <>
      <AppHeader />
      <main className="mx-auto max-w-5xl space-y-8 px-6 py-10">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Queue</h1>
          <p className="text-sm text-muted-foreground">
            Go-live starts, previews and ingestions queued from this browser, plus the historics Pulsar already holds
            for each folder.
          </p>
        </div>
        <HistoricQueueDashboard />
        <ExistingHistoricsLookup folders={folders} />
      </main>
    </>
  );
}
