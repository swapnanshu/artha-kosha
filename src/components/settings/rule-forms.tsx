"use client";

import { useActionState, useState } from "react";
import { createRuleAction, updateRuleAction } from "@/app/actions/settings";
import { Button } from "@/components/ui/button";
import { idleForm, type FormState } from "@/lib/form-state";
import { merchantRuleKey, normalizeMerchant } from "@/lib/merchant";
import {
  AccountOptions,
  CategoryOptions,
  inputClass,
  labelClass,
  type AccountOption,
  type CategoryOption,
} from "./fields";

interface RuleFormProps {
  categories: CategoryOption[];
  accounts: AccountOption[];
}

/** Creating teaches a merchant; an existing key is replaced, never duplicated. */
export function RuleCreateForm({ categories, accounts, existingKeys }: RuleFormProps & { existingKeys: string[] }) {
  const [state, formAction, pending] = useActionState<FormState, FormData>(createRuleAction, idleForm);
  const [token, setToken] = useState("");

  const normalised = normalizeMerchant(token);
  const key = normalised ? merchantRuleKey(normalised) : "";
  const replaces = key !== "" && existingKeys.includes(key);

  return (
    <form action={formAction} className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
      <label className={labelClass}>
        Merchant token
        <input
          name="token"
          value={token}
          onChange={(event) => setToken(event.target.value)}
          required
          autoComplete="off"
          placeholder="swiggy"
          className={inputClass}
        />
      </label>
      <label className={labelClass}>
        Category
        <select name="categoryId" required defaultValue="" className={inputClass}>
          <option value="" disabled>
            Choose a category
          </option>
          <CategoryOptions categories={categories} />
        </select>
      </label>
      <label className={labelClass}>
        Account (optional)
        <select name="accountId" defaultValue="" className={inputClass}>
          <AccountOptions accounts={accounts} emptyLabel="Any account" />
        </select>
      </label>
      <div className="flex flex-col justify-end gap-2">
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" name="autoApply" defaultChecked className="h-4 w-4" />
          Auto-apply
        </label>
        <Button type="submit" disabled={pending} className="w-full">
          {pending ? "Saving…" : "Add rule"}
        </Button>
      </div>

      {replaces ? (
        <p className="text-xs text-warning sm:col-span-2 lg:col-span-4">
          This merchant already has a rule; saving replaces it.
        </p>
      ) : null}
      {state.status === "error" ? (
        <p role="alert" className="text-sm text-danger sm:col-span-2 lg:col-span-4">
          {state.message}
        </p>
      ) : null}
      {state.status === "ok" ? (
        <p className="text-sm text-primary sm:col-span-2 lg:col-span-4">{state.message}</p>
      ) : null}
    </form>
  );
}

export function RuleEditForm({
  rule,
  categories,
  accounts,
}: RuleFormProps & {
  rule: { id: string; token: string; categoryId: string | null; accountId: string | null; autoApply: boolean };
}) {
  const [state, formAction, pending] = useActionState<FormState, FormData>(updateRuleAction, idleForm);

  return (
    <form action={formAction} className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
      <input type="hidden" name="id" value={rule.id} />
      <label className={labelClass}>
        Category
        <select name="categoryId" required defaultValue={rule.categoryId ?? ""} className={inputClass}>
          <option value="" disabled>
            Choose a category
          </option>
          <CategoryOptions categories={categories} />
        </select>
      </label>
      <label className={labelClass}>
        Account
        <select name="accountId" defaultValue={rule.accountId ?? ""} className={inputClass}>
          <AccountOptions accounts={accounts} emptyLabel="Any account" />
        </select>
      </label>
      <div className="flex flex-col justify-end gap-2">
        <label className="flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            name="autoApply"
            defaultChecked={rule.autoApply}
            className="h-4 w-4"
          />
          Auto-apply
        </label>
        <Button type="submit" variant="outline" size="sm" disabled={pending}>
          {pending ? "Saving…" : "Save rule"}
        </Button>
      </div>
      {state.status === "error" ? (
        <p role="alert" className="text-sm text-danger sm:col-span-2 lg:col-span-4">
          {state.message}
        </p>
      ) : null}
      {state.status === "ok" ? (
        <p className="text-sm text-primary sm:col-span-2 lg:col-span-4">{state.message}</p>
      ) : null}
    </form>
  );
}
