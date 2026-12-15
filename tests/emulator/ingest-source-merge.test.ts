import "./env";

import { beforeEach, describe, expect, test } from "bun:test";
import { collections } from "@/lib/firestore/collections";
import { Timestamp } from "firebase-admin/firestore";
import { ingestAlert, loadIngestContext } from "@/lib/ingest/ingest";
import { resetAndSeed } from "./harness";

/**
 * One card spend reaches the phone first: the bank cut the payee to
 * "WWWYESM11826281". The next day's mail names "YES MADAM". Both messages are
 * one payment, and the row must keep the mail's clearer name.
 */
const SMS_BODY =
  "Rs.8095 spent on HDFC Bank Card x2911 at WWWYESM11826281 on 2026-12-13:15:42:57." +
  "Not U? To Block & Reissue Call 18002586161/SMS BLOCK CC 2911 to 7308080808";
const MAIL_BODY =
  "Dear Customer, Rs.8,095.00 spent on your HDFC Bank Credit Card ending 2911 at YES MADAM " +
  "on 13-12-2026 at 15:42:57. Available limit Rs.1,00,000.";

async function ingest(
  kind: "sms" | "gmail",
  externalId: string,
  body: string,
  from: string,
  receivedAt: string,
) {
  const ctx = await loadIngestContext();
  return ingestAlert(
    {
      sourceId: kind === "sms" ? "sms-phone" : "gmail-primary",
      kind,
      externalId,
      from,
      subject: null,
      body,
      receivedAt: new Date(receivedAt),
    },
    ctx,
  );
}

async function sms(externalId: string) {
  return ingest("sms", externalId, SMS_BODY, "JX-HDFCBK-S", "2026-12-13T10:13:00.000Z");
}

async function mail(externalId: string) {
  return ingest(
    "gmail",
    externalId,
    MAIL_BODY,
    "HDFC Bank <alerts@hdfcbank.net>",
    "2026-12-14T02:00:00.000Z",
  );
}

beforeEach(async () => {
  await resetAndSeed();
});

describe("one payment from two sources", () => {
  test("the mail merges into the SMS row and replaces the cut name", async () => {
    const first = await sms("yesm-1");
    expect(first.outcome).toBe("created");

    let rows = await collections.txn().get();
    expect(rows.size).toBe(1);
    expect(rows.docs[0]?.data().merchantRaw).toBe("WWW YESM");

    const second = await mail("yesm-mail-1");
    expect(second.outcome).toBe("merged");
    expect(second.txnId).toBe(first.txnId);

    rows = await collections.txn().get();
    expect(rows.size).toBe(1);
    const row = rows.docs[0]?.data();
    expect(row?.merchantRaw).toBe("YES MADAM");
    expect(row?.merchantTokens).toContain("madam");
    expect(row?.alertCount).toBe(2);
  });

  test("an SMS that arrives after the mail never makes the name worse", async () => {
    const first = await mail("yesm-mail-2");
    expect(first.outcome).toBe("created");

    const second = await sms("yesm-2");
    expect(second.outcome).toBe("merged");
    expect(second.txnId).toBe(first.txnId);

    const rows = await collections.txn().get();
    expect(rows.size).toBe(1);
    expect(rows.docs[0]?.data().merchantRaw).toBe("YES MADAM");
  });

  test("a mail still finds a row whose stored dedupe name is the old glued one", async () => {
    const first = await sms("yesm-3");
    expect(first.outcome).toBe("created");

    // A row ingested before the name was split keeps "wwwyesm" in its dedupe
    // documents even after the row itself reads "WWW YESM".
    const keys = await collections.dedupeKeys().get();
    for (const doc of keys.docs) {
      if (doc.data().txnId === first.txnId) await doc.ref.update({ merchantNorm: "wwwyesm" });
    }

    const second = await mail("yesm-mail-3");
    expect(second.outcome).toBe("merged");
    expect(second.txnId).toBe(first.txnId);

    const row = (await collections.txn().doc(first.txnId!).get()).data();
    expect(row?.merchantRaw).toBe("YES MADAM");
  });

  test("HDFC's SMS name and mail name for one Blinkit payment merge", async () => {
    const smsBody =
      "Rs.149 spent on HDFC Bank Card x2911 at GROFERSC4747829 on 2026-12-15:12:49:31." +
      "Not U? To Block & Reissue Call 18002586161/SMS BLOCK CC 2911 to 7308080808";
    const mailBody =
      "Dear Customer, Greetings from HDFC Bank. We would like to inform you that Rs. 149.00 " +
      "has been debited from your HDFC Bank Credit Card ending 2911 towards BLINKIT on 15 Dec, " +
      "2026 at 12:49:32 . (This is a system-generated email.Please do not reply)";

    const first = await ingest("sms", "blinkit-sms-1", smsBody, "JD-HDFCBK-S", "2026-12-15T07:19:38.000Z");
    expect(first.outcome).toBe("created");

    const second = await ingest(
      "gmail",
      "blinkit-mail-1",
      mailBody,
      "HDFC Bank InstaAlerts <alerts@hdfcbank.bank.in>",
      "2026-12-15T07:19:43.000Z",
    );
    expect(second.outcome).toBe("merged");
    expect(second.txnId).toBe(first.txnId);

    const rows = await collections.txn().get();
    expect(rows.size).toBe(1);
  });

  test("a category edit does not block the mail's current shop name", async () => {
    const smsBody =
      "Rs.149 spent on HDFC Bank Card x2911 at GROFERSC4747829 on 2026-12-15:12:49:31." +
      "Not U? To Block & Reissue Call 18002586161/SMS BLOCK CC 2911 to 7308080808";
    const mailBody =
      "Dear Customer, Greetings from HDFC Bank. We would like to inform you that Rs. 149.00 " +
      "has been debited from your HDFC Bank Credit Card ending 2911 towards BLINKIT on 15 Dec, " +
      "2026 at 12:49:32 . (This is a system-generated email.Please do not reply)";
    const first = await ingest("sms", "blinkit-sms-2", smsBody, "JD-HDFCBK-S", "2026-12-15T07:19:38.000Z");
    expect(first.outcome).toBe("created");
    // The owner picked a category; the merchant name still came from the bank.
    await collections.txn().doc(first.txnId!).update({ categorySource: "manual" });

    const second = await ingest(
      "gmail",
      "blinkit-mail-2",
      mailBody,
      "HDFC Bank InstaAlerts <alerts@hdfcbank.bank.in>",
      "2026-12-15T07:19:43.000Z",
    );
    expect(second.outcome).toBe("merged");
    const row = (await collections.txn().doc(first.txnId!).get()).data();
    expect(row?.merchantRaw).toBe("BLINKIT");
  });

  test("a name the owner typed is never replaced", async () => {
    const first = await sms("yesm-4");
    expect(first.outcome).toBe("created");
    await collections.txn().doc(first.txnId!).update({ merchantManual: true });

    const second = await mail("yesm-mail-4");
    expect(second.outcome).toBe("merged");
    const row = (await collections.txn().doc(first.txnId!).get()).data();
    expect(row?.merchantRaw).toBe("WWW YESM");
  });
});

describe("account resolution", () => {
  test("an unknown last4 is not filed under another account at the same bank", async () => {
    const now = Timestamp.now();
    await collections.accounts().doc("hdfc-savings").set({
      name: "HDFC Savings",
      kind: "bank",
      institution: "HDFC Bank",
      last4: "4321",
      creditLimitPaise: null,
      statementDay: null,
      paymentDays: null,
      isActive: true,
      openingBalancePaise: null,
      openingBalanceAt: null,
      createdAt: now,
      updatedAt: now,
    });
    const body =
      "Dear Customer, Rs.100.00 has been debited from your HDFC Bank Credit Card ending 9999 " +
      "towards TEST SHOP on 13 Dec, 2026. (This is a system-generated email.Please do not reply)";
    const result = await ingest(
      "gmail",
      "unknown-card-1",
      body,
      "HDFC Bank InstaAlerts <alerts@hdfcbank.com>",
      "2026-12-14T02:00:00.000Z",
    );
    expect(result.outcome).toBe("created");
    const row = (await collections.txn().doc(result.txnId!).get()).data();
    expect(row?.last4).toBe("9999");
    expect(row?.accountId).toBeNull();
  });
});
