import { getTranslations } from "next-intl/server";
import { ClinicSettingsShell } from "@/components/clinic/clinic-settings-shell";
import { SetupProgress } from "@/components/clinic/setup-progress";
import { withActor } from "@/lib/auth/db";
import { actorOf, requirePermission } from "@/lib/auth/session";
import { readiness } from "@/lib/setup/readiness";
import { whatsappMode } from "@/lib/whatsapp/config";

/** Clinic settings → Getting started: set-up steps in order + what to fix before opening. */
export default async function SetupStartPage() {
  const ctx = await requirePermission("setup:manage");
  const t = await getTranslations("setupStart");
  const r = await withActor(actorOf(ctx), (tx) =>
    readiness(tx, {
      whatsappConfigured: whatsappMode({ ...ctx.tenant, status: "active" }) !== "off",
    }),
  );
  return (
    <ClinicSettingsShell active="start" isDemo={ctx.tenant.isDemo}>
      <p className="text-muted-foreground text-sm">{t("intro")}</p>
      <SetupProgress r={r} />
    </ClinicSettingsShell>
  );
}
