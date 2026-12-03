"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { CalendarPlus, Check, MessageCircle } from "lucide-react";
import { bookAction, checkOutAction, sendVisitInstructionsAction } from "@/app/actions/clinic";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
import { FormError, FormSuccess } from "./form-message";
import { useAction } from "./use-action";
import { discountTooBig, totals, type ManualDiscount, type VatMode } from "@/lib/visits/money";

/**
 * Payment: an optional discount (amount or %, with a reason), the amount paid (follows the total
 * until edited), method, the clinic system's invoice number. The total shown is a preview; the
 * server works it out again from the visit and the clinic's VAT setting.
 */
export function PaymentForm({
  appointmentId,
  grossHalalas,
  membershipDiscountHalalas,
  vatMode,
  vatPercent,
  offerSend = false,
}: {
  appointmentId: string;
  grossHalalas: number;
  membershipDiscountHalalas: number;
  vatMode: VatMode;
  vatPercent: number;
  /** The care instructions haven't been sent yet: "Complete checkout" also sends them (ticked). */
  offerSend?: boolean;
}) {
  const t = useTranslations("checkout");
  const tv = useTranslations("visit");
  const router = useRouter();
  const act = useAction();
  const [showDiscount, setShowDiscount] = useState(false);
  const [discountKind, setDiscountKind] = useState<"amount" | "percent">("amount");
  const [discountValue, setDiscountValue] = useState("");
  const [reason, setReason] = useState("");
  const discountNumber = Number(discountValue.replace(",", "."));
  const manual: ManualDiscount | null =
    showDiscount && Number.isFinite(discountNumber) && discountNumber > 0
      ? discountKind === "amount"
        ? { kind: "amount", halalas: Math.round(discountNumber * 100) }
        : { kind: "percent", percent: discountNumber }
      : null;
  const base = { gross: grossHalalas, membershipDiscount: membershipDiscountHalalas };
  const tooBig = !!manual && discountTooBig(base, manual);
  const sum = totals({ ...base, manual: tooBig ? null : manual, vatMode, vatPercent });
  const dueHalalas = sum.due;

  const [paidEdited, setPaidEdited] = useState<string | null>(null);
  const paid = paidEdited ?? (dueHalalas / 100).toFixed(2);
  const [method, setMethod] = useState<"" | "cash" | "card" | "transfer">(
    grossHalalas > 0 ? "card" : "",
  );
  const [invoice, setInvoice] = useState("");
  const [note, setNote] = useState("");
  const [send, setSend] = useState(offerSend);
  const amount = Number(paid.replace(",", "."));
  const reasonMissing = !!manual && reason.trim().length < 2;
  const valid =
    Number.isFinite(amount) &&
    amount >= 0 &&
    (amount === 0 || method !== "") &&
    !tooBig &&
    !reasonMissing;
  const sarText = (h: number) => (h / 100).toFixed(2);

  return (
    <form
      className="flex flex-col gap-4"
      data-testid="payment-form"
      onSubmit={(e) => {
        e.preventDefault();
        if (!valid) return;
        act.run(
          async () => {
            const r = await checkOutAction({
              appointmentId,
              paidSar: amount,
              method: amount > 0 && method ? method : null,
              invoiceNumber: invoice || null,
              note: note || null,
              discount: manual
                ? manual.kind === "amount"
                  ? { kind: "amount", sar: manual.halalas / 100 }
                  : { kind: "percent", percent: manual.percent }
                : null,
              discountReason: manual ? reason : null,
            });
            // The checkout is recorded either way; a send that can't go out shows on the
            // instructions card, which still has its own "Send on WhatsApp".
            if (r.ok && send) await sendVisitInstructionsAction(appointmentId).catch(() => null);
            return r;
          },
          () => router.refresh(),
        );
      }}
    >
      {grossHalalas - membershipDiscountHalalas > 0 &&
        (showDiscount ? (
          <div
            className="flex flex-col gap-2 rounded-lg border p-3"
            data-testid="checkout-discount-form"
          >
            <div className="flex flex-wrap items-end gap-2">
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="co-discount">{t("discount")}</Label>
                <div className="flex gap-2">
                  <Input
                    id="co-discount"
                    inputMode="decimal"
                    dir="ltr"
                    className="w-28"
                    value={discountValue}
                    onChange={(e) => {
                      setDiscountValue(e.target.value);
                      setPaidEdited(null);
                    }}
                    data-testid="checkout-discount-value"
                  />
                  <Select
                    value={discountKind}
                    onChange={(e) => {
                      setDiscountKind(e.target.value as "amount" | "percent");
                      setPaidEdited(null);
                    }}
                    aria-label={t("discountKind")}
                    className="w-24"
                    data-testid="checkout-discount-kind"
                  >
                    <option value="amount">{tv("sar")}</option>
                    <option value="percent">%</option>
                  </Select>
                </div>
              </div>
              <div className="flex min-w-48 flex-1 flex-col gap-1.5">
                <Label htmlFor="co-reason">{t("discountReason")}</Label>
                <Input
                  id="co-reason"
                  maxLength={200}
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                  placeholder={t("discountReasonHint")}
                  data-testid="checkout-discount-reason"
                />
              </div>
            </div>
            {tooBig && <p className="text-danger-foreground text-[13px]">{t("discountTooBig")}</p>}
            {reasonMissing && !tooBig && (
              <p className="text-muted-foreground text-[13px]">{t("discountReasonNeeded")}</p>
            )}
          </div>
        ) : (
          <button
            type="button"
            className="text-brand-strong self-start text-sm font-medium underline"
            onClick={() => setShowDiscount(true)}
            data-testid="checkout-add-discount"
          >
            {t("addDiscount")}
          </button>
        ))}

      {(sum.manualDiscount > 0 || vatMode !== "none") && (
        <dl
          className="grid grid-cols-[1fr_auto] gap-x-4 gap-y-1 text-sm"
          data-testid="checkout-preview"
        >
          {sum.manualDiscount > 0 && (
            <>
              <dt className="text-muted-foreground">{t("discount")}</dt>
              <dd dir="ltr" className="tabular-nums">
                −{sarText(sum.manualDiscount)}
              </dd>
            </>
          )}
          {vatMode === "added" && (
            <>
              <dt className="text-muted-foreground">{t("vatAdded", { percent: vatPercent })}</dt>
              <dd dir="ltr" className="tabular-nums">
                +{sarText(sum.vat)}
              </dd>
            </>
          )}
          <dt className="font-semibold">{t("toPay")}</dt>
          <dd dir="ltr" className="font-semibold tabular-nums" data-testid="checkout-to-pay">
            {sarText(sum.due)} {tv("sar")}
          </dd>
          {vatMode === "included" && (
            <>
              <dt className="text-muted-foreground text-xs">
                {t("vatIncluded", { percent: vatPercent })}
              </dt>
              <dd dir="ltr" className="text-muted-foreground text-xs tabular-nums">
                {sarText(sum.vat)}
              </dd>
            </>
          )}
        </dl>
      )}

      <div className="grid gap-3 sm:grid-cols-2">
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="co-paid">{t("paid")}</Label>
          <Input
            id="co-paid"
            inputMode="decimal"
            dir="ltr"
            value={paid}
            onChange={(e) => setPaidEdited(e.target.value)}
            data-testid="checkout-paid"
          />
        </div>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="co-method">{t("method")}</Label>
          <Select
            id="co-method"
            value={method}
            onChange={(e) => setMethod(e.target.value as typeof method)}
            data-testid="checkout-method"
          >
            <option value="">{t("noPayment")}</option>
            <option value="card">{t("methods.card")}</option>
            <option value="cash">{t("methods.cash")}</option>
            <option value="transfer">{t("methods.transfer")}</option>
          </Select>
        </div>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="co-invoice">{t("invoiceNumber")}</Label>
          <Input
            id="co-invoice"
            dir="ltr"
            maxLength={60}
            value={invoice}
            onChange={(e) => setInvoice(e.target.value)}
            placeholder="INV-…"
            data-testid="checkout-invoice"
          />
        </div>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="co-note">{t("note")}</Label>
          <Input
            id="co-note"
            maxLength={500}
            value={note}
            onChange={(e) => setNote(e.target.value)}
          />
        </div>
      </div>
      <p className="text-muted-foreground text-[13px]">{t("invoiceHint")}</p>
      {offerSend && (
        <label className="flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            className="accent-brand size-4"
            checked={send}
            onChange={(e) => setSend(e.target.checked)}
            data-testid="checkout-send-instructions"
          />
          <MessageCircle className="text-muted-foreground size-4" />
          {t("alsoSend")}
        </label>
      )}
      <Button
        type="submit"
        className="self-start"
        disabled={!valid}
        loading={act.pending}
        data-testid="checkout-submit"
      >
        {!act.pending && <Check />}
        {t("complete")}
      </Button>
      <FormError message={act.error} />
    </form>
  );
}

/** One suggested plan session: book it at the suggested free time (reception's booking). */
export function BookPlanSession({
  branchId,
  patientId,
  serviceId,
  practitionerId,
  day,
  time,
}: {
  branchId: string;
  patientId: string;
  serviceId: string;
  practitionerId: string;
  day: string;
  time: string;
}) {
  const t = useTranslations("checkout");
  const act = useAction();
  const [done, setDone] = useState(false);
  if (done) return <span className="text-sm font-medium">{t("booked")}</span>;
  return (
    <div className="flex flex-col items-end gap-1">
      <Button
        size="sm"
        variant="outline"
        loading={act.pending}
        data-testid="book-plan-session"
        onClick={() =>
          act.run(
            () => bookAction({ branchId, patientId, serviceId, practitionerId, day, time }),
            () => setDone(true),
          )
        }
      >
        {!act.pending && <CalendarPlus />}
        {t("book")}
      </Button>
      <FormError message={act.error} />
    </div>
  );
}

/** Book every suggested plan session at its suggested time, one after the other. */
export function BookAllPlanSessions({
  sessions,
}: {
  sessions: {
    branchId: string;
    patientId: string;
    serviceId: string;
    practitionerId: string;
    day: string;
    time: string;
  }[];
}) {
  const t = useTranslations("checkout");
  const act = useAction();
  return (
    <div className="flex flex-col items-start gap-1">
      <Button
        size="sm"
        variant="outline"
        loading={act.pending}
        data-testid="book-all-plan"
        onClick={() =>
          act.run(async () => {
            for (const s of sessions) {
              const r = await bookAction(s);
              if (!r.ok) return r;
            }
            return { ok: true as const, data: null };
          })
        }
      >
        {!act.pending && <CalendarPlus />}
        {t("bookAll", { count: sessions.length })}
      </Button>
      <FormError message={act.error} />
    </div>
  );
}

/** Send the patient the WhatsApp link to their instructions (once per visit). */
export function SendInstructions({
  appointmentId,
  sentAt,
}: {
  appointmentId: string;
  sentAt: string | null;
}) {
  const t = useTranslations("checkout");
  const act = useAction();
  const [msg, setMsg] = useState<string | null>(null);
  if (sentAt) return <span className="text-muted-foreground text-sm">{t("sent")}</span>;
  return (
    <div className="flex flex-col gap-2">
      <Button
        variant="outline"
        loading={act.pending}
        data-testid="send-instructions"
        onClick={() =>
          act.run(
            () => sendVisitInstructionsAction(appointmentId),
            (r) =>
              setMsg(
                r.outcome === "skipped"
                  ? t("notSent", { reason: r.reason })
                  : r.outcome === "failed"
                    ? t("sendFailed")
                    : t("sentNow"),
              ),
          )
        }
      >
        {!act.pending && <MessageCircle />}
        {t("send")}
      </Button>
      <FormError message={act.error} />
      <FormSuccess message={msg} inline />
    </div>
  );
}
