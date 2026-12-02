/**
 * "Getting started" + "Before you open" (Clinic settings → Getting started): the setup steps of a
 * new clinic in order, each done or not, and the concrete problems that would stop a booking
 * (a doctor without hours, a service without a price, a device that doesn't exist…).
 * Read-only, clinic set-up data only (no patients). Clinic admin (`setup:manage`).
 */
import { and, count, eq, isNull, sql } from "drizzle-orm";
import {
  accounts,
  appointments,
  branches,
  consentTemplates,
  departments,
  devices,
  rooms,
  servicePractitioners,
  services,
  staffSchedules,
  tenantMembers,
  tenantSettings,
  users,
} from "@/db/schema";
import type { TenantTx } from "@/db/tenant";

export const READY_STEPS = [
  "branches",
  "departments",
  "rooms",
  "team",
  "hours",
  "services",
  "consents",
  "website",
  "whatsapp",
  "booking",
] as const;
export type ReadyStep = (typeof READY_STEPS)[number];

export const STEP_HREF: Record<ReadyStep, string> = {
  branches: "/setup?tab=branches",
  departments: "/setup?tab=departments",
  rooms: "/setup?tab=rooms",
  team: "/settings?tab=team",
  hours: "/working-hours",
  services: "/setup?tab=services",
  consents: "/setup?tab=consents",
  website: "/settings?tab=website",
  whatsapp: "/settings/whatsapp",
  booking: "/calendar",
};

export type ProblemKind =
  | "doctorNoHours"
  | "notJoined"
  | "serviceNoPrice"
  | "serviceNoDoctor"
  | "serviceNoDevice"
  | "branchNoRoom"
  | "noOnline"
  | "noDoctors";

export const PROBLEM_HREF: Record<ProblemKind, string> = {
  doctorNoHours: "/working-hours",
  notJoined: "/settings?tab=team",
  serviceNoPrice: "/setup?tab=services",
  serviceNoDoctor: "/setup?tab=services",
  serviceNoDevice: "/setup?tab=rooms",
  branchNoRoom: "/setup?tab=rooms",
  noOnline: "/setup?tab=services",
  noDoctors: "/settings?tab=team",
};

/** "warn": works, but probably not what the clinic wants (a price of 0, nobody joined yet). */
export const PROBLEM_LEVEL: Record<ProblemKind, "block" | "warn"> = {
  doctorNoHours: "block",
  notJoined: "warn",
  serviceNoPrice: "warn",
  serviceNoDoctor: "block",
  serviceNoDevice: "block",
  branchNoRoom: "block",
  noOnline: "warn",
  noDoctors: "block",
};

export interface Named {
  ar: string;
  en: string | null;
}
export interface Problem {
  kind: ProblemKind;
  /** The doctors / services / branches concerned (empty for clinic-wide problems). */
  items: Named[];
}
export interface Readiness {
  steps: { key: ReadyStep; done: boolean }[];
  done: number;
  problems: Problem[];
  /** Every step done and nothing blocking. */
  ready: boolean;
}

const n = (rows: { n: number }[]) => Number(rows[0]?.n ?? 0);

export async function readiness(
  tx: TenantTx,
  opts: { whatsappConfigured: boolean },
): Promise<Readiness> {
  const branchRows = await tx
    .select({ id: branches.id, ar: branches.nameAr, en: branches.nameEn })
    .from(branches);
  const deptCount = n(
    await tx.select({ n: count() }).from(departments).where(eq(departments.isActive, true)),
  );
  const roomRows = await tx
    .select({ branchId: rooms.branchId })
    .from(rooms)
    .where(and(eq(rooms.isActive, true), eq(rooms.isVirtual, false)));
  const members = await tx
    .select({
      id: tenantMembers.id,
      userId: tenantMembers.userId,
      roles: tenantMembers.roles,
      ar: users.name,
      en: users.nameEn,
    })
    .from(tenantMembers)
    .innerJoin(users, eq(users.id, tenantMembers.userId))
    .where(isNull(tenantMembers.deactivatedAt));
  const withPassword = new Set(
    (
      await tx
        .select({ userId: accounts.userId })
        .from(accounts)
        .where(eq(accounts.providerId, "credential"))
    ).map((a) => a.userId),
  );
  const withHours = new Set(
    (await tx.selectDistinct({ id: staffSchedules.memberId }).from(staffSchedules)).map(
      (r) => r.id,
    ),
  );
  const serviceRows = await tx
    .select({
      id: services.id,
      ar: services.nameAr,
      en: services.nameEn,
      price: services.priceHalalas,
      device: services.requiredDeviceType,
      online: services.onlineBookable,
    })
    .from(services)
    .where(eq(services.isActive, true));
  const links = await tx
    .select({ serviceId: servicePractitioners.serviceId, memberId: servicePractitioners.memberId })
    .from(servicePractitioners);
  const deviceTypes = new Set(
    (
      await tx
        .selectDistinct({ t: devices.deviceType })
        .from(devices)
        .where(eq(devices.isActive, true))
    ).map((d) => d.t),
  );
  const consentCount = n(
    await tx
      .select({ n: count() })
      .from(consentTemplates)
      .where(eq(consentTemplates.isCurrent, true)),
  );
  const [settings] = await tx.select({ site: tenantSettings.site }).from(tenantSettings).limit(1);
  const bookings = n(
    await tx
      .select({ n: count() })
      .from(appointments)
      .where(sql`${appointments.status} <> 'cancelled'`),
  );

  const doctors = members.filter((m) => m.roles.includes("practitioner"));
  const doctorIds = new Set(doctors.map((d) => d.id));
  const name = (r: { ar: string; en: string | null }): Named => ({ ar: r.ar, en: r.en });

  const problems: Problem[] = [];
  const add = (kind: ProblemKind, items: Named[] = []) => problems.push({ kind, items });

  if (!doctors.length) add("noDoctors");
  const noHours = doctors.filter((d) => !withHours.has(d.id));
  if (noHours.length) add("doctorNoHours", noHours.map(name));
  const notJoined = members.filter((m) => !withPassword.has(m.userId));
  if (notJoined.length) add("notJoined", notJoined.map(name));

  const bookableDoctors = new Set(doctors.filter((d) => withHours.has(d.id)).map((d) => d.id));
  const noDoctor = serviceRows.filter((s) => {
    const own = links.filter((l) => l.serviceId === s.id).map((l) => l.memberId);
    // An empty list = every doctor may do it.
    const who = own.length ? own.filter((id) => doctorIds.has(id)) : [...doctorIds];
    return doctors.length > 0 && !who.some((id) => bookableDoctors.has(id));
  });
  if (noDoctor.length) add("serviceNoDoctor", noDoctor.map(name));
  const noPrice = serviceRows.filter((s) => s.price <= 0);
  if (noPrice.length) add("serviceNoPrice", noPrice.map(name));
  const noDevice = serviceRows.filter((s) => s.device && !deviceTypes.has(s.device));
  if (noDevice.length) add("serviceNoDevice", noDevice.map(name));

  const roomBranches = new Set(roomRows.map((r) => r.branchId));
  const noRoom = branchRows.filter((b) => !roomBranches.has(b.id));
  if (noRoom.length) add("branchNoRoom", noRoom.map(name));
  if (serviceRows.length && !serviceRows.some((s) => s.online)) add("noOnline");

  const blocked = (k: ProblemKind) => problems.some((p) => p.kind === k);
  const done: Record<ReadyStep, boolean> = {
    branches: branchRows.length > 0,
    departments: deptCount > 0,
    rooms: roomRows.length > 0 && !blocked("branchNoRoom"),
    team: doctors.length > 0,
    hours: doctors.length > 0 && !blocked("doctorNoHours"),
    services: serviceRows.length > 0 && !blocked("serviceNoDoctor") && !blocked("serviceNoDevice"),
    consents: consentCount > 0,
    website: Object.keys(settings?.site ?? {}).length > 0,
    whatsapp: opts.whatsappConfigured,
    booking: bookings > 0,
  };
  const steps = READY_STEPS.map((key) => ({ key, done: done[key] }));
  const doneCount = steps.filter((s) => s.done).length;
  return {
    steps,
    done: doneCount,
    problems,
    ready: doneCount === steps.length && !problems.some((p) => PROBLEM_LEVEL[p.kind] === "block"),
  };
}
