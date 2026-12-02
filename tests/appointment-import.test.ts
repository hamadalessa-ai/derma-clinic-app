/**
 * Upcoming appointments from the previous system: every row goes through the booking engine;
 * "check" does exactly what the import will do and then undoes it; problems are named per row;
 * importing the same file twice never doubles a booking; no confirmation message is sent.
 */
import { afterAll, describe, expect, it } from "vitest";
import { and, eq, gte, inArray, lt } from "drizzle-orm";
import { closeDb } from "@/db/client";
import { appointments, messages, patients } from "@/db/schema";
import { withActor } from "@/lib/auth/db";
import { clockTime, importAppointments, looseName } from "@/lib/booking/import-appointments";
import { admin, patient, reception } from "./fixtures";

afterAll(closeDb);

const DAY = "2036-07-08"; // a Tuesday no other test uses
const NOW = new Date("2036-07-01T08:00:00Z");
const from = new Date(`${DAY}T00:00:00+03:00`);
const to = new Date(`${DAY}T23:59:59+03:00`);

async function phoneOf(file: string) {
  const [p] = await withActor(admin, (tx) =>
    tx
      .select({ phone: patients.phone })
      .from(patients)
      .where(eq(patients.id, patient(file))),
  );
  return p!.phone;
}
const dayBookings = () =>
  withActor(admin, (tx) =>
    tx
      .select()
      .from(appointments)
      .where(and(gte(appointments.startsAt, from), lt(appointments.startsAt, to))),
  );

async function csv() {
  const p33 = await phoneOf("D-0033");
  return [
    "file_number,phone,patient,date,time,doctor,service,branch,note",
    `D-0032,,,${DAY},11:00,Dr. Faisal Al-Dosari,consultation,,moved from old system`,
    `,${p33},,08/07/2036,1:00 pm,د. فيصل الدوسري,استشارة طبية,,`,
    `D-0034,,,${DAY},11:00,Dr. Faisal Al-Dosari,Consultation,,`, // clashes with row 2
    `D-0035,,,2036-06-20,11:00,Dr. Faisal Al-Dosari,Consultation,,`, // past (NOW is 1 July)
    `D-0036,,,${DAY},14:00,Dr. Nobody,Consultation,,`,
    `D-0036,,,${DAY},14:00,Dr. Faisal Al-Dosari,Haircut,,`,
    `X-9999,,,${DAY},15:00,Dr. Faisal Al-Dosari,Consultation,,`,
    `D-0036,,,${DAY},25:00,Dr. Faisal Al-Dosari,Consultation,,`,
  ].join("\n");
}

describe("reading the file", () => {
  it("understands common time and name forms", () => {
    expect(clockTime("16:30")).toBe("16:30");
    expect(clockTime("4:30 pm")).toBe("16:30");
    expect(clockTime("٤:٣٠ م")).toBe("16:30");
    expect(clockTime("12:15 am")).toBe("00:15");
    expect(clockTime("25:00")).toBeNull();
    expect(looseName("د. فيصل الدوسري")).toBe(looseName("فيصل الدوسري"));
    expect(looseName("Dr. Faisal Al-Dosari")).toBe("faisal al dosari");
    expect(looseName("استشارة طبية")).toBe(looseName("إستشاره طبيه"));
  });

  it("asks for the missing columns", async () => {
    const r = await withActor(admin, (tx) =>
      importAppointments(tx, admin, "date,time\n2036-07-08,10:00", {
        dryRun: true,
        now: NOW,
        dateOrder: "dmy",
      }),
    );
    expect(r.missingColumns).toEqual(["doctor", "service", "phone"]);
  });
});

describe("dates that could be read two ways", () => {
  it("asks instead of guessing, and reads month-first when told", async () => {
    const file = await csv();
    const asked = await withActor(admin, (tx) =>
      importAppointments(tx, admin, file, { dryRun: true, now: NOW }),
    );
    expect(asked.dateQuestion).toEqual({ example: "08/07/2036" });
    expect(asked.booked).toBe(0);
    // Read as 7 August instead: that row then books on another day (still 2 bookable rows).
    const us = await withActor(admin, (tx) =>
      importAppointments(tx, admin, file, { dryRun: true, now: NOW, dateOrder: "mdy" }),
    );
    expect(us.dateQuestion).toBeUndefined();
    expect(us.booked).toBe(2);
  });
});

describe("importing upcoming appointments", () => {
  it("check: books what can be booked, names the rest, then undoes everything", async () => {
    const r = await withActor(admin, async (tx) =>
      importAppointments(tx, admin, await csv(), { dryRun: true, now: NOW, dateOrder: "dmy" }),
    );
    expect(r.booked).toBe(2);
    expect(r.problems.map((p) => [p.line, p.problem])).toEqual([
      [4, expect.stringMatching(/slot_taken|doctor_busy/)],
      [5, "past"],
      [6, "unknown_doctor"],
      [7, "unknown_service"],
      [8, "patient_not_found"],
      [9, "bad_time"],
    ]);
    expect(await dayBookings()).toHaveLength(0);
  });

  it("import: the same two bookings, no confirmation sent; a second import doubles nothing", async () => {
    const file = await csv();
    const r = await withActor(admin, (tx) =>
      importAppointments(tx, admin, file, { dryRun: false, now: NOW, dateOrder: "dmy" }),
    );
    expect(r.booked).toBe(2);
    const booked = await dayBookings();
    expect(booked).toHaveLength(2);
    expect(booked.map((b) => b.status)).toEqual(["booked", "booked"]);
    expect(booked.find((b) => b.patientId === patient("D-0032"))?.receptionNote).toBe(
      "moved from old system",
    );
    const sent = await withActor(admin, (tx) =>
      tx
        .select()
        .from(messages)
        .where(
          inArray(
            messages.appointmentId,
            booked.map((b) => b.id),
          ),
        ),
    );
    expect(sent).toHaveLength(0);

    const again = await withActor(admin, (tx) =>
      importAppointments(tx, admin, file, { dryRun: false, now: NOW, dateOrder: "dmy" }),
    );
    expect(again.booked).toBe(0);
    expect(await dayBookings()).toHaveLength(2);
  });

  it("is for the clinic admin only", async () => {
    await expect(
      withActor(reception, async (tx) =>
        importAppointments(tx, reception, await csv(), {
          dryRun: true,
          now: NOW,
          dateOrder: "dmy",
        }),
      ),
    ).rejects.toThrow();
  });
});
