/**
 * The waiting list: reception adds a patient (one open entry per service), booking that service
 * takes them off the list, removing and expiring work, and when a matching time is free the first
 * in line are offered it — at most 3 patients per time, morning / evening respected.
 */
import { afterAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { closeDb } from "@/db/client";
import { waitlistEntries } from "@/db/schema";
import { withActor } from "@/lib/auth/db";
import { PermissionError } from "@/lib/auth/permissions";
import { bookAppointment } from "@/lib/booking/engine";
import { riyadhDay } from "@/lib/booking/time";
import { findOffers, offerLink } from "@/lib/waitlist/offers";
import {
  addToWaitlist,
  expireOld,
  fitsTimePref,
  listWaitlist,
  removeFromWaitlist,
  waitingCount,
  type WaitlistInput,
} from "@/lib/waitlist/waitlist";
import { drSara, member, patient, reception, RIYADH, riyadhAt, service } from "./fixtures";

afterAll(closeDb);

const SVC = service("chemical_peeling");
const SARA = member("derma-dr-sara");
// "Now" for these tests: a Sunday morning in 2036 (dates no other test uses).
const NOW = new Date("2036-09-14T07:00:00+03:00");

const entry = (file: string, over: Partial<WaitlistInput> = {}): WaitlistInput => ({
  branchId: RIYADH,
  patientId: patient(file),
  serviceId: SVC,
  practitionerId: SARA,
  fromDay: "2036-09-15",
  toDay: "2036-09-16",
  timePref: "any",
  ...over,
});
const statusOf = async (id: string) =>
  (
    await withActor(reception, (tx) =>
      tx.select().from(waitlistEntries).where(eq(waitlistEntries.id, id)),
    )
  )[0]!;

describe("time of day", () => {
  it("morning = before 13:00, evening = from 13:00 (Riyadh)", () => {
    expect(fitsTimePref(new Date("2036-09-15T12:45:00+03:00"), "morning")).toBe(true);
    expect(fitsTimePref(new Date("2036-09-15T13:00:00+03:00"), "morning")).toBe(false);
    expect(fitsTimePref(new Date("2036-09-15T13:00:00+03:00"), "evening")).toBe(true);
    expect(fitsTimePref(new Date("2036-09-15T09:00:00+03:00"), "any")).toBe(true);
  });
});

describe("adding to the waiting list", () => {
  it("reception adds; adding again for the same service updates the same entry", async () => {
    const a = await withActor(reception, (tx) =>
      addToWaitlist(
        tx,
        reception,
        entry("D-0030", { fromDay: "2036-09-22", toDay: "2036-09-23" }),
        NOW,
      ),
    );
    expect(a).toMatchObject({ status: "waiting", source: "staff", timePref: "any" });
    const b = await withActor(reception, (tx) =>
      addToWaitlist(
        tx,
        reception,
        entry("D-0030", { fromDay: "2036-09-22", toDay: "2036-09-24", timePref: "evening" }),
        NOW,
      ),
    );
    expect(b.id).toBe(a.id);
    expect(b).toMatchObject({ toDay: "2036-09-24", timePref: "evening" });
    const list = await withActor(reception, (tx) => listWaitlist(tx, reception, NOW));
    expect(list.filter((r) => r.patient.id === patient("D-0030"))).toHaveLength(1);
    expect(await withActor(reception, (tx) => waitingCount(tx, NOW))).toBeGreaterThan(0);
  });

  it("refuses dates in the past, backwards, or too far; doctors can't add", async () => {
    for (const bad of [
      { fromDay: "2036-09-10", toDay: "2036-09-20" },
      { fromDay: "2036-09-20", toDay: "2036-09-18" },
      { fromDay: "2036-09-20", toDay: "2037-01-30" },
    ]) {
      await expect(
        withActor(reception, (tx) => addToWaitlist(tx, reception, entry("D-0038", bad), NOW)),
      ).rejects.toThrow(/bad_dates/);
    }
    await expect(
      withActor(drSara, (tx) => addToWaitlist(tx, drSara, entry("D-0038"), NOW)),
    ).rejects.toThrow(PermissionError);
  });
});

describe("leaving the waiting list", () => {
  it("booking that service takes the patient off the list", async () => {
    const e = await withActor(reception, (tx) =>
      addToWaitlist(
        tx,
        reception,
        entry("D-0037", { fromDay: "2036-09-29", toDay: "2036-09-30" }),
        NOW,
      ),
    );
    const appt = await withActor(reception, (tx) =>
      bookAppointment(tx, reception, {
        branchId: RIYADH,
        patientId: patient("D-0037"),
        serviceId: SVC,
        practitionerId: SARA,
        startsAt: riyadhAt("11:00", "2036-10-06"),
      }),
    );
    expect(await statusOf(e.id)).toMatchObject({ status: "booked", appointmentId: appt.id });
  });

  it("reception removes; a passed date range expires", async () => {
    const e = await withActor(reception, (tx) =>
      addToWaitlist(
        tx,
        reception,
        entry("D-0035", { fromDay: "2036-09-29", toDay: "2036-09-30" }),
        NOW,
      ),
    );
    await withActor(reception, (tx) => removeFromWaitlist(tx, reception, e.id));
    expect((await statusOf(e.id)).status).toBe("removed");
    await expect(
      withActor(reception, (tx) => removeFromWaitlist(tx, reception, e.id)),
    ).rejects.toThrow(/not_waiting/);

    const old = await withActor(reception, (tx) =>
      addToWaitlist(
        tx,
        reception,
        entry("D-0035", { fromDay: "2036-09-15", toDay: "2036-09-15" }),
        NOW,
      ),
    );
    await withActor(reception, (tx) => expireOld(tx, new Date("2036-09-17T09:00:00+03:00")));
    expect((await statusOf(old.id)).status).toBe("expired");
  });
});

describe("offers when a matching time is free", () => {
  it("first in line first; at most 3 patients per time; the time of day respected", async () => {
    const files = ["D-0021", "D-0022", "D-0023", "D-0024"];
    const ids: string[] = [];
    for (const f of files) {
      const e = await withActor(reception, (tx) =>
        addToWaitlist(
          tx,
          reception,
          entry(f, { fromDay: "2036-09-15", toDay: "2036-09-16", timePref: "evening" }),
          NOW,
        ),
      );
      ids.push(e.id);
    }
    const offers = (await withActor(reception, (tx) => findOffers(tx, NOW))).filter((o) =>
      ids.includes(o.entryId),
    );
    expect(offers.map((o) => o.entryId)).toEqual(ids);
    const times = offers.map((o) => o.slot.startsAt.toISOString());
    // The first three get the same (earliest) time; the fourth the next one.
    expect(new Set(times.slice(0, 3)).size).toBe(1);
    expect(times[3]).not.toBe(times[0]);
    for (const o of offers) {
      expect(o.slot.practitionerId).toBe(SARA);
      expect(fitsTimePref(o.slot.startsAt, "evening")).toBe(true);
      expect(o.slot.startsAt >= new Date("2036-09-15T00:00:00+03:00")).toBe(true);
      expect(o.slot.startsAt < new Date("2036-09-17T00:00:00+03:00")).toBe(true);
    }
    // The link opens the booking page on that service, doctor and day.
    expect(offerLink("https://derma.example", offers[0]!)).toBe(
      `https://derma.example/book?service=${SVC}&doctor=${SARA}&day=${riyadhDay(offers[0]!.slot.startsAt)}`,
    );
  });
});
