import Link from "next/link";
import { getFolders } from "@/lib/pulsar/api";
import { withAuthGuard } from "@/lib/pulsar/guard";
import { AppHeader } from "@/components/app-header";
import { HistoricOrderForm } from "@/components/historic-order-form";

export const dynamic = "force-dynamic";

interface PageProps {
  searchParams: Promise<{ ids?: string }>;
}

export default async function OrderHistoricsPage({ searchParams }: PageProps) {
  const { ids } = await searchParams;
  const searchIds = (ids ?? "").split(",").map((id) => id.trim()).filter(Boolean);
  const folders = await withAuthGuard(() => getFolders());

  return (
    <>
      <AppHeader />
      <main className="mx-auto max-w-4xl px-6 py-10">
        <Link href="/historics" className="text-sm text-muted-foreground hover:underline">
          ← Historics status
        </Link>
        <h1 className="mt-2 text-2xl font-semibold tracking-tight">Order historic previews</h1>
        <p className="mb-8 text-sm text-muted-foreground">
          Pick whole folders or individual searches. Previews run in the background; you launch the ones you want
          from the Historics page once they&apos;re ready.
        </p>
        <HistoricOrderForm folders={folders} initialSearchIds={searchIds} />
      </main>
    </>
  );
}
