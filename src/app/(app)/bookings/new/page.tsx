import type { Metadata } from "next";
import { NewBookingForm } from "@/components/app/bookings/new-booking-form";
import { ErrorState } from "@/components/app/states";
import { requireUser } from "@/lib/auth/session";
import { loadFormOptions } from "@/lib/bookings/data";
import { emptyForm } from "@/lib/bookings/form";
import { defaultSourceId } from "@/lib/bookings/new-booking";
import { isIsoDate, todayIst } from "@/lib/dates";
import { loadProviderChoices } from "@/lib/payments/data";
import { createClient } from "@/lib/supabase/server";

export const metadata: Metadata = { title: "Add booking" };

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

export default async function NewBookingPage({
  searchParams,
}: {
  searchParams: SearchParams;
}) {
  await requireUser();
  const sp = await searchParams;
  const options = await loadFormOptions();
  // the payment apps and card types for the advance
  const providers = await loadProviderChoices();
  const initial = emptyForm(todayIst());
  // "New booking for this guest" from a guest page
  const guestParam = Array.isArray(sp.guest) ? sp.guest[0] : sp.guest;
  if (
    guestParam &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
      guestParam,
    )
  ) {
    const supabase = await createClient();
    const { data } = await supabase
      .from("guests")
      .select("id, full_name, mobile, email")
      .eq("id", guestParam)
      .maybeSingle();
    if (data)
      Object.assign(initial, {
        guestId: data.id,
        guestName: data.full_name,
        guestMobile: data.mobile,
        guestEmail: data.email ?? "",
      });
  }
  // "Add Booking for this date" from the calendar: the check-in date is filled in
  const checkinParam = Array.isArray(sp.checkin) ? sp.checkin[0] : sp.checkin;
  if (checkinParam && isIsoDate(checkinParam))
    initial.checkInDate = checkinParam;
  // Single resort: auto-select the only active resort so the form never shows a resort picker
  if (options.ok && options.data.resorts.length > 0) {
    const active =
      options.data.resorts.find((r) => r.active) ?? options.data.resorts[0];
    initial.resortId = active.id;
  }
  if (options.ok)
    initial.coCategoryId = defaultSourceId(options.data.categories);
  return (
    <main data-compact className="flex flex-1 flex-col gap-4 p-3 sm:p-4">
      {options.ok ? (
        <NewBookingForm
          options={options.data}
          providers={providers}
          initial={initial}
        />
      ) : (
        <ErrorState
          title="The form could not be loaded"
          retryHref="/bookings/new"
        />
      )}
    </main>
  );
}
