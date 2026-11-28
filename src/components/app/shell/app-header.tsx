import Link from "next/link";
import { LogOut } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { BrandMark } from "@/components/app/brand-mark";
import { GlobalSearch } from "@/components/app/shell/top-controls";

/** "Asha Rao" -> "AR". Decoration beside the written name. */
function initials(name: string): string {
  return name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((word) => word.charAt(0).toUpperCase())
    .join("");
}

/** The top bar: resort name, search, who is signed in, sign out. It stays in view while the page scrolls. */
export function AppHeader({
  fullName,
  role,
  signOut,
}: {
  fullName: string;
  role: "owner" | "manager";
  signOut: (formData: FormData) => void | Promise<void>;
}) {
  return (
    <header className="sticky top-0 z-30 flex h-16 items-center gap-3 border-b bg-background px-3 sm:px-4">
      <Link
        href="/dashboard"
        className="flex shrink-0 items-center gap-2.5 font-semibold tracking-tight lg:w-60"
      >
        <BrandMark />
        <span className="sr-only lg:not-sr-only">Into the Forest Resort</span>
      </Link>
      <GlobalSearch />
      <div className="ml-auto flex items-center gap-2 sm:gap-3">
        <Link
          href="/account"
          className="hidden items-center gap-2.5 rounded-lg px-2 py-1 hover:bg-muted sm:flex"
        >
          <span
            className="flex size-9 shrink-0 items-center justify-center rounded-full bg-muted text-sm font-semibold"
            aria-hidden="true"
          >
            {initials(fullName)}
          </span>
          <span className="grid justify-items-start gap-0.5">
            <span className="text-sm leading-tight font-medium">
              {fullName}
            </span>
            <Badge variant="secondary">
              {role === "owner" ? "Owner" : "Manager"}
            </Badge>
          </span>
        </Link>
        <form action={signOut}>
          <Button type="submit" variant="outline" className="min-h-11 min-w-11">
            <LogOut aria-hidden="true" />
            <span className="sr-only md:not-sr-only">Sign out</span>
          </Button>
        </form>
      </div>
    </header>
  );
}
