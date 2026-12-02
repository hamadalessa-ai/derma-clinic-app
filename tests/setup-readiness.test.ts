/**
 * Getting started / "Before you open": the set-up steps of a clinic and the problems that would
 * stop a booking, named (a doctor without hours, a service without a doctor or device, a branch
 * without a room, a price of 0).
 */
import { afterAll, describe, expect, it } from "vitest";
import { and, eq, sql } from "drizzle-orm";
import { closeDb } from "@/db/client";
import { rooms, services, staffSchedules, tenantMembers } from "@/db/schema";
import type { TenantTx } from "@/db/tenant";
import { withActor, type Actor } from "@/lib/auth/db";
import { createClinic } from "@/lib/platform/clinics";
import { readiness, type Readiness } from "@/lib/setup/readiness";
import { admin, JEDDAH, member, service } from "./fixtures";

afterAll(closeDb);

const ROLLBACK = new Error("rollback");
/** Runs fn as the Derma admin and undoes every change afterwards. */
async function tryOut(fn: (tx: TenantTx) => Promise<Readiness>): Promise<Readiness> {
  let out: Readiness | undefined;
  await withActor(admin, async (tx) => {
    out = await fn(tx);
    throw ROLLBACK;
  }).catch((e) => {
    if (e !== ROLLBACK) throw e;
  });
  return out!;
}
const check = (tx: TenantTx) => readiness(tx, { whatsappConfigured: true });
const problem = (r: Readiness, kind: string) => r.problems.find((p) => p.kind === kind);
const en = (r: Readiness, kind: string) => problem(r, kind)?.items.map((i) => i.en) ?? [];

describe("a fully set-up clinic (Derma)", () => {
  it("has every set-up step done and nothing blocking", async () => {
    const r = await withActor(admin, check);
    expect(r.steps).toHaveLength(10);
    expect(r.steps.filter((s) => !s.done).map((s) => s.key)).toEqual([]);
    expect(r.problems.filter((p) => p.kind !== "notJoined" && p.kind !== "serviceNoPrice")).toEqual(
      [],
    );
  });
});

describe("Before you open", () => {
  it("names a doctor without hours and a service nobody can then do", async () => {
    const r = await tryOut(async (tx) => {
      await tx.delete(staffSchedules).where(eq(staffSchedules.memberId, member("derma-dr-nawaf")));
      return check(tx);
    });
    expect(en(r, "doctorNoHours")).toEqual(["Dr. Nawaf Al-Harbi"]);
    expect(r.steps.find((s) => s.key === "hours")?.done).toBe(false);
    expect(r.ready).toBe(false);
  });

  it("names a service with a missing device, a price of 0 and a branch with no room", async () => {
    const r = await tryOut(async (tx) => {
      await tx
        .update(services)
        .set({ requiredDeviceType: "no_such_device", priceHalalas: 0 })
        .where(eq(services.id, service("consultation")));
      await tx
        .update(rooms)
        .set({ isActive: false })
        .where(and(eq(rooms.branchId, JEDDAH), eq(rooms.isVirtual, false)));
      return check(tx);
    });
    const name = (
      await withActor(admin, (tx) =>
        tx
          .select({ en: services.nameEn })
          .from(services)
          .where(eq(services.id, service("consultation"))),
      )
    )[0]!.en;
    expect(en(r, "serviceNoDevice")).toContain(name);
    expect(en(r, "serviceNoPrice")).toContain(name);
    expect(en(r, "branchNoRoom")).toEqual(["Jeddah Branch"]);
    expect(r.ready).toBe(false);
  });

  it("no doctors left: the team step is open again", async () => {
    const r = await tryOut(async (tx) => {
      await tx
        .update(tenantMembers)
        .set({ deactivatedAt: new Date() })
        .where(sql`'practitioner' = any(${tenantMembers.roles})`);
      return check(tx);
    });
    expect(problem(r, "noDoctors")).toBeTruthy();
    expect(r.steps.find((s) => s.key === "team")?.done).toBe(false);
  });
});

describe("a brand-new clinic", () => {
  it("starts with the first steps done and the rest to do", async () => {
    const stamp = Date.now().toString(36);
    const c = await createClinic(
      { userId: "usr_platform-owner", roles: ["platform_owner"] },
      {
        slug: `ready-${stamp}`,
        nameAr: "عيادة جديدة",
        nameEn: "New Clinic",
        brandColor: "#0B5D4C",
        isDemo: false,
        branch: { nameAr: "الفرع", nameEn: "Main", cityAr: "الخبر", cityEn: "Khobar" },
        specialty: "blank",
        department: { nameAr: "الجلدية والأسنان", nameEn: "Derma & Dental" },
        admin: { nameAr: "مدير", email: `ready-${stamp}@t.demo` },
      },
    );
    const [m] = await withActor(
      {
        tenantId: c.tenantId,
        userId: c.adminUserId,
        roles: ["clinic_admin"],
        memberId: null,
        restrictedBranchId: null,
      },
      (tx) => tx.select({ id: tenantMembers.id }).from(tenantMembers),
    );
    const newAdmin: Actor = {
      tenantId: c.tenantId,
      userId: c.adminUserId,
      roles: ["clinic_admin"],
      memberId: m!.id,
      restrictedBranchId: null,
    };
    const r = await withActor(newAdmin, (tx) => readiness(tx, { whatsappConfigured: false }));
    const done = r.steps.filter((s) => s.done).map((s) => s.key);
    expect(done).toEqual(["branches", "departments", "rooms"]);
    expect(problem(r, "noDoctors")).toBeTruthy();
    expect(problem(r, "notJoined")?.items).toHaveLength(1); // the admin hasn't set a password yet
    expect(r.ready).toBe(false);
  });
});
