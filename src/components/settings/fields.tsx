export const inputClass =
  "mt-1 h-9 w-full rounded-md border bg-background px-3 text-sm focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-primary";
export const labelClass =
  "block text-xs font-medium uppercase tracking-wide text-muted-foreground";

export interface CategoryOption {
  id: string;
  name: string;
  kind: string;
}

export interface AccountOption {
  id: string;
  name: string;
}

const GROUPS = [
  { kind: "expense", label: "Expenses" },
  { kind: "investment", label: "Investments" },
  { kind: "income", label: "Income" },
  { kind: "transfer", label: "Transfers" },
];

export function CategoryOptions({
  categories,
  allowEmpty,
}: {
  categories: CategoryOption[];
  allowEmpty?: boolean;
}) {
  return (
    <>
      {allowEmpty ? <option value="">Uncategorised</option> : null}
      {GROUPS.map((group) => {
        const items = categories.filter((category) => category.kind === group.kind);
        if (items.length === 0) return null;
        return (
          <optgroup key={group.kind} label={group.label}>
            {items.map((category) => (
              <option key={category.id} value={category.id}>
                {category.name}
              </option>
            ))}
          </optgroup>
        );
      })}
    </>
  );
}

export function AccountOptions({
  accounts,
  emptyLabel,
}: {
  accounts: AccountOption[];
  emptyLabel: string;
}) {
  return (
    <>
      <option value="">{emptyLabel}</option>
      {accounts.map((account) => (
        <option key={account.id} value={account.id}>
          {account.name}
        </option>
      ))}
    </>
  );
}
