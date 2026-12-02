"use client";

import { useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { Check, Copy, Plus, Trash2, Users } from "lucide-react";
import { addTeamMembersAction } from "@/app/actions/clinic";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { FormError } from "./form-message";
import { useAction } from "./use-action";

type Role = "clinic_admin" | "practitioner" | "receptionist" | "assistant";
const ROLES: Role[] = ["practitioner", "assistant", "receptionist", "clinic_admin"];
type Row = { nameAr: string; nameEn: string; email: string; role: Role; branchId: string };
type Invite = { nameAr: string; nameEn: string | null; url: string | null };

/** Settings → Team → "Add several": rows of name / email / role / branch, one invitation each. */
export function TeamBulkAdd({ branches }: { branches: { id: string; name: string }[] }) {
  const t = useTranslations("team");
  const tr = useTranslations("roles");
  const ar = useLocale() === "ar";
  const blank = (role: Role = "practitioner"): Row => ({
    nameAr: "",
    nameEn: "",
    email: "",
    role,
    branchId: branches.length === 1 ? branches[0]!.id : "",
  });
  const [open, setOpen] = useState(false);
  const [rows, setRows] = useState<Row[]>([blank(), blank(), blank("receptionist")]);
  const [problems, setProblems] = useState<Record<number, string>>({});
  const [invites, setInvites] = useState<Invite[] | null>(null);
  const [copied, setCopied] = useState<number | null>(null);
  const { run, pending, error, setError } = useAction();
  const set = (i: number, patch: Partial<Row>) =>
    setRows((all) => all.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  const filled = rows.filter((r) => r.nameAr.trim() || r.email.trim());

  const save = () => {
    setProblems({});
    const bad = filled.findIndex(
      (r) => r.nameAr.trim().length < 2 || !/^\S+@\S+\.\S+$/.test(r.email.trim()),
    );
    if (bad >= 0) {
      setError(t("bulkRowIncomplete", { row: rows.indexOf(filled[bad]!) + 1 }));
      return;
    }
    run(
      () =>
        addTeamMembersAction({
          rows: filled.map((r) => ({
            nameAr: r.nameAr,
            nameEn: r.nameEn || null,
            email: r.email,
            role: r.role,
            branchId: r.branchId || null,
          })),
        }),
      (res) => {
        if (res.status === "problems") {
          // Row numbers count the filled rows; map back to the rows on screen.
          const map: Record<number, string> = {};
          for (const p of res.problems)
            map[rows.indexOf(filled[p.row - 1]!)] = t(`bulk_${p.problem}`);
          setProblems(map);
          return;
        }
        setInvites(res.invites);
      },
    );
  };

  return (
    <>
      <Button
        variant="outline"
        onClick={() => {
          setRows([blank(), blank(), blank("receptionist")]);
          setInvites(null);
          setProblems({});
          setOpen(true);
        }}
        data-testid="team-bulk"
      >
        <Users />
        {t("addSeveral")}
      </Button>
      <Dialog
        open={open}
        onClose={() => setOpen(false)}
        title={t("addSeveral")}
        closeLabel={t("close")}
      >
        {invites ? (
          <div className="flex flex-col gap-3" data-testid="team-bulk-done">
            <p className="text-sm">{t("bulkDone", { count: invites.length })}</p>
            <ul className="divide-y rounded-xl border">
              {invites.map((v, i) => (
                <li key={i} className="flex items-center justify-between gap-3 px-3 py-2 text-sm">
                  <span className="truncate font-medium">
                    {ar ? v.nameAr : v.nameEn || v.nameAr}
                  </span>
                  {v.url ? (
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() =>
                        navigator.clipboard?.writeText(v.url!).then(() => setCopied(i))
                      }
                    >
                      {copied === i ? <Check /> : <Copy />}
                      {copied === i ? t("copied") : t("copyLink")}
                    </Button>
                  ) : (
                    <span className="text-muted-foreground text-xs">{t("hasAccount")}</span>
                  )}
                </li>
              ))}
            </ul>
            <p className="text-muted-foreground text-xs">{t("bulkLinksLater")}</p>
            <Button onClick={() => setOpen(false)}>{t("close")}</Button>
          </div>
        ) : (
          <div className="flex flex-col gap-3" data-testid="team-bulk-form">
            <p className="text-muted-foreground text-sm">{t("bulkHint")}</p>
            {rows.map((r, i) => (
              <div key={i} className="flex flex-col gap-2 rounded-xl border p-3">
                <div className="grid gap-2 sm:grid-cols-2">
                  <Input
                    value={r.nameAr}
                    onChange={(e) => set(i, { nameAr: e.target.value })}
                    placeholder={t("nameAr")}
                    aria-label={t("nameAr")}
                    data-testid={`bulk-name-${i}`}
                  />
                  <Input
                    value={r.email}
                    onChange={(e) => set(i, { email: e.target.value })}
                    placeholder={t("email")}
                    aria-label={t("email")}
                    type="email"
                    dir="ltr"
                    data-testid={`bulk-email-${i}`}
                  />
                  <Select
                    value={r.role}
                    onChange={(e) => set(i, { role: e.target.value as Role })}
                    aria-label={t("role")}
                  >
                    {ROLES.map((x) => (
                      <option key={x} value={x}>
                        {tr(x)}
                      </option>
                    ))}
                  </Select>
                  {branches.length > 1 && (
                    <Select
                      value={r.branchId}
                      onChange={(e) => set(i, { branchId: e.target.value })}
                      aria-label={t("branch")}
                    >
                      <option value="">{t("allBranches")}</option>
                      {branches.map((b) => (
                        <option key={b.id} value={b.id}>
                          {b.name}
                        </option>
                      ))}
                    </Select>
                  )}
                </div>
                <div className="flex items-center justify-between gap-2">
                  {problems[i] ? (
                    <span
                      className="text-danger-foreground text-xs"
                      data-testid={`bulk-problem-${i}`}
                    >
                      {problems[i]}
                    </span>
                  ) : (
                    <span />
                  )}
                  {rows.length > 1 && (
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => setRows((all) => all.filter((_, j) => j !== i))}
                      aria-label={t("removeRow")}
                    >
                      <Trash2 />
                    </Button>
                  )}
                </div>
              </div>
            ))}
            {rows.length < 40 && (
              <Button
                variant="ghost"
                className="self-start"
                onClick={() => setRows((all) => [...all, blank()])}
              >
                <Plus />
                {t("addRow")}
              </Button>
            )}
            <FormError message={error} />
            <Button
              onClick={save}
              loading={pending}
              disabled={!filled.length}
              data-testid="team-bulk-save"
            >
              {filled.length ? t("bulkSave", { count: filled.length }) : t("addSeveral")}
            </Button>
          </div>
        )}
      </Dialog>
    </>
  );
}
