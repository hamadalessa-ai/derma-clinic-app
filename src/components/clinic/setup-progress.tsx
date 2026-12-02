import Link from "next/link";
import {
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Circle,
  CircleAlert,
  XCircle,
} from "lucide-react";
import { getLocale, getTranslations } from "next-intl/server";
import { Card, CardContent } from "@/components/ui/card";
import { Notice } from "@/components/ui/notice";
import { pick } from "@/lib/brand";
import type { Locale } from "@/i18n/config";
import { PROBLEM_HREF, PROBLEM_LEVEL, STEP_HREF, type Readiness } from "@/lib/setup/readiness";

function Bar({ done, total }: { done: number; total: number }) {
  return (
    <div className="bg-muted h-2 w-full overflow-hidden rounded-full" aria-hidden>
      <div className="bg-brand h-full rounded-full" style={{ width: `${(done / total) * 100}%` }} />
    </div>
  );
}

/** Getting started: the steps of a new clinic + the problems to fix before opening. */
export async function SetupProgress({ r }: { r: Readiness }) {
  const t = await getTranslations("setupStart");
  const locale = (await getLocale()) as Locale;
  const Chevron = locale === "ar" ? ChevronLeft : ChevronRight;
  const total = r.steps.length;
  return (
    <div className="flex flex-col gap-4" data-testid="setup-start">
      <div className="flex flex-col gap-2">
        <p className="text-sm font-medium">{t("progress", { done: r.done, total })}</p>
        <Bar done={r.done} total={total} />
      </div>
      {r.ready && (
        <Notice tone="success" data-testid="setup-ready">
          {t("ready")}
        </Notice>
      )}

      <Card>
        <CardContent className="divide-y pt-2">
          {r.steps.map((s, i) => (
            <Link
              key={s.key}
              href={STEP_HREF[s.key]}
              className="hover:bg-accent -mx-2 flex items-center gap-3 rounded-lg px-2 py-3"
              data-testid={`setup-step-${s.key}`}
              data-done={s.done}
            >
              {s.done ? (
                <CheckCircle2 className="text-success-foreground size-5 shrink-0" aria-hidden />
              ) : (
                <Circle className="text-muted-foreground size-5 shrink-0" aria-hidden />
              )}
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="flex items-baseline gap-2 text-sm font-medium">
                  <span className="text-muted-foreground tabular-nums">{i + 1}</span>
                  {t(`step.${s.key}.title`)}
                </span>
                <span className="text-muted-foreground text-xs">{t(`step.${s.key}.hint`)}</span>
              </span>
              <span className="sr-only">{s.done ? t("done") : t("todo")}</span>
              <Chevron className="text-muted-foreground size-4 shrink-0" aria-hidden />
            </Link>
          ))}
        </CardContent>
      </Card>

      <h2 className="text-base font-semibold">{t("beforeOpen")}</h2>
      {r.problems.length === 0 ? (
        <p className="text-muted-foreground text-sm" data-testid="setup-no-problems">
          {t("noProblems")}
        </p>
      ) : (
        <Card>
          <CardContent className="divide-y pt-2" data-testid="setup-problems">
            {r.problems.map((p) => {
              const block = PROBLEM_LEVEL[p.kind] === "block";
              const Icon = block ? XCircle : CircleAlert;
              const names = p.items.map((x) => pick(locale, x.ar, x.en));
              return (
                <div
                  key={p.kind}
                  className="flex items-start gap-3 py-3"
                  data-testid={`problem-${p.kind}`}
                >
                  <Icon
                    className={`mt-0.5 size-5 shrink-0 ${block ? "text-danger-foreground" : "text-warning-foreground"}`}
                    aria-hidden
                  />
                  <div className="flex min-w-0 flex-1 flex-col gap-1">
                    <span className="text-sm font-medium">
                      {t(`problem.${p.kind}`, { count: names.length })}
                    </span>
                    {names.length > 0 && (
                      <span className="text-muted-foreground text-xs">
                        {names.slice(0, 8).join("، ")}
                        {names.length > 8 ? ` ${t("more", { count: names.length - 8 })}` : ""}
                      </span>
                    )}
                  </div>
                  <Link
                    href={PROBLEM_HREF[p.kind]}
                    className="text-brand-strong shrink-0 text-sm font-medium underline"
                  >
                    {t("fix")}
                  </Link>
                </div>
              );
            })}
          </CardContent>
        </Card>
      )}
    </div>
  );
}

/** The small card on the admin's Today until set-up is finished. */
export async function SetupNudge({ r }: { r: Readiness }) {
  if (r.ready) return null;
  const t = await getTranslations("setupStart");
  return (
    <Link
      href="/setup/start"
      className="bg-card hover:bg-accent shadow-card flex flex-col gap-2 rounded-xl border p-3"
      data-testid="setup-nudge"
    >
      <span className="flex items-center justify-between gap-2 text-sm font-medium">
        <span>{t("nudge", { done: r.done, total: r.steps.length })}</span>
        <span className="text-brand-strong">{t("continue")}</span>
      </span>
      <Bar done={r.done} total={r.steps.length} />
    </Link>
  );
}
