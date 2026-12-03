/**
 * Money at checkout: reception's own discount (amount or %, with a reason, never more than what
 * is left) and VAT (none / included in prices / added on top), worked out on the server and
 * shown in the daily invoicing file.
 */
import { afterAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { closeDb } from "@/db/client";
import { services, tenantSettings } from "@/db/schema";
import { withActor } from "@/lib/auth/db";
import { bookAppointment } from "@/lib/booking/engine";
import { dailyInvoicingCsv } from "@/lib/reports/daily-export";
import { updateSettings } from "@/lib/settings";
import { checkIn } from "@/lib/visits/check-in";
import { checkoutData, checkOut } from "@/lib/visits/checkout";
import { totals } from "@/lib/visits/money";
import { postVisit, startVisit, VisitError } from "@/lib/visits/visit";
import { admin, drSara, member, patient, reception, RIYADH, riyadhAt, service } from "./fixtures";

afterAll(closeDb);

const DAY = "2036-08-10"; // a Sunday no other test uses

async function postedVisit(file: string, time: string) {
  const a = await withActor(reception, (tx) =>
    bookAppointment(tx, reception, {
      branchId: RIYADH,
      patientId: patient(file),
      serviceId: service("consultation"),
      practitionerId: member("derma-dr-sara"),
      startsAt: riyadhAt(time, DAY),
    }),
  );
  await withActor(reception, (tx) => checkIn(tx, reception, a.id));
  const { noteId } = await withActor(drSara, (tx) => startVisit(tx, drSara, a.id));
  await withActor(drSara, (tx) =>
    postVisit(tx, drSara, { appointmentId: a.id, noteId, body: "Seen. Plan discussed." }),
  );
  return a;
}
const price = async () =>
  (
    await withActor(reception, (tx) =>
      tx
        .select()
        .from(services)
        .where(eq(services.id, service("consultation"))),
    )
  )[0]!.priceHalalas;
async function code(p: Promise<unknown>) {
  try {
    await p;
  } catch (e) {
    if (e instanceof VisitError) return e.code;
    throw e;
  }
  return "ok";
}

describe("the checkout sum", () => {
  const base = { gross: 100_00, membershipDiscount: 10_00 };
  it("discount after the membership discount, VAT last", () => {
    expect(totals({ ...base, vatMode: "none", vatPercent: 15 }).due).toBe(90_00);
    expect(
      totals({
        ...base,
        manual: { kind: "percent", percent: 10 },
        vatMode: "none",
        vatPercent: 15,
      }),
    ).toMatchObject({ manualDiscount: 9_00, subtotal: 81_00, vat: 0, due: 81_00 });
    expect(
      totals({
        ...base,
        manual: { kind: "amount", halalas: 20_00 },
        vatMode: "added",
        vatPercent: 15,
      }),
    ).toMatchObject({ subtotal: 70_00, vat: 10_50, due: 80_50 });
    // Included: the total stays, the VAT part is shown (115 → 15 of it is VAT).
    expect(
      totals({ gross: 115_00, membershipDiscount: 0, vatMode: "included", vatPercent: 15 }),
    ).toMatchObject({ vat: 15_00, due: 115_00 });
  });
});

describe("discount at checkout", () => {
  it("needs a reason, can't exceed what is left, and is kept with the checkout", async () => {
    const a = await postedVisit("D-0004", "10:00");
    const p = await price();
    expect(
      await code(
        withActor(reception, (tx) =>
          checkOut(tx, reception, {
            appointmentId: a.id,
            paidHalalas: 0,
            method: null,
            manualDiscount: { kind: "amount", halalas: 1000 },
          }),
        ),
      ),
    ).toBe("discount_reason_needed");
    expect(
      await code(
        withActor(reception, (tx) =>
          checkOut(tx, reception, {
            appointmentId: a.id,
            paidHalalas: 0,
            method: null,
            manualDiscount: { kind: "amount", halalas: p + 1 },
            discountReason: "too much",
          }),
        ),
      ),
    ).toBe("discount_too_big");

    const row = await withActor(reception, (tx) =>
      checkOut(tx, reception, {
        appointmentId: a.id,
        paidHalalas: p - 5000,
        method: "cash",
        manualDiscount: { kind: "amount", halalas: 5000 },
        discountReason: "Long wait",
      }),
    );
    expect(row).toMatchObject({
      manualDiscountHalalas: 5000,
      discountReason: "Long wait",
      dueHalalas: p - 5000,
      vatHalalas: 0,
      vatMode: "none",
    });

    const { csv } = await withActor(admin, (tx) => dailyInvoicingCsv(tx, admin, DAY, null));
    const line = csv.split("\n").find((l) => l.startsWith("discount,"));
    expect(line).toContain("Long wait");
    expect(line).toContain("-50.00");
  });
});

describe("VAT", () => {
  it("added on top: the server adds it after the discount; included: shown, total unchanged", async () => {
    const p = await price();
    try {
      await withActor(admin, (tx) =>
        updateSettings(tx, admin, { vatMode: "added", vatPercent: 15 }),
      );
      const a = await postedVisit("D-0005", "11:00");
      const d = await withActor(reception, (tx) => checkoutData(tx, reception, a.id));
      expect(d.vatMode).toBe("added");
      expect(d.due).toBe(p + Math.round(p * 0.15));
      const row = await withActor(reception, (tx) =>
        checkOut(tx, reception, {
          appointmentId: a.id,
          paidHalalas: 0,
          method: null,
          manualDiscount: { kind: "percent", percent: 50 },
          discountReason: "Staff family",
        }),
      );
      const half = p - Math.round(p / 2);
      expect(row).toMatchObject({
        vatMode: "added",
        vatHalalas: Math.round(half * 0.15),
        dueHalalas: half + Math.round(half * 0.15),
      });

      await withActor(admin, (tx) => updateSettings(tx, admin, { vatMode: "included" }));
      const b = await postedVisit("D-0006", "12:00");
      const row2 = await withActor(reception, (tx) =>
        checkOut(tx, reception, { appointmentId: b.id, paidHalalas: p, method: "card" }),
      );
      expect(row2).toMatchObject({
        vatMode: "included",
        dueHalalas: p,
        vatHalalas: Math.round((p * 15) / 115),
      });
      const { csv } = await withActor(admin, (tx) => dailyInvoicingCsv(tx, admin, DAY, null));
      expect(csv.split("\n").some((l) => l.startsWith("vat,"))).toBe(true);
      expect(csv.split("\n").some((l) => l.startsWith("vat_included,"))).toBe(true);
    } finally {
      await withActor(admin, (tx) => tx.update(tenantSettings).set({ vatMode: "none" }));
    }
  });
});
