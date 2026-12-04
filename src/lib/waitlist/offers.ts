/**
 * Waiting-list offers: when a time matching a waiting patient's wish is free, they get a WhatsApp
 * message with a booking link (the time, the doctor, the service; "it goes to whoever books first").
 *
 *  - Runs right after a cancellation or a moved booking, and with the hourly scheduled messages
 *    (so a time freed any other way — new hours, a removed block — is offered too).
 *  - Fair: patients in the order they joined; one time is offered to at most OFFERS_PER_TIME
 *    patients per run; a patient gets at most one offer every OFFER_COOLDOWN_HOURS.
 *  - At most once per patient + time + doctor (WhatsApp dedupe key), never between 22:00 and
 *    08:00 (except demo clinics, which never send real WhatsApp), only times at least an hour away.
 *  - Booking stays the normal booking (/book, or reception): double-booking is impossible.
 */
import { and, asc, eq, isNull, lt, or, sql } from "drizzle-orm";
import { getDb } from "@/db/client";
import { patients, services, tenantMembers, tenants, users, waitlistEntries } from "@/db/schema";
import { withTenant, type TenantTx } from "@/db/tenant";
import { audit } from "@/lib/audit";
import { BookingError, findFreeSlots, getSettings, type FreeSlot } from "@/lib/booking/engine";
import { addDays, addMinutes, atRiyadh, riyadhDay } from "@/lib/booking/time";
import { formatGregorian, formatTime } from "@/lib/format";
import { appBaseUrl, whatsappMode } from "@/lib/whatsapp/config";
import { inQuietHours } from "@/lib/whatsapp/scheduler";
import { sendMessage, type Tenant } from "@/lib/whatsapp/send";
import { expireOld, fitsTimePref } from "./waitlist";

type Env = Record<string, string | undefined>;

export const OFFERS_PER_TIME = 3;
export const OFFER_COOLDOWN_HOURS = 12;
/** How far ahead one entry is searched (from the start of its range or now). */
export const LOOKAHEAD_DAYS = 14;
/** Entries looked at in one run (oldest first). */
const MAX_ENTRIES_PER_RUN = 60;

export interface Offer {
  entryId: string;
  patientId: string;
  serviceId: string;
  slot: FreeSlot;
}

const slotKey = (s: FreeSlot) => `${s.practitionerId}:${s.startsAt.toISOString()}`;

/** Which waiting patients to offer which free time now (nothing is sent or changed here). */
export async function findOffers(tx: TenantTx, now: Date = new Date()): Promise<Offer[]> {
  await expireOld(tx, now);
  const settings = await getSettings(tx);
  const cooldown = new Date(now.getTime() - OFFER_COOLDOWN_HOURS * 3600_000);
  const entries = await tx
    .select()
    .from(waitlistEntries)
    .where(
      and(
        eq(waitlistEntries.status, "waiting"),
        or(isNull(waitlistEntries.lastOfferedAt), lt(waitlistEntries.lastOfferedAt, cooldown)),
      ),
    )
    .orderBy(asc(waitlistEntries.createdAt))
    .limit(MAX_ENTRIES_PER_RUN);

  const earliest = addMinutes(now, Math.max(60, settings.onlineMinNoticeMinutes));
  const offered = new Map<string, number>();
  const out: Offer[] = [];
  for (const e of entries) {
    const rangeStart = atRiyadh(e.fromDay, "00:00");
    const rangeEnd = atRiyadh(addDays(e.toDay, 1), "00:00");
    const from = earliest > rangeStart ? earliest : rangeStart;
    if (from >= rangeEnd) continue;
    const span =
      Math.round(
        (Date.parse(`${e.toDay}T12:00:00Z`) - Date.parse(`${riyadhDay(from)}T12:00:00Z`)) /
          86_400_000,
      ) + 1;
    let slots: FreeSlot[];
    try {
      slots = await findFreeSlots(tx, {
        branchId: e.branchId,
        serviceId: e.serviceId,
        practitionerId: e.practitionerId ?? undefined,
        from,
        days: Math.min(LOOKAHEAD_DAYS, span),
        limit: 300,
      });
    } catch (err) {
      // The doctor left, the service was switched off…: nothing to offer now.
      if (err instanceof BookingError) continue;
      throw err;
    }
    const pick = slots.find(
      (s) =>
        s.startsAt < rangeEnd &&
        fitsTimePref(s.startsAt, e.timePref) &&
        (offered.get(slotKey(s)) ?? 0) < OFFERS_PER_TIME,
    );
    if (!pick) continue;
    offered.set(slotKey(pick), (offered.get(slotKey(pick)) ?? 0) + 1);
    out.push({ entryId: e.id, patientId: e.patientId, serviceId: e.serviceId, slot: pick });
  }
  return out;
}

/** The booking link of an offer: /book with the service, the doctor and the day chosen. */
export function offerLink(baseUrl: string, offer: Offer) {
  const q = new URLSearchParams({
    service: offer.serviceId,
    doctor: offer.slot.practitionerId,
    day: riyadhDay(offer.slot.startsAt),
  });
  return `${baseUrl}/book?${q.toString()}`;
}

/**
 * Finds and sends the offers for one clinic. Returns how many were sent. Safe to run at any
 * moment and twice at once (dedupe keys; a cooldown per patient).
 */
export async function runWaitlistOffers(
  tenant: Tenant,
  opts: { now?: Date; env?: Env } = {},
): Promise<number> {
  const now = opts.now ?? new Date();
  const env = opts.env ?? process.env;
  if (inQuietHours(now) && !tenant.isDemo) return 0;
  const offers = await withTenant(tenant.id, (tx) => findOffers(tx, now));
  let sent = 0;
  for (const offer of offers) {
    const info = await withTenant(tenant.id, async (tx) => {
      const [p] = await tx.select().from(patients).where(eq(patients.id, offer.patientId));
      const [s] = await tx.select().from(services).where(eq(services.id, offer.serviceId));
      const [d] = await tx
        .select({ ar: users.name, en: users.nameEn })
        .from(tenantMembers)
        .innerJoin(users, eq(users.id, tenantMembers.userId))
        .where(eq(tenantMembers.id, offer.slot.practitionerId));
      return p && s && d ? { p, s, d } : null;
    });
    if (!info) continue;
    const en = info.p.preferredLanguage === "en";
    const lang = en ? "en" : "ar";
    const full = (en && info.p.fullNameEn) || info.p.fullNameAr;
    const r = await sendMessage(
      tenant,
      {
        kind: "waitlist_offer",
        patientId: info.p.id,
        vars: {
          patient_first_name: full.trim().split(/\s+/)[0] ?? "",
          service: en ? info.s.nameEn : info.s.nameAr,
          doctor: (en && info.d.en) || info.d.ar,
          date: formatGregorian(offer.slot.startsAt, lang, "full"),
          time: formatTime(offer.slot.startsAt, lang),
          booking_link: offerLink(appBaseUrl(tenant, env), offer),
        },
        dedupeKey: `waitlist_offer:${offer.entryId}:${slotKey(offer.slot)}`,
      },
      env,
    );
    if (r.outcome === "sent") sent++;
    // Tried (sent, or e.g. no WhatsApp permission): wait before trying this patient again.
    await withTenant(tenant.id, async (tx) => {
      await tx
        .update(waitlistEntries)
        .set({
          lastOfferedAt: now,
          ...(r.outcome === "sent" ? { offers: sql`${waitlistEntries.offers} + 1` } : {}),
        })
        .where(eq(waitlistEntries.id, offer.entryId));
      await audit(tx, {
        actorUserId: null,
        action: "waitlist.offer",
        entityType: "waitlist_entry",
        entityId: offer.entryId,
        metadata: { outcome: r.outcome, startsAt: offer.slot.startsAt.toISOString() },
      });
    });
  }
  return sent;
}

/**
 * After a cancellation or a moved booking (any way: reception, the patient page, WhatsApp): offer
 * the freed time to the waiting list. Called after the response (notifyLater), never blocks it.
 */
export async function offerFreedTimes(tenantId: string) {
  const [t] = await getDb().select().from(tenants).where(eq(tenants.id, tenantId));
  if (!t || whatsappMode(t) === "off") return 0;
  return runWaitlistOffers(t);
}
