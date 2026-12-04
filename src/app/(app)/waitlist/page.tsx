import Link from "next/link";
import { getLocale, getTranslations } from "next-intl/server";
import { WaitlistBoard } from "@/components/clinic/waitlist-board";
import { PageHeader } from "@/components/ui/page-header";
import type { Locale } from "@/i18n/config";
import { withActor } from "@/lib/auth/db";
import { can } from "@/lib/auth/permissions";
import { actorOf, requirePermission } from "@/lib/auth/session";
import { pick } from "@/lib/brand";
import { loadDoctors, loadServices } from "@/lib/views/schedule";
import { listWaitlist } from "@/lib/waitlist/waitlist";

/**
 * The waiting list (Calendar → Waiting list): who is waiting for which service and doctor, from
 * when until when, and what they were offered. Book, call, WhatsApp or remove; add someone.
 */
export default async function WaitlistPage() {
  const ctx = await requirePermission("waitlist:manage");
  const locale = (await getLocale()) as Locale;
  const t = await getTranslations("waitlist");
  const tc = await getTranslations("calendar");
  const branch = ctx.activeBranch;
  const actor = actorOf(ctx);
  const data = await withActor(actor, async (tx) => ({
    rows: await listWaitlist(tx, actor),
    services: (await loadServices(tx)).filter((s) => !s.isVirtual),
    doctors: branch ? await loadDoctors(tx, branch.id) : [],
  }));

  return (
    <div className="flex flex-col gap-4" data-testid="waitlist-page">
      <PageHeader
        title={t("title")}
        subtitle={t("subtitle")}
        actions={
          <Link
            href="/calendar?view=flow"
            className="text-muted-foreground hover:text-foreground text-sm underline-offset-4 hover:underline"
          >
            {tc("todayTab")}
          </Link>
        }
      />
      <WaitlistBoard
        branchId={branch?.id ?? null}
        rows={data.rows.map((r) => ({
          ...r,
          patientName: pick(locale, r.patient.nameAr, r.patient.nameEn),
          serviceName: pick(locale, r.serviceAr, r.serviceEn),
          doctorName: r.doctorAr ? pick(locale, r.doctorAr, r.doctorEn) : null,
          branchName: pick(locale, r.branchAr, r.branchEn),
        }))}
        services={data.services.map((s) => ({
          id: s.id,
          nameAr: s.nameAr,
          nameEn: s.nameEn,
          durationMinutes: s.durationMinutes,
        }))}
        doctors={data.doctors.map((d) => ({ id: d.id, nameAr: d.nameAr, nameEn: d.nameEn }))}
        canWhatsApp={can(ctx.roles, "whatsapp:inbox")}
      />
    </div>
  );
}
