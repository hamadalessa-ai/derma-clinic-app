import { getTranslations } from "next-intl/server";
import { AppointmentImport } from "@/components/clinic/appointment-import";
import { PatientImport } from "@/components/clinic/patient-import";
import { Notice } from "@/components/ui/notice";
import { PageHeader } from "@/components/ui/page-header";
import { LinkTabs } from "@/components/ui/tabs";
import { requirePermission } from "@/lib/auth/session";

/** Patients → Import from a spreadsheet (clinic admin): patients first, then upcoming appointments. */
export default async function PatientImportPage({
  searchParams,
}: {
  searchParams: Promise<{ tab?: string }>;
}) {
  const ctx = await requirePermission("patients:import");
  const t = await getTranslations("patientImport");
  const ta = await getTranslations("appointmentImport");
  const tab = (await searchParams).tab === "appointments" ? "appointments" : "patients";
  return (
    <div className="flex max-w-3xl flex-col gap-4">
      <PageHeader
        title={tab === "patients" ? t("title") : ta("title")}
        subtitle={tab === "patients" ? t("subtitle") : ta("subtitle")}
      />
      <LinkTabs
        active={tab}
        tabs={[
          { key: "patients", label: ta("tabPatients"), href: "/patients/import" },
          {
            key: "appointments",
            label: ta("tabAppointments"),
            href: "/patients/import?tab=appointments",
          },
        ]}
      />
      {ctx.tenant.isDemo && <Notice tone="warning">{t("demoOnlyFake")}</Notice>}
      {tab === "patients" ? <PatientImport /> : <AppointmentImport />}
    </div>
  );
}
