/**
 * "From the standard list" (Clinic settings → Services): the platform's usual dermatology and
 * dental services (src/lib/platform/templates.ts). The admin ticks what the clinic offers, sets
 * its own price and duration, and they are added in one go — with their department and consent
 * form when the clinic doesn't have them yet. Services the clinic already has are left out.
 */
import { eq, max } from "drizzle-orm";
import { consentRules, consentTemplates, departments, services } from "@/db/schema";
import type { TenantTx } from "@/db/tenant";
import { audit } from "@/lib/audit";
import type { Actor } from "@/lib/auth/db";
import { assertCan } from "@/lib/auth/permissions";
import { clinicTemplate } from "@/lib/platform/templates";
import { codeFrom, SetupError } from "./admin";

export interface CatalogService {
  code: string;
  nameAr: string;
  nameEn: string;
  minutes: number;
  priceSar: number;
  online: boolean;
}
export interface CatalogDepartment {
  code: string;
  nameAr: string;
  nameEn: string;
  services: CatalogService[];
}

const TEMPLATE = () => clinicTemplate("both");

/** The standard services this clinic doesn't have yet, by department. */
export async function standardCatalog(tx: TenantTx): Promise<CatalogDepartment[]> {
  const have = new Set(
    (await tx.select({ code: services.code }).from(services)).map((r) => r.code),
  );
  return TEMPLATE()
    .departments.map((d) => ({
      code: d.code,
      nameAr: d.nameAr,
      nameEn: d.nameEn,
      services: d.services
        // Video consultations need a video room: added from Clinic set-up instead.
        .filter((s) => !have.has(s.code) && !s.virtual)
        .map((s) => ({
          code: s.code,
          nameAr: s.nameAr,
          nameEn: s.nameEn,
          minutes: s.minutes,
          priceSar: s.priceSar,
          online: s.online ?? false,
        })),
    }))
    .filter((d) => d.services.length > 0);
}

export interface CatalogPick {
  code: string;
  priceHalalas: number;
  durationMinutes: number;
}

export async function addStandardServices(tx: TenantTx, actor: Actor, picks: CatalogPick[]) {
  assertCan(actor.roles, "setup:manage");
  const t = TEMPLATE();
  const existing = await tx.select({ code: services.code }).from(services);
  const taken = new Set(existing.map((r) => r.code));
  const added: string[] = [];
  for (const pick of picks) {
    const dept = t.departments.find((d) => d.services.some((s) => s.code === pick.code));
    const s = dept?.services.find((x) => x.code === pick.code);
    if (!dept || !s || s.virtual) throw new SetupError("bad_service");
    if (taken.has(s.code)) continue; // already there (double tap)

    // The department: the clinic's own with the same code, else created from the standard list.
    let [d] = await tx
      .select({ id: departments.id })
      .from(departments)
      .where(eq(departments.code, dept.code))
      .limit(1);
    if (!d) {
      const [{ top }] = await tx.select({ top: max(departments.sortOrder) }).from(departments);
      [d] = await tx
        .insert(departments)
        .values({
          tenantId: actor.tenantId,
          code: dept.code,
          nameAr: dept.nameAr,
          nameEn: dept.nameEn,
          isActive: true,
          sortOrder: (top ?? 0) + 1,
        })
        .returning({ id: departments.id });
    }

    // Its consent form, when the clinic has none with that code yet (sample wording).
    if (s.consent) {
      const [c] = await tx
        .select({ id: consentTemplates.id })
        .from(consentTemplates)
        .where(eq(consentTemplates.code, s.consent))
        .limit(1);
      const form = t.consents.find((x) => x.code === s.consent);
      if (!c && form) {
        await tx.insert(consentTemplates).values({
          tenantId: actor.tenantId,
          code: form.code,
          version: 1,
          isCurrent: true,
          titleAr: form.titleAr,
          titleEn: form.titleEn,
          bodyAr: form.bodyAr,
          bodyEn: form.bodyEn,
          createdBy: actor.userId,
        });
        await tx.insert(consentRules).values({
          tenantId: actor.tenantId,
          code: form.code,
          rule: form.rule,
          months: form.months ?? null,
          updatedBy: actor.userId,
        });
      }
    }

    const [{ top: order }] = await tx.select({ top: max(services.sortOrder) }).from(services);
    const code = taken.has(s.code) ? codeFrom(s.nameEn, taken) : s.code;
    const [row] = await tx
      .insert(services)
      .values({
        tenantId: actor.tenantId,
        departmentId: d.id,
        code,
        nameAr: s.nameAr,
        nameEn: s.nameEn,
        durationMinutes: pick.durationMinutes,
        bufferMinutes: s.buffer,
        priceHalalas: pick.priceHalalas,
        requiredDeviceType: s.device ?? null,
        consentCode: s.consent ?? null,
        onlineBookable: s.online ?? false,
        isVirtual: s.virtual ?? false,
        preVisitAr: s.preVisitAr ?? null,
        preVisitEn: s.preVisitEn ?? null,
        postCareAr: s.postCareAr ?? null,
        postCareEn: s.postCareEn ?? null,
        recallAfterDays: s.recallDays ?? null,
        // The clinic chose this price.
        isDemoValue: false,
        sortOrder: (order ?? 0) + 1,
      })
      .returning({ id: services.id });
    taken.add(code);
    added.push(row.id);
    await audit(tx, {
      actorUserId: actor.userId,
      action: "setup.service.create",
      entityType: "service",
      entityId: row.id,
      metadata: {
        from: "standard_list",
        code,
        priceHalalas: pick.priceHalalas,
        durationMinutes: pick.durationMinutes,
      },
    });
  }
  return { added: added.length };
}
