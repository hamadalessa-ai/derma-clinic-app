"use client";

import { useState } from "react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { CalendarPlus, Download, FileSpreadsheet } from "lucide-react";
import { appointmentImportAction } from "@/app/actions/clinic";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Notice } from "@/components/ui/notice";
import { APPOINTMENT_TEMPLATE_CSV } from "@/lib/booking/appointment-template";
import { FormError } from "./form-message";
import { useAction } from "./use-action";
import { readCsvFile } from "@/lib/files/read-csv";
import { DateOrderQuestion } from "./date-order-question";

type Result = {
  dateQuestion: { example: string } | null;
  booked: number;
  problems: { line: number; problem: string; name: string }[];
  problemCount: number;
  missingColumns: string[];
  total: number;
};

/** Upload the old system's upcoming bookings → see what will be booked → book them. */
export function AppointmentImport() {
  const t = useTranslations("appointmentImport");
  const tb = useTranslations("errors");
  const check = useAction();
  const run = useAction();
  const [csv, setCsv] = useState<string | null>(null);
  const [fileName, setFileName] = useState("");
  const [result, setResult] = useState<Result | null>(null);
  const [dateOrder, setDateOrder] = useState<"dmy" | "mdy" | undefined>(undefined);
  const [done, setDone] = useState<Result | null>(null);
  const why = (p: string) => (t.has(`problem.${p}`) ? t(`problem.${p}`) : tb.has(p) ? tb(p) : p);

  const downloadTemplate = () => {
    const url = URL.createObjectURL(
      new Blob([APPOINTMENT_TEMPLATE_CSV], { type: "text/csv;charset=utf-8" }),
    );
    const a = document.createElement("a");
    a.href = url;
    a.download = "appointments-template.csv";
    a.click();
    URL.revokeObjectURL(url);
  };

  const problemList = (r: Result) =>
    r.problemCount > 0 ? (
      <div className="flex flex-col gap-1">
        <p>{t("problemsTitle", { n: r.problemCount })}</p>
        <ul
          className="bg-muted max-h-72 overflow-auto rounded-lg p-3 text-xs"
          data-testid="appt-import-problems"
        >
          {r.problems.map((p) => (
            <li key={`${p.line}-${p.problem}`} className="py-0.5">
              {t("line", { line: p.line })} · {p.name || "—"} · {why(p.problem)}
            </li>
          ))}
        </ul>
        <p className="text-muted-foreground text-xs">{t("problemsHint")}</p>
      </div>
    ) : null;

  return (
    <div className="flex flex-col gap-4" data-testid="appointment-import">
      <Card>
        <CardContent className="flex flex-col gap-3 pt-5 text-sm">
          <ol className="flex list-decimal flex-col gap-1 ps-5">
            <li>{t("step1")}</li>
            <li>{t("step2")}</li>
            <li>{t("step3")}</li>
          </ol>
          <p className="text-muted-foreground text-xs">{t("columns")}</p>
          <Button variant="outline" size="sm" className="self-start" onClick={downloadTemplate}>
            <Download />
            {t("template")}
          </Button>
        </CardContent>
      </Card>

      {!done && (
        <Card>
          <CardContent className="flex flex-col gap-3 pt-5">
            <label className="flex cursor-pointer items-center gap-3 rounded-lg border border-dashed p-4 text-sm">
              <FileSpreadsheet className="text-brand-strong size-6" aria-hidden />
              <span className="flex-1">{fileName || t("choose")}</span>
              <input
                type="file"
                accept=".csv,text/csv"
                className="sr-only"
                data-testid="appt-import-file"
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (!f) return;
                  setFileName(f.name);
                  setResult(null);
                  setDateOrder(undefined);
                  readCsvFile(f).then((text) => {
                    setCsv(text);
                    check.run(
                      () => appointmentImportAction({ csv: text, dryRun: true }),
                      (r) => setResult(r),
                    );
                  });
                }}
              />
            </label>
            {check.pending && <p className="text-muted-foreground text-sm">{t("checking")}</p>}
            <FormError message={check.error} />
          </CardContent>
        </Card>
      )}

      {result && !done && (
        <Card>
          <CardContent className="flex flex-col gap-3 pt-5 text-sm" data-testid="appt-import-check">
            {result.dateQuestion ? (
              <DateOrderQuestion
                example={result.dateQuestion.example}
                pending={check.pending}
                onPick={(order) => {
                  setDateOrder(order);
                  if (csv)
                    check.run(
                      () => appointmentImportAction({ csv, dryRun: true, dateOrder: order }),
                      (r) => setResult(r),
                    );
                }}
              />
            ) : result.missingColumns.length > 0 ? (
              <Notice tone="danger">
                {t("missingColumns", {
                  columns: result.missingColumns.map((c) => t(`col.${c}`)).join("، "),
                })}
              </Notice>
            ) : (
              <>
                <p className="font-semibold">
                  {t("summary", { ready: result.booked, total: result.total })}
                </p>
                {problemList(result)}
                <p className="text-muted-foreground text-xs">{t("noMessages")}</p>
                <Button
                  className="self-start"
                  disabled={result.booked === 0}
                  loading={run.pending}
                  onClick={() =>
                    csv &&
                    run.run(
                      () => appointmentImportAction({ csv, dryRun: false, dateOrder }),
                      (r) => setDone(r),
                    )
                  }
                  data-testid="appt-import-run"
                >
                  <CalendarPlus />
                  {t("import", { n: result.booked })}
                </Button>
                <FormError message={run.error} />
              </>
            )}
          </CardContent>
        </Card>
      )}

      {done && (
        <>
          <Notice tone="success">
            <span data-testid="appt-import-done">
              {t("done", { booked: done.booked, skipped: done.problemCount })}{" "}
              <Link href="/calendar?view=week" className="underline">
                {t("toCalendar")}
              </Link>
            </span>
          </Notice>
          {problemList(done)}
        </>
      )}
    </div>
  );
}
