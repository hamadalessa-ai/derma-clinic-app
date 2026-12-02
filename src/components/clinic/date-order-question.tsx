"use client";

import { useLocale, useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { Notice } from "@/components/ui/notice";

/**
 * The file's dates could be read both ways (05/03/2027 = 5 March or 3 May?). We never guess:
 * the admin picks, and the file is checked again that way.
 */
export function DateOrderQuestion({
  example,
  onPick,
  pending,
}: {
  example: string;
  onPick: (order: "dmy" | "mdy") => void;
  pending?: boolean;
}) {
  const t = useTranslations("dateOrder");
  const locale = useLocale();
  const m = example.match(/(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})/);
  const label = (day: number, month: number, year: number) =>
    new Intl.DateTimeFormat(locale === "ar" ? "ar-SA-u-ca-gregory-nu-latn" : "en-GB", {
      day: "numeric",
      month: "long",
      year: "numeric",
      timeZone: "UTC",
    }).format(new Date(Date.UTC(year, month - 1, day)));
  const [a, b, y] = m ? [Number(m[1]), Number(m[2]), Number(m[3])] : [0, 0, 0];
  return (
    <Notice tone="warning" className="flex flex-col gap-3" data-testid="date-order-question">
      <span>{t("question", { example })}</span>
      <span className="flex flex-wrap gap-2">
        <Button
          size="sm"
          variant="outline"
          disabled={pending}
          onClick={() => onPick("dmy")}
          data-testid="date-order-dmy"
        >
          {m ? label(a, b, y) : t("dayFirst")}
        </Button>
        <Button
          size="sm"
          variant="outline"
          disabled={pending}
          onClick={() => onPick("mdy")}
          data-testid="date-order-mdy"
        >
          {m ? label(b, a, y) : t("monthFirst")}
        </Button>
      </span>
      <span className="text-xs">{t("why")}</span>
    </Notice>
  );
}
