"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { updateSettingsAction } from "@/app/actions/clinic";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { FormError, FormSuccess } from "./form-message";
import { useAction } from "./use-action";

type Mode = "none" | "included" | "added";

/** Clinic settings → Price list → VAT: none / prices include VAT / VAT added on top, and the rate. */
export function VatSettings({ vat }: { vat: { mode: Mode; percent: number } }) {
  const t = useTranslations("vat");
  const { run, pending, error } = useAction();
  const [mode, setMode] = useState<Mode>(vat.mode);
  const [percent, setPercent] = useState(String(vat.percent));
  const [saved, setSaved] = useState<string | null>(null);
  const p = Number(percent);
  const changed = mode !== vat.mode || p !== vat.percent;
  const valid = Number.isInteger(p) && p >= 0 && p <= 30;
  return (
    <Card data-testid="vat-settings">
      <CardContent className="flex flex-col gap-3 pt-5">
        <div>
          <h2 className="text-base font-semibold">{t("title")}</h2>
          <p className="text-muted-foreground text-sm">{t("hint")}</p>
        </div>
        <div className="flex flex-col gap-2" role="radiogroup" aria-label={t("title")}>
          {(["none", "included", "added"] as Mode[]).map((m) => (
            <label key={m} className="flex items-start gap-2 text-sm">
              <input
                type="radio"
                name="vat-mode"
                className="accent-brand mt-0.5 size-4"
                checked={mode === m}
                onChange={() => setMode(m)}
                data-testid={`vat-${m}`}
              />
              <span className="flex flex-col">
                <span className="font-medium">{t(`mode.${m}`)}</span>
                <span className="text-muted-foreground text-xs">{t(`modeHint.${m}`)}</span>
              </span>
            </label>
          ))}
        </div>
        {mode !== "none" && (
          <div className="flex items-center gap-2">
            <Label htmlFor="vat-percent">{t("rate")}</Label>
            <Input
              id="vat-percent"
              inputMode="numeric"
              dir="ltr"
              className="w-20"
              value={percent}
              onChange={(e) => setPercent(e.target.value)}
            />
            <span className="text-sm">%</span>
          </div>
        )}
        <FormError message={error} />
        <FormSuccess message={saved} />
        <Button
          className="self-start"
          variant="outline"
          disabled={!changed || !valid}
          loading={pending}
          data-testid="vat-save"
          onClick={() =>
            run(
              () => updateSettingsAction({ vatMode: mode, vatPercent: p }),
              () => setSaved(t("saved")),
            )
          }
        >
          {t("save")}
        </Button>
      </CardContent>
    </Card>
  );
}
