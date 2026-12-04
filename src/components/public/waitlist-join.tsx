"use client";

import { useState, useTransition } from "react";
import { useTranslations } from "next-intl";
import { BellRing, CheckCircle2 } from "lucide-react";
import {
  joinWaitlistAction,
  requestPhoneCodeAction,
  verifyBookingPhoneAction,
} from "@/app/actions/patient";
import { FormError } from "@/components/clinic/form-message";
import { addDaysTo } from "@/components/clinic/time";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Notice } from "@/components/ui/notice";
import type { BookingIdentity } from "./online-booking-flow";

const RANGES = [7, 14, 30] as const;
const TIMES = ["any", "morning", "evening"] as const;

/**
 * "None of these times suit you? Tell me when a time opens": the patient joins the waiting list
 * for this service (and doctor, or any) from the chosen day, with the same mobile check as booking.
 * When a matching time frees up, the clinic sends a WhatsApp message with a booking link.
 */
export function WaitlistJoin({
  branchId,
  serviceId,
  practitionerId,
  fromDay,
  identity,
  onVerified,
  onCancel,
}: {
  branchId: string;
  serviceId: string;
  practitionerId: string | null;
  fromDay: string;
  identity: BookingIdentity | null;
  onVerified: (id: BookingIdentity) => void;
  onCancel: () => void;
}) {
  const t = useTranslations("book");
  const te = useTranslations("errors");
  const errorText = (code: string) => (te.has(code) ? te(code) : te("unexpected"));
  const [range, setRange] = useState<(typeof RANGES)[number]>(14);
  const [time, setTime] = useState<(typeof TIMES)[number]>("any");
  const [fullName, setFullName] = useState(identity?.known?.fullName ?? "");
  const [gender, setGender] = useState<string>(identity?.known?.gender ?? "");
  const [phoneInput, setPhoneInput] = useState("");
  const [optIn, setOptIn] = useState(false);
  const [codeStage, setCodeStage] = useState<{ demoCode: string | null } | null>(null);
  const [code, setCode] = useState("");
  const [done, setDone] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();

  const join = async (phone: string) => {
    const r = await joinWaitlistAction({
      branchId,
      serviceId,
      practitionerId,
      fromDay,
      toDay: addDaysTo(fromDay, range),
      timePref: time,
      fullName,
      phone,
      patientGender: gender as "male" | "female",
      whatsappOptIn: true,
    });
    if (!r.ok) return setError(errorText(r.error));
    setDone(true);
  };

  const submit = () => {
    setError(null);
    start(async () => {
      if (identity) return join(identity.phone);
      if (!codeStage) {
        const r = await requestPhoneCodeAction({ phone: phoneInput });
        if (!r.ok) return setError(errorText(r.error));
        setCodeStage({ demoCode: r.data.demoCode });
        return;
      }
      const r = await verifyBookingPhoneAction({ phone: phoneInput, code });
      if (!r.ok) return setError(errorText(r.error));
      onVerified(r.data);
      setCodeStage(null);
      await join(r.data.phone);
    });
  };

  if (done) {
    return (
      <Notice tone="success" className="flex items-start gap-2" data-testid="waitlist-joined">
        <CheckCircle2 className="mt-0.5 size-4 shrink-0" />
        <span>{t("waitlistJoined")}</span>
      </Notice>
    );
  }

  return (
    <form
      className="bg-muted/40 flex flex-col gap-3 rounded-xl border p-4"
      data-testid="waitlist-join"
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
    >
      <p className="flex items-center gap-2 font-medium">
        <BellRing className="text-brand-strong size-4" />
        {t("waitlistTitle")}
      </p>
      <p className="text-muted-foreground text-sm">{t("waitlistHint")}</p>
      <fieldset className="flex flex-col gap-1.5">
        <legend className="mb-1.5 text-sm font-medium">{t("waitlistWithin")}</legend>
        <div className="grid grid-cols-3 gap-2">
          {RANGES.map((n) => (
            <Pick key={n} name="wl-range" on={range === n} onPick={() => setRange(n)}>
              {t(`waitlistRange${n}`)}
            </Pick>
          ))}
        </div>
      </fieldset>
      <fieldset className="flex flex-col gap-1.5">
        <legend className="mb-1.5 text-sm font-medium">{t("waitlistTime")}</legend>
        <div className="grid grid-cols-3 gap-2">
          {TIMES.map((p) => (
            <Pick key={p} name="wl-time" on={time === p} onPick={() => setTime(p)}>
              {t(`waitlistTime_${p}`)}
            </Pick>
          ))}
        </div>
      </fieldset>
      <div className="flex flex-col gap-1.5">
        <Label htmlFor="wl-name">{t("fullName")}</Label>
        <Input
          id="wl-name"
          required
          minLength={3}
          maxLength={80}
          autoComplete="name"
          value={fullName}
          onChange={(e) => setFullName(e.target.value)}
        />
      </div>
      <fieldset className="flex flex-col gap-1.5">
        <legend className="mb-1.5 text-sm font-medium">{t("yourGender")}</legend>
        <div className="grid grid-cols-2 gap-2">
          {(["female", "male"] as const).map((g) => (
            <Pick key={g} name="wl-gender" on={gender === g} onPick={() => setGender(g)} required>
              {t(g)}
            </Pick>
          ))}
        </div>
      </fieldset>
      {identity ? (
        <p className="text-muted-foreground text-sm">
          {t("verifiedMobile")}{" "}
          <span dir="ltr" className="font-mono">
            {identity.phone}
          </span>
        </p>
      ) : (
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="wl-phone">{t("mobile")}</Label>
          <Input
            id="wl-phone"
            required
            inputMode="tel"
            autoComplete="tel"
            dir="ltr"
            placeholder={t("mobileHint")}
            value={phoneInput}
            disabled={!!codeStage}
            onChange={(e) => setPhoneInput(e.target.value)}
          />
        </div>
      )}
      <label className="flex items-start gap-2 text-sm">
        <input
          type="checkbox"
          required
          className="accent-brand mt-0.5 size-4 shrink-0"
          checked={optIn}
          onChange={(e) => setOptIn(e.target.checked)}
          data-testid="waitlist-opt-in"
        />
        {t("waitlistOptIn")}
      </label>
      {!identity && codeStage && (
        <div className="flex flex-col gap-1.5">
          <p className="text-sm">{t("codeSent")}</p>
          {codeStage.demoCode && (
            <Notice tone="info" data-testid="waitlist-demo-code">
              {t("demoCode", { code: codeStage.demoCode })}
            </Notice>
          )}
          <Label htmlFor="wl-code">{t("code")}</Label>
          <Input
            id="wl-code"
            required
            inputMode="numeric"
            autoComplete="one-time-code"
            dir="ltr"
            maxLength={6}
            pattern="[0-9٠-٩]{6}"
            className="font-mono tracking-[0.3em]"
            value={code}
            onChange={(e) => setCode(e.target.value)}
            autoFocus
          />
        </div>
      )}
      <FormError message={error} />
      <div className="flex flex-wrap justify-end gap-2">
        <Button type="button" variant="ghost" onClick={onCancel}>
          {t("waitlistCancel")}
        </Button>
        <Button type="submit" loading={pending} data-testid="waitlist-join-submit">
          {identity || codeStage ? t("waitlistJoin") : t("sendCode")}
        </Button>
      </div>
    </form>
  );
}

function Pick({
  name,
  on,
  onPick,
  required,
  children,
}: {
  name: string;
  on: boolean;
  onPick: () => void;
  required?: boolean;
  children: React.ReactNode;
}) {
  return (
    <label className="border-input has-[:checked]:border-brand has-[:checked]:bg-brand/10 bg-card flex h-10 cursor-pointer items-center justify-center rounded-lg border px-2 text-center text-sm">
      <input
        type="radio"
        name={name}
        className="sr-only"
        checked={on}
        required={required}
        onChange={onPick}
      />
      {children}
    </label>
  );
}
