/**
 * Upcoming appointments from the clinic's previous system (Patients → Import → Appointments).
 * Import the patients first; each row then names the patient (file number, or mobile + name),
 * the doctor, the service, the date and time (Riyadh), and optionally the branch and a note.
 *
 * Every row goes through the normal booking engine (working hours, rooms, devices, no
 * double-booking), each in its own savepoint: a row the engine refuses is listed with the
 * reason, the others are booked. "Check" runs exactly the same way and then rolls everything
 * back, so what it shows is what the import will do (rows clashing with each other included).
 * No WhatsApp confirmation is sent for imported bookings (the usual reminders still go out).
 */
import { asc, eq } from "drizzle-orm";
import { branches, patients, services, staffSchedules, tenantMembers, users } from "@/db/schema";
import type { TenantTx } from "@/db/tenant";
import { audit } from "@/lib/audit";
import type { Actor } from "@/lib/auth/db";
import { assertCan } from "@/lib/auth/permissions";
import { bookAppointment, BookingError, type BookingErrorCode } from "@/lib/booking/engine";
import {
  ambiguousExample,
  dateOrderOf,
  isoDate,
  parseCsv,
  type DateOrder,
} from "@/lib/patients/import";
import { normalizeSaudiMobile, westernDigits } from "@/lib/phone";
export { APPOINTMENT_TEMPLATE_CSV } from "./appointment-template";

export const MAX_APPOINTMENT_ROWS = 3000;

export const APPOINTMENT_COLUMNS = {
  fileNumber: ["file_number", "file number", "file", "رقم الملف"],
  phone: ["phone", "mobile", "mobile number", "الجوال", "رقم الجوال", "الهاتف"],
  patientName: ["patient", "patient name", "name", "name_ar", "المريض", "اسم المريض", "الاسم"],
  date: ["date", "appointment date", "التاريخ", "تاريخ الموعد"],
  time: ["time", "start", "start time", "الوقت", "وقت الموعد"],
  doctor: ["doctor", "practitioner", "الطبيب", "الدكتور"],
  service: ["service", "treatment", "الخدمة", "العلاج"],
  branch: ["branch", "الفرع"],
  note: ["note", "notes", "ملاحظة", "ملاحظات"],
} as const;
type Col = keyof typeof APPOINTMENT_COLUMNS;

export type AppointmentProblem =
  | "bad_date"
  | "bad_time"
  | "past"
  | "patient_not_found"
  | "patient_ambiguous"
  | "unknown_doctor"
  | "unknown_service"
  | "unknown_branch"
  | BookingErrorCode;

export interface AppointmentImportResult {
  /** The file's dates could be read both ways (05/03/2027): ask, then run again with dateOrder. */
  dateQuestion?: { example: string };
  booked: number;
  problems: { line: number; problem: AppointmentProblem; name: string }[];
  missingColumns: Col[];
  total: number;
}

/** Loose matching for names typed in another system: Arabic letter forms, titles, spaces. */
export function looseName(s: string) {
  return westernDigits(s)
    .toLowerCase()
    .replace(/[ً-ْـ]/g, "") // diacritics, tatweel
    .replace(/[أإآ]/g, "ا")
    .replace(/ة/g, "ه")
    .replace(/ى/g, "ي")
    .replace(/^\s*(د\s*\.|الدكتور[ةه]?|الطبيب[ةه]?|dr\.?|doctor)\s*/i, "")
    .replace(/[.,،\-–—_()]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** "16:30", "4:30 pm", "4:30 م", "0430 PM" → "16:30" (or null). */
export function clockTime(s: string): string | null {
  const v = westernDigits(s).trim().toLowerCase();
  const m = v.match(/^(\d{1,2})[:.]?(\d{2})(?::\d{2})?\s*(am|pm|ص|م|صباحا|مساء|مساءً|صباحاً)?$/);
  if (!m) return null;
  let h = Number(m[1]);
  const min = Number(m[2]);
  const ap = m[3];
  if (min > 59) return null;
  if (ap) {
    if (h < 1 || h > 12) return null;
    const pm = ap === "pm" || ap.startsWith("م");
    if (pm && h < 12) h += 12;
    if (!pm && h === 12) h = 0;
  } else if (h > 23) return null;
  return `${String(h).padStart(2, "0")}:${String(min).padStart(2, "0")}`;
}

const ROLLBACK = new Error("appointment-import-check");

export async function importAppointments(
  tx: TenantTx,
  actor: Actor,
  csv: string,
  opts: { dryRun: boolean; now?: Date; dateOrder?: DateOrder },
): Promise<AppointmentImportResult> {
  assertCan(actor.roles, "patients:import");
  const now = opts.now ?? new Date();
  const [header = [], ...body] = parseCsv(csv);
  const cols: Partial<Record<Col, number>> = {};
  header.forEach((h, i) => {
    const k = (Object.keys(APPOINTMENT_COLUMNS) as Col[]).find((c) =>
      (APPOINTMENT_COLUMNS[c] as readonly string[]).some(
        (a) => a === h.trim().toLowerCase().replace(/\s+/g, " "),
      ),
    );
    if (k && cols[k] === undefined) cols[k] = i;
  });
  const required: Col[] = ["date", "time", "doctor", "service"];
  const missingColumns = required.filter((c) => cols[c] === undefined);
  if (cols.fileNumber === undefined && cols.phone === undefined) missingColumns.push("phone");
  if (missingColumns.length) return { booked: 0, problems: [], missingColumns, total: body.length };
  const dateCells = body.map((r) => r[cols.date!] ?? "");
  const found = dateOrderOf(dateCells);
  if (found === "ask" && !opts.dateOrder) {
    return {
      booked: 0,
      problems: [],
      missingColumns: [],
      total: body.length,
      dateQuestion: { example: ambiguousExample(dateCells) ?? "" },
    };
  }
  const order: DateOrder = found === "dmy" || found === "mdy" ? found : (opts.dateOrder ?? "dmy");

  const patientRows = await tx
    .select({
      id: patients.id,
      file: patients.fileNumber,
      phone: patients.phone,
      ar: patients.fullNameAr,
      en: patients.fullNameEn,
    })
    .from(patients);
  const doctors = await tx
    .select({
      id: tenantMembers.id,
      branchId: tenantMembers.branchId,
      roles: tenantMembers.roles,
      ar: users.name,
      en: users.nameEn,
      deactivatedAt: tenantMembers.deactivatedAt,
    })
    .from(tenantMembers)
    .innerJoin(users, eq(users.id, tenantMembers.userId));
  const activeDoctors = doctors.filter((d) => d.roles.includes("practitioner") && !d.deactivatedAt);
  const serviceRows = await tx
    .select({ id: services.id, code: services.code, ar: services.nameAr, en: services.nameEn })
    .from(services)
    .where(eq(services.isActive, true));
  const branchRows = await tx
    .select({ id: branches.id, ar: branches.nameAr, en: branches.nameEn })
    .from(branches)
    .orderBy(asc(branches.sortOrder));
  const shifts = await tx
    .select({
      memberId: staffSchedules.memberId,
      branchId: staffSchedules.branchId,
      wd: staffSchedules.weekday,
    })
    .from(staffSchedules);

  const byName = <T extends { ar: string; en: string | null }>(list: T[], raw: string) => {
    const want = looseName(raw);
    if (!want) return [];
    return list.filter((x) => looseName(x.ar) === want || (x.en && looseName(x.en) === want));
  };
  const get = (r: string[], c: Col) => (cols[c] === undefined ? "" : (r[cols[c]!] ?? "").trim());

  const problems: AppointmentImportResult["problems"] = [];
  let booked = 0;

  const work = async (db: TenantTx) => {
    for (const [i, r] of body.slice(0, MAX_APPOINTMENT_ROWS).entries()) {
      const line = i + 2;
      if (r.every((c) => !c.trim())) continue;
      const name = get(r, "patientName");
      const fail = (problem: AppointmentProblem) => problems.push({ line, problem, name });

      const day = isoDate(get(r, "date"), order);
      if (!day) {
        fail("bad_date");
        continue;
      }
      const time = clockTime(get(r, "time"));
      if (!time) {
        fail("bad_time");
        continue;
      }
      const startsAt = new Date(`${day}T${time}:00+03:00`);
      if (startsAt.getTime() < now.getTime()) {
        fail("past");
        continue;
      }

      // The patient: file number first, else mobile (+ name when a family shares a mobile).
      const file = get(r, "fileNumber");
      let match = file ? patientRows.filter((p) => p.file === file) : [];
      if (!match.length) {
        const phone = normalizeSaudiMobile(get(r, "phone"));
        const same = phone ? patientRows.filter((p) => p.phone === phone) : [];
        match = same.length > 1 && name ? byName(same, name) : same;
        if (same.length > 1 && match.length === 0) match = same;
      }
      if (!match.length) {
        fail("patient_not_found");
        continue;
      }
      if (match.length > 1) {
        fail("patient_ambiguous");
        continue;
      }
      const patient = match[0]!;

      const doctor = byName(activeDoctors, get(r, "doctor"));
      if (doctor.length !== 1) {
        fail("unknown_doctor");
        continue;
      }
      const svcRaw = get(r, "service");
      const service = serviceRows
        .filter((s) => s.code === svcRaw.trim())
        .concat(byName(serviceRows, svcRaw));
      const serviceId = [...new Set(service.map((s) => s.id))];
      if (serviceId.length !== 1) {
        fail("unknown_service");
        continue;
      }

      // The branch: named in the file, else the doctor's own, else where they work that weekday.
      let branchId: string | undefined;
      const branchRaw = get(r, "branch");
      if (branchRaw) {
        const b = byName(branchRows, branchRaw);
        if (b.length !== 1) {
          fail("unknown_branch");
          continue;
        }
        branchId = b[0]!.id;
      } else {
        const wd = new Date(`${day}T12:00:00+03:00`).getUTCDay();
        branchId =
          doctor[0]!.branchId ??
          shifts.find((s) => s.memberId === doctor[0]!.id && s.wd === wd)?.branchId ??
          branchRows[0]?.id;
      }
      if (!branchId) {
        fail("unknown_branch");
        continue;
      }

      try {
        await db.transaction(async (sp) =>
          bookAppointment(sp as unknown as TenantTx, actor, {
            branchId: branchId!,
            patientId: patient.id,
            serviceId: serviceId[0]!,
            practitionerId: doctor[0]!.id,
            startsAt,
            receptionNote: get(r, "note").slice(0, 500) || null,
          }),
        );
        booked++;
      } catch (e) {
        if (e instanceof BookingError) fail(e.code);
        else throw e;
      }
    }
  };

  if (opts.dryRun) {
    // The same steps, then everything undone: the check shows exactly what the import will do.
    await tx
      .transaction(async (outer) => {
        await work(outer as unknown as TenantTx);
        throw ROLLBACK;
      })
      .catch((e) => {
        if (e !== ROLLBACK) throw e;
      });
  } else {
    await work(tx);
    // Counts only: no names or numbers in the log.
    await audit(tx, {
      actorUserId: actor.userId,
      action: "appointments.import",
      entityType: "appointment",
      entityId: null,
      metadata: { booked, skipped: problems.length },
    });
  }
  return { booked, problems, missingColumns: [], total: body.length };
}
