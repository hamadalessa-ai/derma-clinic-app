/**
 * The checkout sum, in one place for the screen (live preview) and the server (the amount that
 * counts): invoice lines → membership discount → reception's discount → VAT.
 *  - "none":     no VAT shown.
 *  - "included": prices already include VAT; the part that is VAT is shown, the total stays.
 *  - "added":    VAT is added on top of the discounted amount.
 * All amounts in halalas (1 SAR = 100).
 */
export type VatMode = "none" | "included" | "added";
export type ManualDiscount =
  { kind: "amount"; halalas: number } | { kind: "percent"; percent: number };

export interface Totals {
  gross: number;
  membershipDiscount: number;
  manualDiscount: number;
  /** After both discounts, before VAT is added. */
  subtotal: number;
  vat: number;
  /** What the patient pays. */
  due: number;
}

export function totals(input: {
  gross: number;
  membershipDiscount: number;
  manual?: ManualDiscount | null;
  vatMode: VatMode;
  vatPercent: number;
}): Totals {
  const base = Math.max(0, input.gross - input.membershipDiscount);
  const m = input.manual;
  const wanted = !m
    ? 0
    : m.kind === "amount"
      ? Math.round(m.halalas)
      : Math.round((base * m.percent) / 100);
  const manualDiscount = Math.min(base, Math.max(0, wanted));
  const subtotal = base - manualDiscount;
  const p = Math.max(0, input.vatPercent);
  const vat =
    input.vatMode === "added"
      ? Math.round((subtotal * p) / 100)
      : input.vatMode === "included"
        ? Math.round((subtotal * p) / (100 + p))
        : 0;
  return {
    gross: input.gross,
    membershipDiscount: input.membershipDiscount,
    manualDiscount,
    subtotal,
    vat,
    due: input.vatMode === "added" ? subtotal + vat : subtotal,
  };
}

/** The manual discount is more than what is left to pay (the server refuses it). */
export function discountTooBig(
  input: { gross: number; membershipDiscount: number },
  manual: ManualDiscount,
) {
  const base = Math.max(0, input.gross - input.membershipDiscount);
  return manual.kind === "amount" ? manual.halalas > base : manual.percent > 100;
}
