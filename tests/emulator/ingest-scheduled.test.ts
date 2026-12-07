import "./env";

import { beforeEach, describe, expect, test } from "bun:test";
import { collections } from "@/lib/firestore/collections";
import { ingestAlert, loadIngestContext } from "@/lib/ingest/ingest";
import { resetAndSeed } from "./harness";

async function ingest(externalId: string, body: string) {
  const ctx = await loadIngestContext();
  return ingestAlert(
    {
      sourceId: "sms-phone",
      kind: "sms",
      externalId,
      from: "JM-RBLCRD-S",
      subject: null,
      body,
      receivedAt: new Date("2026-12-03T15:00:00.000Z"),
    },
    ctx,
  );
}

beforeEach(async () => {
  await resetAndSeed();
});

describe("scheduled alerts", () => {
  test("a scheduled debit writes no row, and the real debit does", async () => {
    const scheduled = await ingest(
      "scheduled-1",
      "Payment to Rentomojo Limited for Rs. 7550.00 is scheduled for debit on 04-12-26 on RBL Bank Credit Card 5278 for Mandate Ref no : MANDATE001. To stop, login at the bank website",
    );
    expect(scheduled.outcome).toBe("ignored");
    expect((await collections.txn().get()).size).toBe(0);

    // The alert is kept as evidence, never as a payment.
    const stored = await collections.rawAlerts().doc("sms-phone_scheduled-1").get();
    expect(stored.data()?.parseStatus).toBe("ignored");
    expect(stored.data()?.txnId).toBeNull();

    const real = await ingest(
      "scheduled-2",
      "ALERT: You have spent INR 7,550.00 at RAZ*RENTOMOJO LIMITED using your RBL Bank Credit card (xx5278) on 04-12-2026 without using OTP/PIN.",
    );
    expect(real.outcome).toBe("created");
    const txns = await collections.txn().get();
    expect(txns.size).toBe(1);
    expect(txns.docs[0]?.data().merchantRaw).toBe("RAZ*RENTOMOJO LIMITED");
  });
});
