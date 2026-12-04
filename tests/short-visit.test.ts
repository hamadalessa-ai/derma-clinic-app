/**
 * The short visit journey: the doctor presses "Start visit" on a patient booked for today, which
 * checks them in (consent first, if the visit needs one), writes the note, and "Finish visit".
 * Doctors may check in their OWN patients. A clinic can switch reception's payment step off.
 */
import { afterAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { closeDb } from "@/db/client";
import { appointments, tenantSettings, visitCharges } from "@/db/schema";
import { withActor } from "@/lib/auth/db";
import { bookAppointment, BookingError, getSettings } from "@/lib/booking/engine";
import { updateSettings } from "@/lib/settings";
import { flowStage, flowStages } from "@/lib/views/flow";
import { checkIn } from "@/lib/visits/check-in";
import { beginVisit, postVisit, startVisit } from "@/lib/visits/visit";
import {
  admin,
  drFaisal,
  drSara,
  member,
  patient,
  reception,
  RIYADH,
  riyadhAt,
  service,
} from "./fixtures";

afterAll(closeDb);

const DAY = "2036-08-24"; // a Sunday no other test uses
const TODAY = new Date(`${DAY}T09:00:00+03:00`); // "now" for these visits: the same day
const EARLIER = new Date("2036-08-20T09:00:00+03:00"); // a few days before

async function booked(file: string, time: string, code = "consultation") {
  return withActor(reception, (tx) =>
    bookAppointment(tx, reception, {
      branchId: RIYADH,
      patientId: patient(file),
      serviceId: service(code),
      practitionerId: member("derma-dr-sara"),
      startsAt: riyadhAt(time, DAY),
    }),
  );
}
const statusOf = async (id: string) =>
  (
    await withActor(admin, (tx) => tx.select().from(appointments).where(eq(appointments.id, id)))
  )[0]!;

describe("Start visit on a patient booked for today", () => {
  it("checks them in and starts the visit in one tap", async () => {
    const a = await booked("D-0021", "10:00");
    const r = await withActor(drSara, (tx) => beginVisit(tx, drSara, a.id, { now: TODAY }));
    expect(r).toMatchObject({ status: "started", checkedIn: true });
    const row = await statusOf(a.id);
    expect(row.status).toBe("in_session");
    expect(row.arrivedAt).not.toBeNull();
    expect(row.doctorAt).not.toBeNull();
    // Starting again changes nothing (same note).
    const again = await withActor(drSara, (tx) => beginVisit(tx, drSara, a.id, { now: TODAY }));
    expect(again).toMatchObject({ status: "started", checkedIn: false });
    if (r.status === "started" && again.status === "started") expect(again.noteId).toBe(r.noteId);
  });

  it("asks for the consent first and changes nothing until it is signed", async () => {
    const a = await booked("D-0023", "11:00", "botox");
    const r = await withActor(drSara, (tx) => beginVisit(tx, drSara, a.id, { now: TODAY }));
    expect(r.status).toBe("consent_required");
    expect((await statusOf(a.id)).status).toBe("booked");
    // Callers that can't show the signing sheet get an error instead.
    await expect(
      withActor(drSara, (tx) => startVisit(tx, drSara, a.id, { now: TODAY })),
    ).rejects.toThrow(/consent_required/);
  });

  it("on another day only prepares the note (no check-in)", async () => {
    const a = await booked("D-0024", "12:00");
    const r = await withActor(drSara, (tx) => beginVisit(tx, drSara, a.id, { now: EARLIER }));
    expect(r).toMatchObject({ status: "started", checkedIn: false });
    expect((await statusOf(a.id)).status).toBe("booked");
  });
});

describe("Finish visit", () => {
  it("a note prepared earlier: finishing on the day checks in and completes", async () => {
    const a = await booked("D-0025", "15:00");
    const { noteId } = await withActor(drSara, (tx) =>
      startVisit(tx, drSara, a.id, { now: EARLIER }),
    );
    const r = await withActor(drSara, (tx) =>
      postVisit(
        tx,
        drSara,
        { appointmentId: a.id, noteId, body: "Seen. Plan discussed." },
        { now: TODAY },
      ),
    );
    expect(r).toEqual({ completed: true });
    const row = await statusOf(a.id);
    expect(row.status).toBe("completed");
    expect(row.arrivedAt).not.toBeNull();
    const lines = await withActor(admin, (tx) =>
      tx.select().from(visitCharges).where(eq(visitCharges.appointmentId, a.id)),
    );
    expect(lines).toHaveLength(1); // the booked service, once
  });
});

describe("doctors check in their own patients", () => {
  it("own patient yes, another doctor's patient no", async () => {
    const a = await booked("D-0026", "16:00");
    await expect(withActor(drFaisal, (tx) => checkIn(tx, drFaisal, a.id))).rejects.toThrow(
      BookingError,
    );
    const r = await withActor(drSara, (tx) => checkIn(tx, drSara, a.id));
    expect(r.status).toBe("checked_in");
    expect((await statusOf(a.id)).status).toBe("arrived");
  });
});

describe("the payment step is a clinic setting", () => {
  const done = {
    status: "completed" as const,
    startsAt: `${DAY}T07:00:00Z`,
    flow: {
      arrivedAt: null,
      inRoomAt: null,
      doctorAt: null,
      completedAt: `${DAY}T07:30:00Z`,
      checkedOutAt: null,
    },
  };

  it("on by default: finished visits wait for checkout; off: straight to Done", async () => {
    expect((await withActor(admin, (tx) => getSettings(tx))).checkoutEnabled).toBe(true);
    expect(flowStage(done)).toBe("checkout");
    expect(flowStage(done, false)).toBe("done");
    expect(flowStages(false)).not.toContain("checkout");
    try {
      await withActor(admin, (tx) => updateSettings(tx, admin, { checkoutEnabled: false }));
      expect((await withActor(admin, (tx) => getSettings(tx))).checkoutEnabled).toBe(false);
      // Only the clinic admin changes it.
      await expect(
        withActor(reception, (tx) => updateSettings(tx, reception, { checkoutEnabled: true })),
      ).rejects.toThrow();
    } finally {
      await withActor(admin, (tx) => tx.update(tenantSettings).set({ checkoutEnabled: true }));
    }
  });
});
