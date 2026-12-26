"use client";
import { useState, useTransition } from "react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { retryFailedSyncsAction } from "@/lib/sheets/actions";

/** For the Owner: how many bookings are not yet in the Google Sheets, and a button to try them again. */
export function SheetSyncNotice({ waiting }: { waiting: number }) {
  const [busy, start] = useTransition();
  const [message, setMessage] = useState("");
  if (waiting === 0 && !message) return null;
  return (
    <Alert role="status">
      <AlertTitle>
        {waiting === 0
          ? "The Google Sheets are up to date"
          : `${waiting} ${waiting === 1 ? "booking is" : "bookings are"} not in the Google Sheets yet`}
      </AlertTitle>
      <AlertDescription className="grid justify-items-start gap-2">
        {message ? <p>{message}</p> : null}
        {waiting > 0 ? (
          <Button
            type="button"
            variant="outline"
            disabled={busy}
            onClick={() =>
              start(async () => {
                try {
                  setMessage(await retryFailedSyncsAction());
                } catch {
                  setMessage("That did not work. Please try again.");
                }
              })
            }
          >
            {busy ? "Retrying…" : "Retry failed syncs"}
          </Button>
        ) : null}
      </AlertDescription>
    </Alert>
  );
}
