"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useLocale, useTranslations } from "next-intl";
import { CalendarPlus, Clock, Hourglass, Plus, Search, Send, Trash2 } from "lucide-react";
import { removeFromWaitlistAction, searchPatientsAction } from "@/app/actions/clinic";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { EmptyState } from "@/components/ui/empty-state";
import { Input } from "@/components/ui/input";
import { useToast } from "@/components/ui/toast";
import type { Locale } from "@/i18n/config";
import { formatGregorian } from "@/lib/format";
import { BookingDialog, type ServiceOption } from "./booking-dialog";
import { ContactButtons } from "./contact-buttons";
import { FormError } from "./form-message";
import { todayRiyadh } from "./time";
import { useAction } from "./use-action";
import { WaitlistForm, type WaitlistPick } from "./waitlist-form";

type Patient = {
  id: string;
  fileNumber: string;
  nameAr: string;
  nameEn: string | null;
  phone: string;
};

export interface WaitlistBoardRow {
  id: string;
  branchId: string;
  branchName: string;
  patient: { id: string; nameAr: string; nameEn: string | null; phone: string; file: string };
  patientName: string;
  serviceId: string;
  serviceName: string;
  practitionerId: string | null;
  doctorName: string | null;
  fromDay: string;
  toDay: string;
  timePref: "any" | "morning" | "evening";
  note: string | null;
  source: string;
  offers: number;
  lastOfferedAt: string | null;
  createdAt: string;
}

/** The waiting list: one card per waiting patient (in the order they joined) + "Add". */
export function WaitlistBoard({
  branchId,
  rows,
  services,
  doctors,
  canWhatsApp,
}: {
  branchId: string | null;
  rows: WaitlistBoardRow[];
  services: ServiceOption[];
  doctors: WaitlistPick[];
  canWhatsApp: boolean;
}) {
  const t = useTranslations("waitlist");
  const locale = useLocale() as Locale;
  const router = useRouter();
  const toast = useToast();
  const [adding, setAdding] = useState(false);
  const [booking, setBooking] = useState<WaitlistBoardRow | null>(null);
  const remove = useAction();
  const day = (d: string) => formatGregorian(new Date(`${d}T12:00:00+03:00`), locale, "medium");

  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-center justify-between gap-2">
        <p className="text-muted-foreground text-sm" data-testid="waitlist-count">
          {t("count", { count: rows.length })}
        </p>
        {branchId && (
          <Button onClick={() => setAdding(true)} data-testid="waitlist-add">
            <Plus />
            {t("add")}
          </Button>
        )}
      </div>
      <FormError message={remove.error} />

      {rows.length === 0 ? (
        <EmptyState icon={<Hourglass />} title={t("emptyTitle")} hint={t("emptyHint")} />
      ) : (
        <ul className="flex flex-col gap-2">
          {rows.map((r, i) => (
            <li
              key={r.id}
              className="bg-card shadow-card flex flex-col gap-2 rounded-xl border p-4 sm:flex-row sm:items-center sm:justify-between"
              data-testid="waitlist-entry"
            >
              <div className="flex min-w-0 flex-col gap-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-muted-foreground font-mono text-xs">#{i + 1}</span>
                  <Link
                    href={`/patients/${r.patient.id}`}
                    className="font-medium underline-offset-2 hover:underline"
                  >
                    {r.patientName}
                  </Link>
                  <span className="text-muted-foreground font-mono text-xs" dir="ltr">
                    {r.patient.file}
                  </span>
                  {r.source === "online" && <Badge variant="secondary">{t("online")}</Badge>}
                </div>
                <p className="text-sm">
                  {r.serviceName} · {r.doctorName ?? t("anyDoctor")}
                </p>
                <p className="text-muted-foreground flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
                  <span className="inline-flex items-center gap-1">
                    <CalendarPlus className="size-3.5" />
                    {t("range", { from: day(r.fromDay), to: day(r.toDay) })}
                  </span>
                  <span className="inline-flex items-center gap-1">
                    <Clock className="size-3.5" />
                    {t(`time_${r.timePref}`)}
                  </span>
                  <span>{t("since", { date: day(r.createdAt.slice(0, 10)) })}</span>
                  {r.offers > 0 && (
                    <span className="inline-flex items-center gap-1" data-testid="waitlist-offered">
                      <Send className="size-3.5" />
                      {t("offered", { count: r.offers })}
                    </span>
                  )}
                </p>
                {r.note && <p className="text-muted-foreground text-xs">{r.note}</p>}
              </div>
              <div className="flex shrink-0 items-center gap-1.5">
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => setBooking(r)}
                  data-testid="waitlist-book"
                >
                  {t("book")}
                </Button>
                <ContactButtons
                  patientId={r.patient.id}
                  phone={r.patient.phone}
                  whatsapp={canWhatsApp}
                />
                <Button
                  size="icon"
                  variant="ghost"
                  aria-label={t("remove")}
                  title={t("remove")}
                  disabled={remove.pending}
                  data-testid="waitlist-remove"
                  onClick={() => {
                    if (!window.confirm(t("removeConfirm", { name: r.patientName }))) return;
                    remove.run(
                      () => removeFromWaitlistAction({ id: r.id }),
                      () => toast(t("removedOk")),
                    );
                  }}
                >
                  <Trash2 />
                </Button>
              </div>
            </li>
          ))}
        </ul>
      )}

      {adding && branchId && (
        <AddDialog
          branchId={branchId}
          services={services}
          doctors={doctors}
          onClose={() => {
            setAdding(false);
            router.refresh();
          }}
        />
      )}
      {booking && (
        <BookingDialog
          open
          onClose={() => {
            setBooking(null);
            router.refresh();
          }}
          branchId={booking.branchId}
          services={services}
          doctors={doctors}
          defaults={{
            day: booking.fromDay > todayRiyadh() ? booking.fromDay : todayRiyadh(),
            serviceId: booking.serviceId,
            doctorId: booking.practitionerId ?? undefined,
            patient: {
              id: booking.patient.id,
              fileNumber: booking.patient.file,
              nameAr: booking.patient.nameAr,
              nameEn: booking.patient.nameEn,
              phone: booking.patient.phone,
            },
          }}
        />
      )}
    </div>
  );
}

/** "Add to the waiting list": find the patient, then the form. */
function AddDialog({
  branchId,
  services,
  doctors,
  onClose,
}: {
  branchId: string;
  services: WaitlistPick[];
  doctors: WaitlistPick[];
  onClose: () => void;
}) {
  const t = useTranslations("waitlist");
  const tcal = useTranslations("calendar");
  const tc = useTranslations("common");
  const locale = useLocale();
  const name = (o: { nameAr: string; nameEn: string | null }) =>
    locale === "en" && o.nameEn ? o.nameEn : o.nameAr;
  const [patient, setPatient] = useState<Patient | null>(null);
  const [query, setQuery] = useState("");
  const [hits, setHits] = useState<Patient[]>([]);

  useEffect(() => {
    if (patient) return;
    const id = setTimeout(async () => {
      const r = await searchPatientsAction(query);
      if (r.ok) setHits(r.data);
    }, 250);
    return () => clearTimeout(id);
  }, [query, patient]);

  return (
    <Dialog open onClose={onClose} title={t("addTitle")} closeLabel={tc("close")}>
      {patient ? (
        <>
          <div
            className="bg-muted flex items-center justify-between rounded-lg px-3 py-2 text-sm"
            data-testid="waitlist-patient"
          >
            <span className="font-medium">{name(patient)}</span>
            <Button variant="ghost" size="sm" onClick={() => setPatient(null)}>
              {tcal("change")}
            </Button>
          </div>
          <WaitlistForm
            branchId={branchId}
            patient={patient}
            services={services}
            doctors={doctors}
            onDone={onClose}
            onCancel={onClose}
          />
        </>
      ) : (
        <div className="flex flex-col gap-2">
          <div className="relative">
            <Search className="text-muted-foreground pointer-events-none absolute start-3 top-3 size-4" />
            <Input
              className="ps-9"
              placeholder={tcal("searchPatient")}
              aria-label={tcal("searchPatient")}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              autoComplete="off"
              autoFocus
              data-testid="waitlist-search"
            />
          </div>
          <ul className="max-h-60 overflow-y-auto rounded-lg border" role="listbox">
            {hits.map((h) => (
              <li key={h.id}>
                <button
                  type="button"
                  role="option"
                  aria-selected={false}
                  className="hover:bg-muted flex w-full justify-between gap-2 px-3 py-2 text-start text-sm"
                  onClick={() => setPatient(h)}
                  data-testid="waitlist-hit"
                >
                  <span className="font-medium">{name(h)}</span>
                  <span className="text-muted-foreground font-mono text-xs" dir="ltr">
                    {h.fileNumber} · {h.phone}
                  </span>
                </button>
              </li>
            ))}
            {hits.length === 0 && (
              <li className="text-muted-foreground px-3 py-2 text-sm">{tcal("noResults")}</li>
            )}
          </ul>
        </div>
      )}
    </Dialog>
  );
}
