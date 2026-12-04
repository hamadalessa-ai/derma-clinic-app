/**
 * The waiting list: patients who want a time that isn't free. Reception adds them (or the patient
 * joins online with a verified mobile) with a service, a doctor (or any), a date range and a time
 * of day. When a matching time frees up (a cancellation, a moved booking, new hours), the first
 * few waiting patients get a WhatsApp offer with a booking link (offers.ts); whoever books first
 * gets it — the normal booking rules make double-booking impossible. Booking that service closes
 * the entry automatically (`closeOnBooking`, called by the booking engine); entries whose date
 * range has passed expire.
 */
import { and, asc, eq, lt, sql } from "drizzle-orm";
import {
  branches,
  patients,
  services,
  tenantMembers,
  users,
  waitlistEntries,
  type WaitlistEntry,
} from "@/db/schema";
import type { TenantTx } from "@/db/tenant";
import { audit } from "@/lib/audit";
import type { Actor } from "@/lib/auth/db";
import { assertCan } from "@/lib/auth/permissions";
import { addDays, riyadhDay, riyadhTime } from "@/lib/booking/time";

export const TIME_PREFS = ["any", "morning", "evening"] as const;
export type TimePref = (typeof TIME_PREFS)[number];
/** "Morning" = times before 13:00 (Riyadh); "evening" = from 13:00. */
export const EVENING_FROM = "13:00";
/** How far ahead a patient may wait (days). */
export const MAX_WAIT_DAYS = 60;

export class WaitlistError extends Error {
  constructor(
    public code: "bad_dates" | "not_found" | "not_waiting" | "bad_service" | "bad_doctor",
  ) {
    super(code);
    this.name = "WaitlistError";
  }
}

export function fitsTimePref(startsAt: Date, pref: string) {
  if (pref === "morning") return riyadhTime(startsAt) < EVENING_FROM;
  if (pref === "evening") return riyadhTime(startsAt) >= EVENING_FROM;
  return true;
}

export interface WaitlistInput {
  branchId: string;
  patientId: string;
  serviceId: string;
  practitionerId: string | null;
  fromDay: string;
  toDay: string;
  timePref: TimePref;
  note?: string | null;
}

function checkDates(input: { fromDay: string; toDay: string }, now: Date) {
  const today = riyadhDay(now);
  if (input.fromDay < today || input.toDay < input.fromDay) throw new WaitlistError("bad_dates");
  if (input.toDay > addDays(today, MAX_WAIT_DAYS)) throw new WaitlistError("bad_dates");
}

/** The service must be active; the doctor (when chosen) must do it. */
async function checkChoice(tx: TenantTx, input: WaitlistInput) {
  const [svc] = await tx
    .select({ id: services.id, active: services.isActive })
    .from(services)
    .where(eq(services.id, input.serviceId));
  if (!svc?.active) throw new WaitlistError("bad_service");
  if (input.practitionerId) {
    const [doc] = await tx
      .select({ roles: tenantMembers.roles, off: tenantMembers.deactivatedAt })
      .from(tenantMembers)
      .where(eq(tenantMembers.id, input.practitionerId));
    if (!doc || doc.off || !doc.roles.includes("practitioner")) {
      throw new WaitlistError("bad_doctor");
    }
  }
}

/**
 * Adds a patient (or updates their open entry for the same service: one per patient and
 * service). `actor` null = the patient themself, online.
 */
async function upsert(
  tx: TenantTx,
  actor: Actor | null,
  input: WaitlistInput,
  now: Date,
): Promise<WaitlistEntry> {
  checkDates(input, now);
  await checkChoice(tx, input);
  const values = {
    branchId: input.branchId,
    practitionerId: input.practitionerId,
    fromDay: input.fromDay,
    toDay: input.toDay,
    timePref: input.timePref,
    note: input.note?.trim().slice(0, 300) || null,
  };
  const [open] = await tx
    .select()
    .from(waitlistEntries)
    .where(
      and(
        eq(waitlistEntries.patientId, input.patientId),
        eq(waitlistEntries.serviceId, input.serviceId),
        eq(waitlistEntries.status, "waiting"),
      ),
    )
    .for("update");
  let row: WaitlistEntry;
  if (open) {
    [row] = await tx
      .update(waitlistEntries)
      .set(values)
      .where(eq(waitlistEntries.id, open.id))
      .returning();
  } else {
    [row] = await tx
      .insert(waitlistEntries)
      .values({
        tenantId: actor?.tenantId ?? sql`public.app_current_tenant()`,
        patientId: input.patientId,
        serviceId: input.serviceId,
        source: actor ? "staff" : "online",
        createdByUserId: actor?.userId ?? null,
        ...values,
      })
      .returning();
  }
  // No names or numbers in the log.
  await audit(tx, {
    actorUserId: actor?.userId ?? null,
    action: open ? "waitlist.update" : "waitlist.add",
    entityType: "waitlist_entry",
    entityId: row!.id,
    metadata: { source: row!.source, days: [row!.fromDay, row!.toDay], timePref: row!.timePref },
  });
  return row!;
}

/** Reception adds a patient to the waiting list. */
export async function addToWaitlist(
  tx: TenantTx,
  actor: Actor,
  input: WaitlistInput,
  now: Date = new Date(),
) {
  assertCan(actor.roles, "waitlist:manage");
  return upsert(tx, actor, input, now);
}

/** The patient joins online ("Tell me when a time opens"): verified mobile, checked by the caller. */
export async function joinWaitlistOnline(tx: TenantTx, input: WaitlistInput, now = new Date()) {
  return upsert(tx, null, input, now);
}

/** Reception removes someone (they found another time, changed their mind…). */
export async function removeFromWaitlist(tx: TenantTx, actor: Actor, id: string) {
  assertCan(actor.roles, "waitlist:manage");
  const [row] = await tx
    .update(waitlistEntries)
    .set({ status: "removed", closedAt: new Date() })
    .where(and(eq(waitlistEntries.id, id), eq(waitlistEntries.status, "waiting")))
    .returning();
  if (!row) throw new WaitlistError("not_waiting");
  await audit(tx, {
    actorUserId: actor.userId,
    action: "waitlist.remove",
    entityType: "waitlist_entry",
    entityId: id,
  });
  return row;
}

/**
 * A booking for this patient and service closes their open entry ("booked"), whoever booked it:
 * reception, the patient online, or WhatsApp. Called by the booking engine.
 */
export async function closeOnBooking(
  tx: TenantTx,
  appt: { id: string; patientId: string; serviceId: string },
) {
  const closed = await tx
    .update(waitlistEntries)
    .set({ status: "booked", appointmentId: appt.id, closedAt: new Date() })
    .where(
      and(
        eq(waitlistEntries.patientId, appt.patientId),
        eq(waitlistEntries.serviceId, appt.serviceId),
        eq(waitlistEntries.status, "waiting"),
      ),
    )
    .returning({ id: waitlistEntries.id });
  for (const c of closed) {
    await audit(tx, {
      actorUserId: null,
      action: "waitlist.booked",
      entityType: "waitlist_entry",
      entityId: c.id,
      metadata: { appointmentId: appt.id },
    });
  }
  return closed.length;
}

/** Entries whose date range has passed leave the list. */
export async function expireOld(tx: TenantTx, now: Date = new Date()) {
  const rows = await tx
    .update(waitlistEntries)
    .set({ status: "expired", closedAt: now })
    .where(and(eq(waitlistEntries.status, "waiting"), lt(waitlistEntries.toDay, riyadhDay(now))))
    .returning({ id: waitlistEntries.id });
  return rows.length;
}

export interface WaitlistRow {
  id: string;
  branchId: string;
  branchAr: string;
  branchEn: string | null;
  patient: { id: string; nameAr: string; nameEn: string | null; phone: string; file: string };
  serviceId: string;
  serviceAr: string;
  serviceEn: string;
  practitionerId: string | null;
  doctorAr: string | null;
  doctorEn: string | null;
  fromDay: string;
  toDay: string;
  timePref: TimePref;
  note: string | null;
  source: string;
  offers: number;
  lastOfferedAt: string | null;
  createdAt: string;
}

/** Who is waiting (in the order they joined), for the waiting-list page. */
export async function listWaitlist(
  tx: TenantTx,
  actor: Actor,
  now: Date = new Date(),
): Promise<WaitlistRow[]> {
  assertCan(actor.roles, "waitlist:manage");
  const doctorUsers = sql`(select u.name from ${tenantMembers} m join ${users} u on u.id = m.user_id
    where m.tenant_id = ${waitlistEntries.tenantId} and m.id = ${waitlistEntries.practitionerId})`;
  const doctorUsersEn = sql`(select u.name_en from ${tenantMembers} m join ${users} u on u.id = m.user_id
    where m.tenant_id = ${waitlistEntries.tenantId} and m.id = ${waitlistEntries.practitionerId})`;
  const rows = await tx
    .select({
      e: waitlistEntries,
      p: {
        id: patients.id,
        nameAr: patients.fullNameAr,
        nameEn: patients.fullNameEn,
        phone: patients.phone,
        file: patients.fileNumber,
      },
      s: { ar: services.nameAr, en: services.nameEn },
      b: { ar: branches.nameAr, en: branches.nameEn },
      doctorAr: sql<string | null>`${doctorUsers}`,
      doctorEn: sql<string | null>`${doctorUsersEn}`,
    })
    .from(waitlistEntries)
    .innerJoin(patients, eq(patients.id, waitlistEntries.patientId))
    .innerJoin(services, eq(services.id, waitlistEntries.serviceId))
    .innerJoin(branches, eq(branches.id, waitlistEntries.branchId))
    .where(
      and(
        eq(waitlistEntries.status, "waiting"),
        sql`${waitlistEntries.toDay} >= ${riyadhDay(now)}`,
      ),
    )
    .orderBy(asc(waitlistEntries.createdAt));
  return rows.map((r) => ({
    id: r.e.id,
    branchId: r.e.branchId,
    branchAr: r.b.ar,
    branchEn: r.b.en,
    patient: r.p,
    serviceId: r.e.serviceId,
    serviceAr: r.s.ar,
    serviceEn: r.s.en,
    practitionerId: r.e.practitionerId,
    doctorAr: r.doctorAr,
    doctorEn: r.doctorEn,
    fromDay: r.e.fromDay,
    toDay: r.e.toDay,
    timePref: r.e.timePref as TimePref,
    note: r.e.note,
    source: r.e.source,
    offers: r.e.offers,
    lastOfferedAt: r.e.lastOfferedAt?.toISOString() ?? null,
    createdAt: r.e.createdAt.toISOString(),
  }));
}

/** How many are waiting (the counter on the calendar's tab). */
export async function waitingCount(tx: TenantTx, now: Date = new Date()) {
  const [r] = await tx
    .select({ n: sql<number>`count(*)::int` })
    .from(waitlistEntries)
    .where(
      and(
        eq(waitlistEntries.status, "waiting"),
        sql`${waitlistEntries.toDay} >= ${riyadhDay(now)}`,
      ),
    );
  return r?.n ?? 0;
}
