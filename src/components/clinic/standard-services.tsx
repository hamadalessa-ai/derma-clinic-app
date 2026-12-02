"use client";

import { useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { ListChecks } from "lucide-react";
import { addStandardServicesAction } from "@/app/actions/clinic";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import type { CatalogDepartment } from "@/lib/setup/catalog";
import { FormError } from "./form-message";
import { useAction } from "./use-action";

type Pick = { on: boolean; price: string; minutes: string };

/** Clinic settings → Services → "From the standard list": tick, set price and minutes, add. */
export function StandardServices({
  catalog,
  onAdded,
}: {
  catalog: CatalogDepartment[];
  onAdded: (count: number) => void;
}) {
  const t = useTranslations("setup");
  const ar = useLocale() === "ar";
  const L = (a: string, e: string) => (ar ? a : e);
  const [open, setOpen] = useState(false);
  const { run, pending, error } = useAction();
  const fresh = () =>
    Object.fromEntries(
      catalog.flatMap((d) =>
        d.services.map((s) => [
          s.code,
          { on: false, price: String(s.priceSar), minutes: String(s.minutes) },
        ]),
      ),
    ) as Record<string, Pick>;
  const [picks, setPicks] = useState<Record<string, Pick>>(fresh);
  const chosen = Object.entries(picks).filter(([, p]) => p.on);
  const set = (code: string, patch: Partial<Pick>) =>
    setPicks((all) => ({ ...all, [code]: { ...all[code]!, ...patch } }));
  if (!catalog.length) return null;

  return (
    <>
      <Button
        variant="outline"
        onClick={() => {
          setPicks(fresh());
          setOpen(true);
        }}
        data-testid="standard-services"
      >
        <ListChecks />
        {t("fromStandard")}
      </Button>
      <Dialog
        open={open}
        onClose={() => setOpen(false)}
        title={t("fromStandardTitle")}
        closeLabel={t("stdClose")}
      >
        <p className="text-muted-foreground text-sm">{t("fromStandardHint")}</p>
        <div className="flex flex-col gap-4" data-testid="standard-list">
          {catalog.map((d) => (
            <section key={d.code} className="flex flex-col gap-1">
              <h3 className="text-muted-foreground text-sm font-semibold">
                {L(d.nameAr, d.nameEn)}
              </h3>
              <ul className="divide-y rounded-xl border">
                {d.services.map((s) => {
                  const p = picks[s.code]!;
                  return (
                    <li key={s.code} className="flex flex-wrap items-center gap-3 px-3 py-2">
                      <label className="flex min-w-0 flex-1 items-center gap-2 text-sm">
                        <input
                          type="checkbox"
                          className="accent-brand size-4"
                          checked={p.on}
                          onChange={(e) => set(s.code, { on: e.target.checked })}
                          data-testid={`std-${s.code}`}
                        />
                        <span className="truncate">{L(s.nameAr, s.nameEn)}</span>
                      </label>
                      {p.on && (
                        <span className="flex items-center gap-2">
                          <Input
                            type="number"
                            inputMode="decimal"
                            min={0}
                            value={p.price}
                            onChange={(e) => set(s.code, { price: e.target.value })}
                            className="h-9 w-24"
                            aria-label={t("stdPriceLabel")}
                          />
                          <span className="text-muted-foreground text-xs">{t("stdSar")}</span>
                          <Input
                            type="number"
                            inputMode="numeric"
                            min={5}
                            step={5}
                            value={p.minutes}
                            onChange={(e) => set(s.code, { minutes: e.target.value })}
                            className="h-9 w-20"
                            aria-label={t("stdMinutesLabel")}
                          />
                          <span className="text-muted-foreground text-xs">{t("stdMin")}</span>
                        </span>
                      )}
                    </li>
                  );
                })}
              </ul>
            </section>
          ))}
        </div>
        <FormError message={error} />
        <div className="bg-card sticky bottom-0 flex items-center justify-between gap-3 pt-2">
          <span className="text-muted-foreground text-sm">
            {t("chosenCount", { count: chosen.length })}
          </span>
          <Button
            disabled={!chosen.length}
            loading={pending}
            data-testid="standard-add"
            onClick={() =>
              run(
                () =>
                  addStandardServicesAction({
                    picks: chosen.map(([code, p]) => ({
                      code,
                      priceSar: Number(p.price) || 0,
                      durationMinutes: Math.max(5, Math.round(Number(p.minutes) || 30)),
                    })),
                  }),
                (r) => {
                  setOpen(false);
                  onAdded(r.added);
                },
              )
            }
          >
            {chosen.length ? t("addChosen", { count: chosen.length }) : t("fromStandard")}
          </Button>
        </div>
      </Dialog>
    </>
  );
}
