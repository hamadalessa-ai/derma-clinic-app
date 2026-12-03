import "server-only";
/**
 * Reports → daily file for the clinic's invoicing / accounting system (one CSV per day):
 * - visit: each invoice code of a completed visit (from the visit screen), or its service when it
 *   has none — at the price of that day (0 when a package session paid for it)
 * - package_sale: each package sold that day, at its price
 * - visit_payment: reception's checkout of each of those visits — what was paid and how
 * - package_payment: each package payment recorded that day (cash / card / transfer)
 * - membership_discount: the member's discount taken off a visit at checkout (negative amount)
 * - discount: reception's own discount at checkout, with its reason (negative amount)
 * - vat: VAT added on top at checkout; vat_included: the VAT part of prices that include it
 *   (information only — already inside the visit lines, don't add it again)
 * - membership_sale / membership_payment: memberships sold or renewed that day, and their payments
 * clinic_invoice_no: the invoice number reception typed at checkout (from the clinic's own system),
 * on the visit's lines and its payment line, so the two can be matched.
 * The clinic's invoicing system issues the official (ZATCA) invoice; this file only feeds it.
 * No clinical information: services and prices only.
 */
import { and, asc, eq, gte, inArray, lt } from "drizzle-orm";
import {
  appointments,
  branches,
  membershipPayments,
  patientMemberships,
  packagePayments,
  packageSessionEvents,
  patientPackages,
  patients,
  services,
  tenantMembers,
  users,
  visitCharges,
  visitCheckouts,
} from "@/db/schema";
import type { TenantTx } from "@/db/tenant";
import type { Actor } from "@/lib/auth/db";
import { assertCan } from "@/lib/auth/permissions";
import { dayRange, riyadhDay, riyadhTime } from "@/lib/booking/time";
import { toCsv } from "@/lib/export/clinic-export";

export const DAILY_COLUMNS = [
  "type",
  "date",
  "time",
  "reference",
  "branch",
  "file_number",
  "patient_ar",
  "patient_en",
  "phone",
  "id_number",
  "item_code",
  "item_ar",
  "item_en",
  "quantity",
  "doctor",
  "list_price_sar",
  "amount_sar",
  "paid_by",
  "clinic_invoice_no",
];

const sar = (h: number) => (h / 100).toFixed(2);

export async function dailyInvoicingCsv(
  tx: TenantTx,
  actor: Actor,
  day: string,
  branchId: string | null,
) {
  assertCan(actor.roles, "invoicing:export");
  const [from, to] = dayRange(day);

  const visits = await tx
    .select({
      id: appointments.id,
      startsAt: appointments.startsAt,
      branch: branches.nameEn,
      fileNumber: patients.fileNumber,
      patientAr: patients.fullNameAr,
      patientEn: patients.fullNameEn,
      phone: patients.phone,
      idNumber: patients.idNumber,
      code: services.code,
      serviceAr: services.nameAr,
      serviceEn: services.nameEn,
      price: services.priceHalalas,
      doctor: users.name,
    })
    .from(appointments)
    .innerJoin(patients, eq(patients.id, appointments.patientId))
    .innerJoin(services, eq(services.id, appointments.serviceId))
    .innerJoin(branches, eq(branches.id, appointments.branchId))
    .leftJoin(tenantMembers, eq(tenantMembers.id, appointments.practitionerId))
    .leftJoin(users, eq(users.id, tenantMembers.userId))
    .where(
      and(
        eq(appointments.status, "completed"),
        gte(appointments.startsAt, from),
        lt(appointments.startsAt, to),
        branchId ? eq(appointments.branchId, branchId) : undefined,
      ),
    )
    .orderBy(asc(appointments.startsAt));
  const covered = new Map<string, string>();
  if (visits.length) {
    const ev = await tx
      .select({ appointmentId: packageSessionEvents.appointmentId, pkg: patientPackages.nameEn })
      .from(packageSessionEvents)
      .innerJoin(patientPackages, eq(patientPackages.id, packageSessionEvents.patientPackageId))
      .where(
        and(
          eq(packageSessionEvents.kind, "deduction"),
          inArray(
            packageSessionEvents.appointmentId,
            visits.map((v) => v.id),
          ),
        ),
      );
    for (const e of ev) if (e.appointmentId) covered.set(e.appointmentId, e.pkg);
  }

  // The visit's invoice codes (posted on the visit screen); a visit without any → its service.
  const lines = new Map<string, (typeof visitCharges.$inferSelect)[]>();
  if (visits.length) {
    const all = await tx
      .select()
      .from(visitCharges)
      .where(
        inArray(
          visitCharges.appointmentId,
          visits.map((v) => v.id),
        ),
      )
      .orderBy(asc(visitCharges.createdAt), asc(visitCharges.id));
    for (const c of all) lines.set(c.appointmentId, [...(lines.get(c.appointmentId) ?? []), c]);
  }

  // Reception's checkouts of these visits (payment + the clinic system's invoice number).
  const checkouts = new Map<string, typeof visitCheckouts.$inferSelect>();
  if (visits.length) {
    const all = await tx
      .select()
      .from(visitCheckouts)
      .where(
        inArray(
          visitCheckouts.appointmentId,
          visits.map((v) => v.id),
        ),
      );
    for (const c of all) checkouts.set(c.appointmentId, c);
  }

  const rows: (string | number | null)[][] = visits.flatMap((v) => {
    const pkg = covered.get(v.id);
    const co = checkouts.get(v.id);
    const invoice = co?.invoiceNumber ?? null;
    // The payment line: what reception recorded at checkout (amount 0 = nothing to pay).
    const discount =
      co && co.discountHalalas > 0
        ? [
            [
              "membership_discount",
              day,
              riyadhTime(co.createdAt),
              v.id.slice(0, 8),
              v.branch,
              v.fileNumber,
              v.patientAr,
              v.patientEn,
              v.phone,
              v.idNumber,
              "membership_discount",
              "خصم العضوية",
              "Membership discount",
              1,
              v.doctor,
              sar(-co.discountHalalas),
              sar(-co.discountHalalas),
              "membership",
              invoice,
            ],
          ]
        : [];
    const extra = (type: string, code: string, ar: string, en: string, halalas: number) => [
      type,
      day,
      riyadhTime(co!.createdAt),
      v.id.slice(0, 8),
      v.branch,
      v.fileNumber,
      v.patientAr,
      v.patientEn,
      v.phone,
      v.idNumber,
      code,
      ar,
      en,
      1,
      v.doctor,
      sar(halalas),
      sar(halalas),
      type,
      invoice,
    ];
    const reason = co?.discountReason ? ` — ${co.discountReason}` : "";
    const manual =
      co && co.manualDiscountHalalas > 0
        ? [
            extra(
              "discount",
              "discount",
              `خصم${reason}`,
              `Discount${reason}`,
              -co.manualDiscountHalalas,
            ),
          ]
        : [];
    const vat =
      co && co.vatHalalas > 0
        ? co.vatMode === "added"
          ? [extra("vat", "vat", "ضريبة القيمة المضافة", "VAT", co.vatHalalas)]
          : co.vatMode === "included"
            ? [
                extra(
                  "vat_included",
                  "vat_included",
                  "منها ضريبة القيمة المضافة",
                  "Of which VAT",
                  co.vatHalalas,
                ),
              ]
            : []
        : [];
    const payment = co
      ? [
          ...discount,
          ...manual,
          ...vat,
          [
            "visit_payment",
            day,
            riyadhTime(co.createdAt),
            v.id.slice(0, 8),
            v.branch,
            v.fileNumber,
            v.patientAr,
            v.patientEn,
            v.phone,
            v.idNumber,
            null,
            null,
            null,
            null,
            v.doctor,
            sar(co.dueHalalas),
            sar(co.paidHalalas),
            co.method ?? "none",
            invoice,
          ],
        ]
      : [];
    const who = [
      day,
      riyadhTime(v.startsAt),
      v.id.slice(0, 8),
      v.branch,
      v.fileNumber,
      v.patientAr,
      v.patientEn,
      v.phone,
      v.idNumber,
    ];
    const charged = lines.get(v.id);
    if (charged?.length) {
      return charged
        .map((c) => [
          "visit",
          ...who,
          c.code,
          c.nameAr,
          c.nameEn,
          c.quantity,
          v.doctor,
          sar(c.unitPriceHalalas),
          c.coveredByPackage ? "0.00" : sar(c.quantity * c.unitPriceHalalas),
          c.coveredByMembership
            ? "membership"
            : c.coveredByPackage
              ? `package: ${pkg ?? ""}`.trim()
              : "at_clinic",
          invoice,
        ])
        .concat(payment);
    }
    return [
      [
        "visit",
        ...who,
        v.code,
        v.serviceAr,
        v.serviceEn,
        1,
        v.doctor,
        sar(v.price),
        pkg ? "0.00" : sar(v.price),
        pkg ? `package: ${pkg}` : "at_clinic",
        invoice,
      ],
      ...payment,
    ];
  });

  // Packages are sold to the clinic's patient, not at a branch: in the "all branches" file only.
  if (!branchId) {
    const sold = await tx
      .select({
        id: patientPackages.id,
        at: patientPackages.purchasedAt,
        fileNumber: patients.fileNumber,
        patientAr: patients.fullNameAr,
        patientEn: patients.fullNameEn,
        phone: patients.phone,
        idNumber: patients.idNumber,
        nameAr: patientPackages.nameAr,
        nameEn: patientPackages.nameEn,
        price: patientPackages.priceHalalas,
      })
      .from(patientPackages)
      .innerJoin(patients, eq(patients.id, patientPackages.patientId))
      .where(and(gte(patientPackages.purchasedAt, from), lt(patientPackages.purchasedAt, to)))
      .orderBy(asc(patientPackages.purchasedAt));
    for (const p of sold)
      rows.push([
        "package_sale",
        day,
        riyadhTime(p.at),
        p.id.slice(0, 8),
        null,
        p.fileNumber,
        p.patientAr,
        p.patientEn,
        p.phone,
        p.idNumber,
        "package",
        p.nameAr,
        p.nameEn,
        1,
        null,
        sar(p.price),
        sar(p.price),
        null,
        null,
      ]);

    const paid = await tx
      .select({
        id: packagePayments.id,
        packageId: patientPackages.id,
        at: packagePayments.paidAt,
        amount: packagePayments.amountHalalas,
        method: packagePayments.method,
        fileNumber: patients.fileNumber,
        patientAr: patients.fullNameAr,
        patientEn: patients.fullNameEn,
        phone: patients.phone,
        idNumber: patients.idNumber,
        nameAr: patientPackages.nameAr,
        nameEn: patientPackages.nameEn,
      })
      .from(packagePayments)
      .innerJoin(patientPackages, eq(patientPackages.id, packagePayments.patientPackageId))
      .innerJoin(patients, eq(patients.id, patientPackages.patientId))
      .where(and(gte(packagePayments.paidAt, from), lt(packagePayments.paidAt, to)))
      .orderBy(asc(packagePayments.paidAt));
    for (const p of paid)
      rows.push([
        "package_payment",
        day,
        riyadhTime(p.at),
        p.packageId.slice(0, 8),
        null,
        p.fileNumber,
        p.patientAr,
        p.patientEn,
        p.phone,
        p.idNumber,
        "package",
        p.nameAr,
        p.nameEn,
        1,
        null,
        null,
        sar(p.amount),
        p.method,
        null,
      ]);

    const members = await tx
      .select({
        id: patientMemberships.id,
        at: patientMemberships.createdAt,
        fileNumber: patients.fileNumber,
        patientAr: patients.fullNameAr,
        patientEn: patients.fullNameEn,
        phone: patients.phone,
        idNumber: patients.idNumber,
        nameAr: patientMemberships.nameAr,
        nameEn: patientMemberships.nameEn,
        price: patientMemberships.priceHalalas,
      })
      .from(patientMemberships)
      .innerJoin(patients, eq(patients.id, patientMemberships.patientId))
      .where(and(gte(patientMemberships.createdAt, from), lt(patientMemberships.createdAt, to)))
      .orderBy(asc(patientMemberships.createdAt));
    for (const m of members)
      rows.push([
        "membership_sale",
        day,
        riyadhTime(m.at),
        m.id.slice(0, 8),
        null,
        m.fileNumber,
        m.patientAr,
        m.patientEn,
        m.phone,
        m.idNumber,
        "membership",
        m.nameAr,
        m.nameEn,
        1,
        null,
        sar(m.price),
        sar(m.price),
        null,
        null,
      ]);

    const memberPaid = await tx
      .select({
        membershipId: patientMemberships.id,
        at: membershipPayments.createdAt,
        amount: membershipPayments.amountHalalas,
        method: membershipPayments.method,
        invoice: membershipPayments.invoiceNumber,
        fileNumber: patients.fileNumber,
        patientAr: patients.fullNameAr,
        patientEn: patients.fullNameEn,
        phone: patients.phone,
        idNumber: patients.idNumber,
        nameAr: patientMemberships.nameAr,
        nameEn: patientMemberships.nameEn,
      })
      .from(membershipPayments)
      .innerJoin(
        patientMemberships,
        eq(patientMemberships.id, membershipPayments.patientMembershipId),
      )
      .innerJoin(patients, eq(patients.id, patientMemberships.patientId))
      .where(and(gte(membershipPayments.createdAt, from), lt(membershipPayments.createdAt, to)))
      .orderBy(asc(membershipPayments.createdAt));
    for (const p of memberPaid)
      rows.push([
        "membership_payment",
        day,
        riyadhTime(p.at),
        p.membershipId.slice(0, 8),
        null,
        p.fileNumber,
        p.patientAr,
        p.patientEn,
        p.phone,
        p.idNumber,
        "membership",
        p.nameAr,
        p.nameEn,
        1,
        null,
        null,
        sar(p.amount),
        p.method,
        p.invoice,
      ]);
  }
  return { csv: toCsv(DAILY_COLUMNS, rows), rows: rows.length, day: riyadhDay(from) };
}
