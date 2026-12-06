"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { cn } from "@/lib/utils";

/**
 * The app shell is a server layout, so the current section is read here. A
 * section stays current on its children (`/ledger/[id]` keeps Ledger lit), and
 * the plain `/settings?tab=` links resolve against `/settings`.
 */
export function NavLink({ href, label }: { href: string; label: string }) {
  const pathname = usePathname();
  const active = pathname === href || pathname.startsWith(`${href}/`);

  return (
    <Link
      href={href}
      aria-current={active ? "page" : undefined}
      className={cn(
        "rounded-md px-3 py-1.5 transition-colors hover:bg-muted hover:text-foreground",
        active ? "bg-muted font-medium text-foreground" : "text-muted-foreground",
      )}
    >
      {label}
    </Link>
  );
}
