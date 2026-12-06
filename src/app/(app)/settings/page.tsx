import type { Metadata } from "next";
import Link from "next/link";
import { cn } from "@/lib/utils";
import { RulesTab } from "./tabs/rules-tab";
import { MandatesTab } from "./tabs/mandates-tab";
import { CategoriesTab } from "./tabs/categories-tab";
import { SendersTab } from "./tabs/senders-tab";
import { DataTab } from "./tabs/data-tab";

export const metadata: Metadata = { title: "Settings" };
export const dynamic = "force-dynamic";

type SearchParams = Record<string, string | string[] | undefined>;

/** The only accepted `?tab=` values; anything else falls back to Rules. */
const TABS = [
  { id: "rules", label: "Rules" },
  { id: "mandates", label: "Mandates" },
  { id: "categories", label: "Categories" },
  { id: "senders", label: "Senders" },
  { id: "data", label: "Data" },
] as const;

type TabId = (typeof TABS)[number]["id"];

function first(value: string | string[] | undefined): string {
  if (Array.isArray(value)) return value[0] ?? "";
  return value ?? "";
}

function tabFrom(value: string): TabId {
  return TABS.find((tab) => tab.id === value)?.id ?? "rules";
}

/**
 * One route, five server-rendered tabs (`?tab=`). No client state: every tab is
 * a normal page with its own forms and Server Actions.
 */
export default async function SettingsPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const params = await searchParams;
  const tab = tabFrom(first(params.tab));

  return (
    <div className="space-y-5">
      <div>
        <h1 className="text-xl font-semibold tracking-tight">Settings</h1>
        <p className="text-sm text-muted-foreground">
          Behaviour the app learned, and the behaviour you want it to keep: rules, mandates,
          categories, senders and the state of your data.
        </p>
      </div>

      <nav aria-label="Settings sections" className="flex flex-wrap gap-1 border-b pb-2 text-sm">
        {TABS.map((item) => {
          const active = item.id === tab;
          return (
            <Link
              key={item.id}
              href={`/settings?tab=${item.id}`}
              aria-current={active ? "page" : undefined}
              className={cn(
                "rounded-md px-3 py-1.5 transition-colors focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-primary",
                active
                  ? "bg-primary font-medium text-primary-foreground"
                  : "text-muted-foreground hover:bg-muted hover:text-foreground",
              )}
            >
              {item.label}
            </Link>
          );
        })}
      </nav>

      {tab === "rules" ? <RulesTab q={first(params.q)} /> : null}
      {tab === "mandates" ? <MandatesTab params={params} /> : null}
      {tab === "categories" ? <CategoriesTab detail={first(params.detail)} /> : null}
      {tab === "senders" ? <SendersTab /> : null}
      {tab === "data" ? <DataTab /> : null}
    </div>
  );
}
