"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { cn } from "@/lib/utils";
import { pendingCount, useQueue } from "@/lib/historic-queue/store";

// Searches / Historics links. The Historics link shows how many jobs are
// still waiting in the background queue.
export function HeaderNav() {
  const pathname = usePathname();
  const queue = useQueue();
  const pending = pendingCount(queue);

  const link = (href: string, label: string, active: boolean, badge?: number) => (
    <Link
      href={href}
      className={cn(
        "flex items-center gap-1.5 rounded-md px-2.5 py-1.5 text-sm transition-colors",
        active ? "bg-muted font-medium" : "text-muted-foreground hover:text-foreground",
      )}
    >
      {label}
      {badge ? (
        <span className="rounded-full bg-primary px-1.5 text-[11px] font-medium text-primary-foreground">{badge}</span>
      ) : null}
    </Link>
  );

  return (
    <nav className="flex items-center gap-1">
      {link("/", "Searches", pathname === "/" || pathname.startsWith("/searches"))}
      {link("/historics", "Historics", pathname.startsWith("/historics") || pathname.startsWith("/bulk/historics"), pending)}
    </nav>
  );
}
