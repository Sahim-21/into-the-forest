import { TreePine } from "lucide-react";
import { cn } from "@/lib/utils";

/** The small square mark shown beside the resort's name. Decoration only: the name is always given in words nearby. */
export function BrandMark({ className }: { className?: string }) {
  return (
    <span
      className={cn(
        "flex size-9 shrink-0 items-center justify-center rounded-lg bg-primary text-primary-foreground",
        className,
      )}
      aria-hidden="true"
    >
      <TreePine className="size-5" />
    </span>
  );
}
