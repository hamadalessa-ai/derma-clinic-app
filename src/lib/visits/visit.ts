/**
 * The visit screen (/visits/<id>): start the visit, write the note (with the writing assistant),
 * add the doctor's orders (medications, treatment plan) and the invoice codes, then ONE "Finish
 * visit" (postVisit). The short journey: "Start visit" on a patient booked for TODAY checks them in
 * too (consent → package session → arrived), so the doctor never waits for reception.
 *
 * Rules: only the appointment's own doctor — or a nurse / assistant of that doctor (care team),
 * who works in the doctor's name. Status changes go through the booking engine; the note through
 * the notes module. Posting = note final + visit completed in ONE transaction; afterwards the
 * note, orders and codes are locked (corrections are added underneath), also in the database.
 */
import { and, asc, eq } from "drizzle-orm";
import {
  billingItems,
  packageSessionEvents,
  services,
  visitCharges,
  visitOrders,
} from "@/db/schema";
import type { TenantTx } from "@/db/tenant";
import { audit } from "@/lib/audit";
import type { Actor } from "@/lib/auth/db";
import { assertCan } from "@/lib/auth/permissions";
import {
  BookingError,
  changeStatus,
  getAppointment,
  markDoctorWithPatient,
} from "@/lib/booking/engine";
import { riyadhDay } from "@/lib/booking/time";
import { assistsMember, doctorOf } from "@/lib/care-team/care-team";
import type { ConsentTemplate } from "@/lib/consents/consents";
import { coveredByMembership } from "@/lib/memberships/memberships";
import { NoteError, openDraft, postNote } from "@/lib/notes/notes";
import { checkInSteps, mayCheckIn } from "./check-in";

export class VisitError extends Error {
  constructor(
    public code:
      | "locked"
      | "bad_item"
      | "not_found"
      | "no_note"
      | "not_completed"
      | "checked_out"
      | "method_needed"
      | "discount_too_big"
      | "discount_reason_needed"
      | "consent_required",
  ) {
    super(code);
    this.name = "VisitError";
  }
}

const CLOSED = ["completed", "cancelled", "no_show"];

/**
 * The appointment, if this actor works on it: its own doctor — or a nurse / assistant of that
 * doctor (care team), who works in the doctor's name.
 */
async function ownAppointment(tx: TenantTx, actor: Actor, appointmentId: string) {
  assertCan(actor.roles, "notes:write");
  const appt = await getAppointment(tx, appointmentId, true);
  if (actor.memberId && appt.practitionerId === actor.memberId) return { appt, author: undefined };
  if (await assistsMember(tx, actor, appt.practitionerId)) {
    const d = await doctorOf(tx, appt.practitionerId);
    return { appt, author: { userId: d.userId, name: d.name } };
  }
  throw new BookingError("not_allowed");
}

/** May this actor open the visit screen of this appointment (own doctor or her assistant)? */
export async function mayWorkOnVisit(tx: TenantTx, actor: Actor, practitionerMemberId: string) {
  if (actor.memberId && practitionerMemberId === actor.memberId) return true;
  return assistsMember(tx, actor, practitionerMemberId);
}

/**
 * Should starting / finishing this visit check the patient in first? Yes for a visit booked for
 * today at the clinic (a video patient is checked in by joining the call), by its own doctor.
 */
async function autoCheckIn(
  tx: TenantTx,
  actor: Actor,
  appt: Awaited<ReturnType<typeof getAppointment>>,
  author: { userId: string; name: string } | undefined,
  now: Date,
) {
  if (author || !["booked", "confirmed"].includes(appt.status)) return false;
  if (riyadhDay(appt.startsAt) !== riyadhDay(now) || !mayCheckIn(actor, appt)) return false;
  const [svc] = await tx
    .select({ isVirtual: services.isVirtual })
    .from(services)
    .where(eq(services.id, appt.serviceId));
  return !svc?.isVirtual;
}

export type BeginVisitResult =
  | { status: "consent_required"; template: ConsentTemplate }
  | {
      status: "started";
      noteId: string;
      patientId: string;
      /** The visit also checked the patient in (and maybe used a package session). */
      checkedIn: boolean;
      deducted: boolean;
      remaining: number | null;
    };

/**
 * "Start visit": a patient booked for today is checked in on the spot (a needed consent is asked
 * for first: nothing changes until it is signed); an arrived patient → "with the doctor"; this
 * visit's note draft is ready (created once; the same draft is reused). For a later day the note
 * can still be prepared.
 */
export async function beginVisit(
  tx: TenantTx,
  actor: Actor,
  appointmentId: string,
  opts: { now?: Date } = {},
): Promise<BeginVisitResult> {
  const { appt, author } = await ownAppointment(tx, actor, appointmentId);
  if (["cancelled", "no_show", "pending"].includes(appt.status)) {
    throw new BookingError("bad_status");
  }
  let status = appt.status;
  let checkedIn = false;
  let deducted = false;
  let remaining: number | null = null;
  if (await autoCheckIn(tx, actor, appt, author, opts.now ?? new Date())) {
    const r = await checkInSteps(tx, actor, appt);
    if (r.status === "consent_required") return r;
    if (r.status === "checked_in") {
      checkedIn = true;
      deducted = r.deducted;
      remaining = r.remaining;
    }
    status = "arrived";
  }
  if (status === "arrived") await changeStatus(tx, actor, appt.id, "in_session");
  // The doctor themself started it: the doctor is with the patient (reception board).
  if (!author && ["arrived", "in_session"].includes(status)) {
    await markDoctorWithPatient(tx, appt.id);
  }
  const note = await openDraft(tx, actor, {
    patientId: appt.patientId,
    appointmentId: appt.id,
    author,
  });
  await ensureServiceCharge(tx, actor, appt);
  return {
    status: "started",
    noteId: note.id,
    patientId: appt.patientId,
    checkedIn,
    deducted,
    remaining,
  };
}

/** "Start visit" for callers that don't handle the consent step (it throws consent_required). */
export async function startVisit(
  tx: TenantTx,
  actor: Actor,
  appointmentId: string,
  opts: { now?: Date } = {},
): Promise<{ noteId: string; patientId: string; checkedIn: boolean }> {
  const r = await beginVisit(tx, actor, appointmentId, opts);
  if (r.status === "consent_required") throw new VisitError("consent_required");
  return r;
}

/**
 * "Finish visit": the note becomes final (posted, in the doctor's name), and the visit is
 * completed — in ONE transaction. A patient booked for today who was never checked in is checked
 * in first; a missing consent stops it BEFORE anything is saved (returned as `consent`, the screen
 * asks for the signature and finishes again). A visit on another day that was never checked in:
 * the note is posted and the visit stays as it is.
 */
export async function postVisit(
  tx: TenantTx,
  actor: Actor,
  input: { appointmentId: string; noteId: string; body: string; aiReviewed?: boolean },
  opts: { now?: Date } = {},
): Promise<{ completed: boolean; consent?: ConsentTemplate }> {
  const { appt, author } = await ownAppointment(tx, actor, input.appointmentId);
  let status = appt.status;
  if (await autoCheckIn(tx, actor, appt, author, opts.now ?? new Date())) {
    const r = await checkInSteps(tx, actor, appt);
    if (r.status === "consent_required") return { completed: false, consent: r.template };
    status = "arrived";
    await ensureServiceCharge(tx, actor, appt);
  }
  const note = await postNote(tx, actor, input.noteId, input.body, input.aiReviewed ?? false);
  if (note.appointmentId !== appt.id) throw new NoteError("not_found");
  if (status === "arrived") {
    await changeStatus(tx, actor, appt.id, "in_session");
    // The doctor saw the patient (reception board's "with doctor" time, when not set yet).
    if (!author) await markDoctorWithPatient(tx, appt.id);
    status = "in_session";
  }
  let completed = status === "completed";
  if (status === "in_session") {
    await changeStatus(tx, actor, appt.id, "completed");
    completed = true;
  }
  const { charges, orders } = await visitExtras(tx, appt.id);
  await audit(tx, {
    actorUserId: actor.userId,
    action: "visit.post",
    entityType: "appointment",
    entityId: appt.id,
    metadata: { noteId: note.id, charges: charges.length, orders: orders.length, completed },
  });
  return { completed };
}

/** Older name, kept for callers: posting replaced signing. */
export const signAndComplete = postVisit;

// ─── Orders and invoice codes ───────────────────────────────────────────────

/** The visit, if this actor works on it AND it is still open (not posted / cancelled / no-show). */
async function openVisit(tx: TenantTx, actor: Actor, appointmentId: string) {
  const own = await ownAppointment(tx, actor, appointmentId);
  if (CLOSED.includes(own.appt.status)) throw new VisitError("locked");
  return own;
}

/** A visit's invoice codes and orders (oldest first). */
export async function visitExtras(tx: TenantTx, appointmentId: string) {
  const [charges, orders] = await Promise.all([
    tx
      .select()
      .from(visitCharges)
      .where(eq(visitCharges.appointmentId, appointmentId))
      .orderBy(asc(visitCharges.createdAt), asc(visitCharges.id)),
    tx
      .select()
      .from(visitOrders)
      .where(eq(visitOrders.appointmentId, appointmentId))
      .orderBy(asc(visitOrders.createdAt), asc(visitOrders.id)),
  ]);
  return { charges, orders };
}

/**
 * The booked service as the visit's first invoice line (once). A package session that paid for
 * it at check-in makes the line "covered by package" (amount 0 on the invoice). A line added when
 * the note was prepared BEFORE check-in is replaced by a covered one once check-in used a package
 * session or an included membership visit (so the patient is never charged for it).
 */
export async function ensureServiceCharge(
  tx: TenantTx,
  actor: Actor,
  appt: { id: string; patientId: string; serviceId: string },
) {
  const lines = await tx
    .select({
      id: visitCharges.id,
      serviceId: visitCharges.serviceId,
      covered: visitCharges.coveredByPackage,
    })
    .from(visitCharges)
    .where(eq(visitCharges.appointmentId, appt.id));
  const [deduction] = await tx
    .select({ id: packageSessionEvents.id })
    .from(packageSessionEvents)
    .where(
      and(
        eq(packageSessionEvents.appointmentId, appt.id),
        eq(packageSessionEvents.kind, "deduction"),
      ),
    )
    .limit(1);
  const member = !deduction && (await coveredByMembership(tx, appt.id));
  if (lines.length) {
    const unpaid = lines.find((l) => l.serviceId === appt.serviceId && !l.covered);
    if (!unpaid || (!deduction && !member)) return;
    await tx.delete(visitCharges).where(eq(visitCharges.id, unpaid.id));
  }
  const [svc] = await tx.select().from(services).where(eq(services.id, appt.serviceId));
  if (!svc) return;
  await tx.insert(visitCharges).values({
    tenantId: actor.tenantId,
    appointmentId: appt.id,
    patientId: appt.patientId,
    serviceId: svc.id,
    code: svc.code,
    nameAr: svc.nameAr,
    nameEn: svc.nameEn,
    quantity: 1,
    unitPriceHalalas: svc.priceHalalas,
    // "Covered" = prepaid (amount 0): a package session, or an included membership visit.
    coveredByPackage: !!deduction || member,
    coveredByMembership: !deduction && member,
    addedByUserId: actor.userId,
  });
}

/** Adds a line from the clinic's services or price list (the code, name and price of today). */
export async function addCharge(
  tx: TenantTx,
  actor: Actor,
  input: {
    appointmentId: string;
    serviceId?: string | null;
    billingItemId?: string | null;
    quantity: number;
  },
) {
  const { appt } = await openVisit(tx, actor, input.appointmentId);
  let line: { code: string; nameAr: string; nameEn: string; priceHalalas: number } | undefined;
  if (input.billingItemId) {
    [line] = await tx
      .select({
        code: billingItems.code,
        nameAr: billingItems.nameAr,
        nameEn: billingItems.nameEn,
        priceHalalas: billingItems.priceHalalas,
      })
      .from(billingItems)
      .where(and(eq(billingItems.id, input.billingItemId), eq(billingItems.isActive, true)));
  } else if (input.serviceId) {
    [line] = await tx
      .select({
        code: services.code,
        nameAr: services.nameAr,
        nameEn: services.nameEn,
        priceHalalas: services.priceHalalas,
      })
      .from(services)
      .where(eq(services.id, input.serviceId));
  }
  if (!line) throw new VisitError("bad_item");
  const [row] = await tx
    .insert(visitCharges)
    .values({
      tenantId: actor.tenantId,
      appointmentId: appt.id,
      patientId: appt.patientId,
      serviceId: input.billingItemId ? null : input.serviceId!,
      billingItemId: input.billingItemId ?? null,
      code: line.code,
      nameAr: line.nameAr,
      nameEn: line.nameEn,
      quantity: input.quantity,
      unitPriceHalalas: line.priceHalalas,
      addedByUserId: actor.userId,
    })
    .returning();
  await audit(tx, {
    actorUserId: actor.userId,
    action: "visit.charge_add",
    entityType: "appointment",
    entityId: appt.id,
    metadata: { code: line.code, quantity: input.quantity },
  });
  return row;
}

export async function removeCharge(
  tx: TenantTx,
  actor: Actor,
  input: { appointmentId: string; chargeId: string },
) {
  const { appt } = await openVisit(tx, actor, input.appointmentId);
  const gone = await tx
    .delete(visitCharges)
    .where(and(eq(visitCharges.id, input.chargeId), eq(visitCharges.appointmentId, appt.id)))
    .returning({ code: visitCharges.code });
  if (!gone.length) throw new VisitError("not_found");
  await audit(tx, {
    actorUserId: actor.userId,
    action: "visit.charge_remove",
    entityType: "appointment",
    entityId: appt.id,
    metadata: { code: gone[0]!.code },
  });
}

export interface OrderInput {
  appointmentId: string;
  kind: "medication" | "treatment";
  name: string;
  dose?: string | null;
  frequency?: string | null;
  duration?: string | null;
  sessions?: number | null;
  intervalWeeks?: number | null;
  serviceId?: string | null;
  instructions?: string | null;
}

/** A medication or a treatment plan line (doctor's orders; clinic instructions, not Wasfaty). */
export async function addOrder(tx: TenantTx, actor: Actor, input: OrderInput) {
  const { appt } = await openVisit(tx, actor, input.appointmentId);
  const clean = (v?: string | null) => v?.trim() || null;
  const name = input.name.trim();
  if (!name) throw new VisitError("bad_item");
  const [row] = await tx
    .insert(visitOrders)
    .values({
      tenantId: actor.tenantId,
      appointmentId: appt.id,
      patientId: appt.patientId,
      kind: input.kind,
      name,
      dose: input.kind === "medication" ? clean(input.dose) : null,
      frequency: input.kind === "medication" ? clean(input.frequency) : null,
      duration: input.kind === "medication" ? clean(input.duration) : null,
      sessions: input.kind === "treatment" ? (input.sessions ?? null) : null,
      intervalWeeks: input.kind === "treatment" ? (input.intervalWeeks ?? null) : null,
      serviceId: input.kind === "treatment" ? (input.serviceId ?? null) : null,
      instructions: clean(input.instructions),
      createdByUserId: actor.userId,
    })
    .returning();
  // Never the medication or instructions themselves in the audit log.
  await audit(tx, {
    actorUserId: actor.userId,
    action: "visit.order_add",
    entityType: "appointment",
    entityId: appt.id,
    metadata: { kind: input.kind },
  });
  return row;
}

export async function removeOrder(
  tx: TenantTx,
  actor: Actor,
  input: { appointmentId: string; orderId: string },
) {
  const { appt } = await openVisit(tx, actor, input.appointmentId);
  const gone = await tx
    .delete(visitOrders)
    .where(and(eq(visitOrders.id, input.orderId), eq(visitOrders.appointmentId, appt.id)))
    .returning({ kind: visitOrders.kind });
  if (!gone.length) throw new VisitError("not_found");
  await audit(tx, {
    actorUserId: actor.userId,
    action: "visit.order_remove",
    entityType: "appointment",
    entityId: appt.id,
    metadata: { kind: gone[0]!.kind },
  });
}
