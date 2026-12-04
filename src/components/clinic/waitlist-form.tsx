"use client";

import { useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { addToWaitlistAction } from "@/app/actions/clinic";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/components/ui/toast";
import { addDaysTo, todayRiyadh } from "./time";
import { FormError } from "./form-message";
import { useAction } from "./use-action";

export interface WaitlistPick {
  id: string;
  nameAr: string;
  nameEn: string | null;
}
export const WAIT_TIME_PREFS = ["any", "morning", "evening"] as const;

/**
 * Add a patient to the waiting list: the service, the doctor (or any), from / until which day
 * and the time of day. Used in the booking window ("No time suits?") and on the waiting-list page.
 */
export function WaitlistForm({
  branchId,
  patient,
  services,
  doctors,
  defaults,
  onDone,
  onCancel,
}: {
  branchId: string;
  patient: { id: string; nameAr: string; nameEn: string | null };
  services: WaitlistPick[];
  doctors: WaitlistPick[];
  defaults?: { serviceId?: string; doctorId?: string; day?: string };
  onDone: () => void;
  onCancel: () => void;
}) {
  const t = useTranslations("waitlist");
  const tc = useTranslations("common");
  const locale = useLocale();
  const toast = useToast();
  const name = (o: { nameAr: string; nameEn: string | null }) =>
    locale === "en" && o.nameEn ? o.nameEn : o.nameAr;
  const today = todayRiyadh();
  const start = defaults?.day && defaults.day > today ? defaults.day : today;
  const [serviceId, setServiceId] = useState(defaults?.serviceId ?? services[0]?.id ?? "");
  const [doctorId, setDoctorId] = useState(defaults?.doctorId ?? "");
  const [fromDay, setFromDay] = useState(start);
  const [toDay, setToDay] = useState(addDaysTo(start, 14));
  const [timePref, setTimePref] = useState<(typeof WAIT_TIME_PREFS)[number]>("any");
  const [note, setNote] = useState("");
  const { run, pending, error } = useAction();

  return (
    <form
      className="flex flex-col gap-3"
      data-testid="waitlist-form"
      onSubmit={(e) => {
        e.preventDefault();
        run(
          () =>
            addToWaitlistAction({
              branchId,
              patientId: patient.id,
              serviceId,
              practitionerId: doctorId || null,
              fromDay,
              toDay,
              timePref,
              note: note || null,
            }),
          () => {
            toast(t("addedOk", { name: name(patient) }));
            onDone();
          },
        );
      }}
    >
      <p className="text-muted-foreground text-sm">{t("formHint")}</p>
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="wl-service">{tc("service")}</Label>
          <Select
            id="wl-service"
            value={serviceId}
            onChange={(e) => setServiceId(e.target.value)}
            data-testid="waitlist-service"
          >
            {services.map((s) => (
              <option key={s.id} value={s.id}>
                {name(s)}
              </option>
            ))}
          </Select>
        </div>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="wl-doctor">{tc("doctor")}</Label>
          <Select
            id="wl-doctor"
            value={doctorId}
            onChange={(e) => setDoctorId(e.target.value)}
            data-testid="waitlist-doctor"
          >
            <option value="">{t("anyDoctor")}</option>
            {doctors.map((d) => (
              <option key={d.id} value={d.id}>
                {name(d)}
              </option>
            ))}
          </Select>
        </div>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="wl-from">{t("from")}</Label>
          <Input
            id="wl-from"
            type="date"
            dir="ltr"
            min={today}
            value={fromDay}
            onChange={(e) => {
              setFromDay(e.target.value);
              if (toDay < e.target.value) setToDay(e.target.value);
            }}
            data-testid="waitlist-from"
          />
        </div>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="wl-to">{t("until")}</Label>
          <Input
            id="wl-to"
            type="date"
            dir="ltr"
            min={fromDay}
            max={addDaysTo(today, 60)}
            value={toDay}
            onChange={(e) => setToDay(e.target.value)}
            data-testid="waitlist-to"
          />
        </div>
      </div>
      <fieldset className="flex flex-col gap-1.5">
        <legend className="mb-1.5 text-sm font-medium">{t("timeOfDay")}</legend>
        <div className="grid grid-cols-3 gap-2">
          {WAIT_TIME_PREFS.map((p) => (
            <label
              key={p}
              className="border-input has-[:checked]:border-brand has-[:checked]:bg-brand/10 flex h-10 cursor-pointer items-center justify-center gap-2 rounded-lg border px-2 text-sm"
            >
              <input
                type="radio"
                name="wl-time"
                className="sr-only"
                checked={timePref === p}
                onChange={() => setTimePref(p)}
                data-testid={`waitlist-time-${p}`}
              />
              {t(`time_${p}`)}
            </label>
          ))}
        </div>
      </fieldset>
      <div className="flex flex-col gap-1.5">
        <Label htmlFor="wl-note">
          {t("note")} ({tc("optional")})
        </Label>
        <Textarea
          id="wl-note"
          className="min-h-14"
          maxLength={300}
          value={note}
          onChange={(e) => setNote(e.target.value)}
        />
      </div>
      <FormError message={error} />
      <div className="flex justify-end gap-2">
        <Button type="button" variant="outline" onClick={onCancel}>
          {tc("cancel")}
        </Button>
        <Button type="submit" loading={pending} disabled={!serviceId} data-testid="waitlist-save">
          {t("add")}
        </Button>
      </div>
    </form>
  );
}
