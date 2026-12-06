import { collections } from "@/lib/firestore/collections";
import { restoreSenderAction } from "@/app/actions/settings";
import { Button } from "@/components/ui/button";
import { formatDateTimeInIst } from "@/lib/dates";
import type { IgnoredSender } from "@/lib/types";

/** The one place ignored senders are listed; `/sources` only links here. */
export async function SendersTab() {
  const snapshot = await collections
    .ignoredSenders()
    .orderBy("lastUsedAt", "desc")
    .limit(200)
    .get();
  const senders = snapshot.docs.map((doc) => ({ id: doc.id, ...(doc.data() as IgnoredSender) }));

  return (
    <section className="space-y-4">
      <div>
        <h2 className="text-sm font-medium">Ignored senders</h2>
        <p className="text-xs text-muted-foreground">
          A sender you ignore stops entering the review queue. Restoring it here lets new mail from
          that sender through again; messages already dismissed stay dismissed.
        </p>
      </div>

      {senders.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          No ignored senders. “Ignore this sender” on the Sources review queue adds one here.
        </p>
      ) : (
        <div className="overflow-x-auto rounded-[var(--radius)] border bg-card">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b text-left text-xs uppercase tracking-wide text-muted-foreground">
                <th className="px-3 py-2 font-medium">Sender</th>
                <th className="px-3 py-2 text-right font-medium">Hits</th>
                <th className="px-3 py-2 font-medium">Created</th>
                <th className="px-3 py-2 font-medium">Last used</th>
                <th className="px-3 py-2 font-medium" />
              </tr>
            </thead>
            <tbody>
              {senders.map((sender) => (
                <tr key={sender.id} className="border-b last:border-0">
                  <td className="px-3 py-2">
                    <p className="text-xs text-muted-foreground">{sender.label ?? sender.sender}</p>
                    <p className="break-all text-[11px] text-muted-foreground">{sender.sender}</p>
                  </td>
                  <td className="px-3 py-2 text-right">{sender.hitCount}</td>
                  <td className="whitespace-nowrap px-3 py-2 text-muted-foreground">
                    {formatDateTimeInIst(sender.createdAt.toDate())}
                  </td>
                  <td className="whitespace-nowrap px-3 py-2 text-muted-foreground">
                    {formatDateTimeInIst(sender.lastUsedAt.toDate())}
                  </td>
                  <td className="px-3 py-2 text-right">
                    <form action={restoreSenderAction}>
                      <input type="hidden" name="id" value={sender.id} />
                      <Button type="submit" variant="ghost" size="sm">
                        Restore
                      </Button>
                    </form>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <p className="text-xs text-muted-foreground">
        Restoring does not un-dismiss messages already dismissed. They stay dismissed; only new mail is
        let through again.
      </p>
    </section>
  );
}
