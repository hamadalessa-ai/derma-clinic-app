"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { Play } from "lucide-react";
import { startVisitAction } from "@/app/actions/clinic";
import { Button } from "@/components/ui/button";
import { useToast } from "@/components/ui/toast";
import { ConsentSignDialog, type ConsentTemplateView } from "./consent-sign-dialog";
import { FormError } from "./form-message";
import { useAction } from "./use-action";

/**
 * "Start visit": a patient booked for today is checked in on the spot (if the visit needs a
 * consent, the signing sheet opens first and the visit starts on "Sign"), the patient is "with the
 * doctor" and the visit screen opens with its note.
 */
export function StartVisitButton({
  appointmentId,
  patient,
  label,
  size = "default",
  variant = "default",
  navigate = false,
}: {
  appointmentId: string;
  /** For the consent signing sheet. */
  patient: { id: string; nameAr: string };
  label: string;
  size?: "default" | "sm" | "lg";
  /** "outline" when another card on the screen holds the main action. */
  variant?: "default" | "outline";
  /** From My Day: go to the visit screen afterwards. */
  navigate?: boolean;
}) {
  const router = useRouter();
  const t = useTranslations("visit");
  const toast = useToast();
  const { run, pending, error } = useAction();
  const [consent, setConsent] = useState<ConsentTemplateView | null>(null);

  const start = () =>
    run(
      () => startVisitAction({ appointmentId }),
      (r) => {
        if (r.status === "consent_required") {
          setConsent(r.template);
          return;
        }
        if (r.checkedIn) toast(t("checkedInToo"));
        if (navigate) router.push(`/visits/${appointmentId}`);
      },
    );

  return (
    <>
      <Button
        size={size}
        variant={variant}
        loading={pending}
        data-testid="start-visit"
        onClick={start}
      >
        {!pending && <Play />}
        {label}
      </Button>
      <FormError message={error} />
      {consent && (
        <ConsentSignDialog
          open
          template={consent}
          patient={patient}
          appointmentId={appointmentId}
          onClose={() => setConsent(null)}
          onSigned={() => {
            setConsent(null);
            start(); // consent signed → start the visit
          }}
        />
      )}
    </>
  );
}
