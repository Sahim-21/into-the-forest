import Link from "next/link";
import { DateText } from "@/components/app/date-text";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";

/** The first of the rooms agents hold, and how many more there are. */
export function AgentHoldsList({
  holds,
  total,
}: {
  holds: { id: string; day: string; agent: string; room: string }[];
  total: number;
}) {
  if (!holds.length) return null;
  return (
    <Alert role="status">
      <AlertTitle>Rooms held by agents</AlertTitle>
      <AlertDescription className="grid justify-items-start gap-2">
        <ul className="grid gap-1">
          {holds.map((h) => (
            <li key={h.id}>
              <DateText value={h.day} />: {h.room}, <strong>{h.agent}</strong>
            </li>
          ))}
        </ul>
        {total > holds.length ? (
          <p>{total - holds.length} more are in the Owner sheet.</p>
        ) : null}
        <p>
          To book one, add a booking for that date, choose the room and tick
          that it is the agent&apos;s. To free one, remove the name from the
          Owner sheet.
        </p>
        <Link
          href="/bookings/new"
          className="inline-flex min-h-11 items-center font-medium underline"
        >
          Add booking
        </Link>
      </AlertDescription>
    </Alert>
  );
}
