import "server-only";
import { collections } from "@/lib/firestore/collections";
import type { Category } from "@/lib/types";

export interface CategoryWithId extends Category {
  id: string;
}

/** Every category, including archived ones: old rows still resolve their name. */
export async function listCategories(): Promise<CategoryWithId[]> {
  const snapshot = await collections.categories().orderBy("sortOrder", "asc").get();
  return snapshot.docs.map((doc) => ({ id: doc.id, ...(doc.data() as Category) }));
}

/** What a picker offers: archived categories are hidden, never deleted. */
export async function listActiveCategories(): Promise<CategoryWithId[]> {
  return (await listCategories()).filter((category) => !category.isArchived);
}

/**
 * One `count()` aggregation for one category, run only when the owner opens its
 * detail panel. Counting every category up front would be N reads per page.
 */
export async function countTxnsForCategory(categoryId: string): Promise<number> {
  const snapshot = await collections.txn().where("categoryId", "==", categoryId).count().get();
  return snapshot.data().count;
}
