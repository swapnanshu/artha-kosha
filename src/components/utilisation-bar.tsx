import { utilisationBand, type UtilisationBand } from "@/lib/card-metrics";
import { cn } from "@/lib/utils";

const FILL: Record<UtilisationBand, string> = {
  neutral: "bg-muted-foreground/40",
  primary: "bg-primary",
  warning: "bg-warning",
  destructive: "bg-danger",
};

/**
 * A limit gauge. The bar is clamped at 100% so an over-limit card cannot paint
 * outside its track, while the percentage next to it stays truthful.
 */
export function UtilisationBar({
  basisPoints,
  label,
  className,
}: {
  basisPoints: number;
  label: string;
  className?: string;
}) {
  const percent = Math.round(Math.min(Math.max(basisPoints, 0), 10_000) / 100);

  return (
    <div
      role="progressbar"
      aria-label={label}
      aria-valuenow={percent}
      aria-valuemin={0}
      aria-valuemax={100}
      className={cn("h-1.5 overflow-hidden rounded-full bg-muted", className)}
    >
      <div
        className={cn("h-full rounded-full", FILL[utilisationBand(basisPoints)])}
        style={{ width: `${percent}%` }}
      />
    </div>
  );
}
