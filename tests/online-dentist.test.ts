/**
 * Booking the dentist online: his dental services are offered online, the booking page knows
 * which doctors do each service (so a doctor is never offered for a service he doesn't do),
 * and he has free times on a working day.
 */
import { afterAll, describe, expect, it } from "vitest";
import { closeDb } from "@/db/client";
import { withTenant } from "@/db/tenant";
import { findOnlineSlots } from "@/lib/booking/engine";
import { loadBookingCatalog } from "@/lib/online/catalog";
import { DERMA, member, RIYADH, service } from "./fixtures";

afterAll(closeDb);

describe("booking the dentist online", () => {
  it("offers his dental services, only with doctors who do them", async () => {
    const cat = await withTenant(DERMA, (tx) => loadBookingCatalog(tx));
    const all = cat.departments.flatMap((d) => d.services);
    const dental = all.find((s) => s.id === service("dental_consultation"));
    expect(dental?.doctorIds).toEqual([member("derma-dr-nawaf")]);
    // A dermatology service with its own doctors never lists the dentist.
    const withList = all.filter(
      (s) => s.doctorIds && !s.id.startsWith(service("dental_consultation")),
    );
    for (const s of withList) {
      if (s.id === service("dental_scaling") || s.id === service("dental_filling")) continue;
      expect(s.doctorIds).not.toContain(member("derma-dr-nawaf"));
    }
  });

  it("has free times on a working day", async () => {
    const slots = await withTenant(DERMA, (tx) =>
      findOnlineSlots(tx, {
        branchId: RIYADH,
        serviceId: service("dental_consultation"),
        practitionerId: member("derma-dr-nawaf"),
        day: "2036-09-07", // a Sunday no other test uses
        now: new Date("2036-09-01T08:00:00Z"),
      }),
    );
    expect(slots.length).toBeGreaterThan(5);
  });
});
