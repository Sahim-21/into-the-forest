/**
 * Migration 37: a guest typed on Edit Booking is saved, with the payload the screen really builds. EDG-..
 */
import { beforeAll, describe, expect, it } from "vitest";
import { expectDbError } from "./harness";
import { createBooking, setupWorld, type World } from "./fixtures";
import { buildPayload, valuesFromBooking } from "@/lib/bookings/form";

let w: World;
beforeAll(async () => {
  w = await setupWorld();
}, 120_000);

const booking = async (id: string) =>
  (
    await w.db.q<{
      guest_id: string;
      guest_name: string;
      guest_mobile: string;
      version: number;
    }>(
      `select guest_id, guest_name, guest_mobile, version from public.bookings where id = $1`,
      [id],
    )
  )[0];
const guests = async () =>
  (await w.db.q<{ n: number }>(`select count(*)::int n from public.guests`))[0]
    .n;

/** What the Edit Booking screen sends after changing the guest fields to `guest`. */
async function screenPayload(
  id: string,
  guest: { guestId: string | null; guestName: string; guestMobile: string },
) {
  const [row] = await w.db.q<{ b: Parameters<typeof valuesFromBooking>[0] }>(
    `select to_json(b) b from public.bookings b where id = $1`,
    [id],
  );
  const values = { ...valuesFromBooking(row.b, null), ...guest };
  return buildPayload(values, "edit").payload;
}

const save = async (id: string, payload: unknown, version?: number) => {
  const v = version ?? (await booking(id)).version;
  return w.db.as({ role: "authenticated", uid: w.manager }, () =>
    w.db.q(`select public.update_booking($1, $2, $3::jsonb)`, [
      id,
      v,
      JSON.stringify(payload),
    ]),
  );
};

describe("EDG: a new guest on Edit Booking (migration 37)", () => {
  it("EDG-01: a typed name and mobile become a new guest, linked to the booking", async () => {
    const b = await createBooking(w);
    const before = await guests();
    await save(
      b.id,
      await screenPayload(b.id, {
        guestId: null,
        guestName: "Brand New Guest",
        guestMobile: "9000012345",
      }),
    );
    const now = await booking(b.id);
    expect(now).toMatchObject({
      guest_name: "Brand New Guest",
      guest_mobile: "9000012345",
    });
    expect(now.guest_id).not.toBe(w.guestId);
    expect(await guests()).toBe(before + 1);
    // the old guest's record is untouched
    const [old] = await w.db.q<{ full_name: string }>(
      `select full_name from public.guests where id = $1`,
      [w.guestId],
    );
    expect(old.full_name).not.toBe("Brand New Guest");
  });

  it("EDG-02: saving without touching the guest adds nobody", async () => {
    const b = await createBooking(w);
    const was = await booking(b.id);
    const before = await guests();
    await save(
      b.id,
      await screenPayload(b.id, {
        guestId: was.guest_id,
        guestName: was.guest_name,
        guestMobile: was.guest_mobile,
      }),
    );
    expect(await booking(b.id)).toMatchObject({ guest_id: was.guest_id });
    expect(await guests()).toBe(before);
  });

  it("EDG-03: a bad mobile is refused and a refused save leaves no stray guest", async () => {
    const b = await createBooking(w);
    const before = await guests();
    const typed = { guestId: null, guestName: "Nobody", guestMobile: "12" };
    await expectDbError(
      save(b.id, await screenPayload(b.id, typed)),
      "INVALID_INPUT",
    );
    await expectDbError(
      save(
        b.id,
        await screenPayload(b.id, { ...typed, guestMobile: "9000054321" }),
        99,
      ),
      "STALE_RECORD",
    );
    expect(await guests()).toBe(before);
  });
});
