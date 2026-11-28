import type { ReactNode } from "react";
import { BrandMark } from "@/components/app/brand-mark";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";

/** Centred card used by every sign-in screen. */
export function AuthShell({
  title,
  description,
  children,
}: {
  title: string;
  description?: string;
  children: ReactNode;
}) {
  return (
    <main className="flex flex-1 flex-col items-center justify-center gap-5 p-4">
      <div className="flex flex-col items-center gap-2">
        <BrandMark className="size-12 rounded-xl [&>svg]:size-7" />
        <p className="text-lg font-semibold tracking-tight">
          Into the Forest Resort
        </p>
      </div>
      <Card className="w-full max-w-md shadow-lg">
        <CardHeader>
          <CardTitle className="text-2xl">{title}</CardTitle>
          {description ? (
            <CardDescription>{description}</CardDescription>
          ) : null}
        </CardHeader>
        <CardContent>{children}</CardContent>
      </Card>
    </main>
  );
}
