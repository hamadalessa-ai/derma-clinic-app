/**
 * Faster set-up: services ticked from the standard list (with their department and consent form)
 * and the whole team added at once (each with an invitation; problems named by row, all or nothing).
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { closeDb } from "@/db/client";
import {
  branches,
  consentTemplates,
  departments,
  services,
  staffSchedules,
  tenantMembers,
} from "@/db/schema";
import { withActor, type Actor } from "@/lib/auth/db";
import { createClinic } from "@/lib/platform/clinics";
import { addStandardServices, standardCatalog } from "@/lib/setup/catalog";
import { addMembers } from "@/lib/team/bulk";

afterAll(closeDb);

const stamp = Date.now().toString(36);
let boss: Actor;
let branchId: string;

beforeAll(async () => {
  const c = await createClinic(
    { userId: "usr_platform-owner", roles: ["platform_owner"] },
    {
      slug: `bulk-${stamp}`,
      nameAr: "عيادة الإضافة",
      nameEn: "Bulk Clinic",
      brandColor: "#0B5D4C",
      isDemo: false,
      branch: { nameAr: "الفرع", nameEn: "Main", cityAr: "الخبر", cityEn: "Khobar" },
      specialty: "blank",
      department: { nameAr: "العامة", nameEn: "General" },
      admin: { nameAr: "مدير", email: `bulk-${stamp}@t.demo` },
    },
  );
  const temp: Actor = {
    tenantId: c.tenantId,
    userId: c.adminUserId,
    roles: ["clinic_admin"],
    memberId: null,
    restrictedBranchId: null,
  };
  const [m] = await withActor(temp, (tx) =>
    tx.select({ id: tenantMembers.id, branchId: tenantMembers.branchId }).from(tenantMembers),
  );
  boss = { ...temp, memberId: m!.id };
  branchId = (await withActor(boss, (tx) => tx.select({ id: branches.id }).from(branches)))[0]!.id;
});

describe("services from the standard list", () => {
  it("lists dermatology and dental services the clinic doesn't have (no video)", async () => {
    const cat = await withActor(boss, (tx) => standardCatalog(tx));
    const codes = cat.flatMap((d) => d.services.map((s) => s.code));
    expect(codes).toContain("botox");
    expect(codes).toContain("scaling_polishing");
    expect(codes).not.toContain("video_consultation");
  });

  it("adds the ticked ones at the clinic's price, with department and consent form", async () => {
    const r = await withActor(boss, (tx) =>
      addStandardServices(tx, boss, [
        { code: "botox", priceHalalas: 120_000, durationMinutes: 40 },
        { code: "scaling_polishing", priceHalalas: 30_000, durationMinutes: 45 },
      ]),
    );
    expect(r.added).toBe(2);
    const rows = await withActor(boss, (tx) => tx.select().from(services));
    const botox = rows.find((s) => s.code === "botox")!;
    expect(botox).toMatchObject({ priceHalalas: 120_000, durationMinutes: 40, isDemoValue: false });
    const depts = await withActor(boss, (tx) => tx.select().from(departments));
    expect(depts.map((d) => d.code).sort()).toEqual(["dental", "dermatology", "main"]);
    if (botox.consentCode) {
      const forms = await withActor(boss, (tx) =>
        tx.select().from(consentTemplates).where(eq(consentTemplates.code, botox.consentCode!)),
      );
      expect(forms).toHaveLength(1);
    }
    // Ticking again adds nothing twice, and they leave the list.
    const again = await withActor(boss, (tx) =>
      addStandardServices(tx, boss, [{ code: "botox", priceHalalas: 1, durationMinutes: 10 }]),
    );
    expect(again.added).toBe(0);
    const cat = await withActor(boss, (tx) => standardCatalog(tx));
    expect(cat.flatMap((d) => d.services.map((s) => s.code))).not.toContain("botox");
  });

  it("refuses an unknown or video service", async () => {
    await expect(
      withActor(boss, (tx) =>
        addStandardServices(tx, boss, [
          { code: "video_consultation", priceHalalas: 1, durationMinutes: 20 },
        ]),
      ),
    ).rejects.toThrow(/bad_service/);
  });
});

describe("add several team members", () => {
  it("adds everyone with an invitation; doctors get the usual weekly hours", async () => {
    const r = await withActor(boss, (tx) =>
      addMembers(tx, boss, [
        {
          nameAr: "د. منى",
          email: `mona-${stamp}@t.demo`,
          roles: ["practitioner"],
          branchId,
        },
        {
          nameAr: "سارة الاستقبال",
          email: `sara-${stamp}@t.demo`,
          roles: ["receptionist"],
          branchId,
        },
      ]),
    );
    expect(r.status).toBe("added");
    if (r.status !== "added") return;
    expect(r.added.map((a) => a.needsPassword)).toEqual([true, true]);
    const hours = await withActor(boss, (tx) => tx.select().from(staffSchedules));
    expect(hours.length).toBe(5); // the doctor's Sun–Thu
  });

  it("names problem rows and adds nobody", async () => {
    const before = (await withActor(boss, (tx) => tx.select().from(tenantMembers))).length;
    const r = await withActor(boss, (tx) =>
      addMembers(tx, boss, [
        { nameAr: "جديد", email: `new-${stamp}@t.demo`, roles: ["receptionist"], branchId: null },
        { nameAr: "مكرر", email: `NEW-${stamp}@t.demo`, roles: ["receptionist"], branchId: null },
        { nameAr: "د. منى", email: `mona-${stamp}@t.demo`, roles: ["practitioner"], branchId },
      ]),
    );
    expect(r).toEqual({
      status: "problems",
      problems: [
        { row: 2, problem: "duplicate_email" },
        { row: 3, problem: "already_member" },
      ],
    });
    expect((await withActor(boss, (tx) => tx.select().from(tenantMembers))).length).toBe(before);
  });
});
