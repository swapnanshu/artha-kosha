"use client";

import { useActionState } from "react";
import { createCategoryAction, updateCategoryAction } from "@/app/actions/settings";
import { Button } from "@/components/ui/button";
import { idleForm, type FormState } from "@/lib/form-state";
import { categoryKindLabel, CATEGORY_KINDS } from "@/lib/labels";
import { CATEGORY_COLORS } from "@/lib/schemas";
import { inputClass, labelClass } from "./fields";

const COLOR_LABELS: Record<string, string> = {
  "#16a34a": "Green",
  "#f97316": "Orange",
  "#0ea5e9": "Sky",
  "#6366f1": "Indigo",
  "#ec4899": "Pink",
  "#14b8a6": "Teal",
  "#ef4444": "Red",
  "#a855f7": "Purple",
};

function ColorOptions({ value }: { value?: string }) {
  return (
    <>
      {CATEGORY_COLORS.map((color) => (
        <option key={color} value={color}>
          {COLOR_LABELS[color] ?? color}
        </option>
      ))}
      {value && !(CATEGORY_COLORS as readonly string[]).includes(value) ? (
        <option value={value}>{value}</option>
      ) : null}
    </>
  );
}

export function CategoryCreateForm() {
  const [state, formAction, pending] = useActionState<FormState, FormData>(createCategoryAction, idleForm);

  return (
    <form action={formAction} className="grid gap-3 sm:grid-cols-3">
      <label className={labelClass}>
        Name
        <input name="name" required autoComplete="off" placeholder="Pets" className={inputClass} />
      </label>
      <label className={labelClass}>
        Kind
        <select name="kind" defaultValue="expense" className={inputClass}>
          {CATEGORY_KINDS.filter((kind) => kind.value !== "uncategorised").map((kind) => (
            <option key={kind.value} value={kind.value}>
              {kind.label}
            </option>
          ))}
        </select>
      </label>
      <div className="flex items-end gap-2">
        <label className={`${labelClass} flex-1`}>
          Colour
          <select name="color" defaultValue={CATEGORY_COLORS[0]} className={inputClass}>
            <ColorOptions />
          </select>
        </label>
        <Button type="submit" disabled={pending}>
          {pending ? "Saving…" : "Add category"}
        </Button>
      </div>

      {state.status === "error" ? (
        <p role="alert" className="text-sm text-danger sm:col-span-3">
          {state.message}
        </p>
      ) : null}
      {state.status === "ok" ? <p className="text-sm text-primary sm:col-span-3">{state.message}</p> : null}
    </form>
  );
}

export function CategoryEditForm({
  category,
}: {
  category: { id: string; name: string; kind: string; color: string; sortOrder: number };
}) {
  const [state, formAction, pending] = useActionState<FormState, FormData>(updateCategoryAction, idleForm);

  return (
    <form action={formAction} className="grid gap-3 sm:grid-cols-4">
      <input type="hidden" name="id" value={category.id} />
      <label className={labelClass}>
        Name
        <input name="name" required defaultValue={category.name} className={inputClass} />
      </label>
      <label className={labelClass}>
        Colour
        <select name="color" defaultValue={category.color} className={inputClass}>
          <ColorOptions value={category.color} />
        </select>
      </label>
      <label className={labelClass}>
        Sort order
        <input
          name="sortOrder"
          type="number"
          min={0}
          max={9999}
          defaultValue={category.sortOrder}
          className={inputClass}
        />
      </label>
      <div className="flex flex-col justify-end gap-2">
        <p className="text-xs text-muted-foreground">Kind: {categoryKindLabel(category.kind)} (fixed)</p>
        <Button type="submit" variant="outline" size="sm" disabled={pending}>
          {pending ? "Saving…" : "Save category"}
        </Button>
      </div>
      {state.status === "error" ? (
        <p role="alert" className="text-sm text-danger sm:col-span-4">
          {state.message}
        </p>
      ) : null}
      {state.status === "ok" ? <p className="text-sm text-primary sm:col-span-4">{state.message}</p> : null}
    </form>
  );
}
