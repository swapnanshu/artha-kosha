import "server-only";
import { FieldValue, type DocumentReference, type Transaction, type WriteBatch } from "firebase-admin/firestore";
import { collections } from "@/lib/firestore/collections";
import type { AuditEntry } from "@/lib/types";

export interface AuditInput {
  actor: string;
  action: string;
  txnId?: string | null;
  before?: Record<string, unknown> | null;
  after?: Record<string, unknown> | null;
}

function auditData(input: AuditInput): AuditEntry {
  return {
    actor: input.actor,
    action: input.action,
    txnId: input.txnId ?? null,
    before: input.before ?? null,
    after: input.after ?? null,
    at: FieldValue.serverTimestamp(),
  } as unknown as AuditEntry;
}

/**
 * Every mutation writes one of these. `at` uses the server timestamp so the
 * ordering is Firestore's, not the caller's clock.
 */
export async function writeAudit(input: AuditInput): Promise<void> {
  await collections.audit().add(auditData(input));
}

/**
 * The same row inside the caller's batch or transaction, so an account edit and
 * its trail cannot land separately. The bound `set` sidesteps the two overload
 * sets that TS will not unify through a union.
 */
export function auditWrite(writer: Transaction | WriteBatch, input: AuditInput): void {
  const write = writer.set.bind(writer) as (ref: DocumentReference, data: AuditEntry) => unknown;
  write(collections.audit().doc(), auditData(input));
}
