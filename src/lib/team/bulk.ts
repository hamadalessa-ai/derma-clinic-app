/**
 * Settings → Team → "Add several": the whole team in one go (name, email, role, branch per row).
 * Every row is checked first; nothing is added while any row has a problem, and the problems are
 * named by row. Each new person gets their own invitation link (addMember, one transaction).
 */
import { eq, inArray } from "drizzle-orm";
import { tenantMembers, users } from "@/db/schema";
import type { TenantTx } from "@/db/tenant";
import type { Actor } from "@/lib/auth/db";
import { assertCan } from "@/lib/auth/permissions";
import { addMember, type MemberInput } from "./team";

export const MAX_BULK_MEMBERS = 40;

export type BulkProblem = { row: number; problem: "duplicate_email" | "already_member" };

export type BulkResult =
  | { status: "problems"; problems: BulkProblem[] }
  | {
      status: "added";
      added: { nameAr: string; nameEn: string | null; userId: string; needsPassword: boolean }[];
    };

export async function addMembers(
  tx: TenantTx,
  actor: Actor,
  rows: MemberInput[],
): Promise<BulkResult> {
  assertCan(actor.roles, "team:manage");
  const emails = rows.map((r) => r.email.trim().toLowerCase());
  const problems: BulkProblem[] = [];
  emails.forEach((e, i) => {
    if (emails.indexOf(e) !== i) problems.push({ row: i + 1, problem: "duplicate_email" });
  });
  if (emails.length) {
    // Already in THIS clinic (RLS shows only this clinic's members).
    const inClinic = new Set(
      (
        await tx
          .select({ email: users.email })
          .from(tenantMembers)
          .innerJoin(users, eq(users.id, tenantMembers.userId))
          .where(inArray(users.email, emails))
      ).map((r) => r.email),
    );
    emails.forEach((e, i) => {
      if (inClinic.has(e)) problems.push({ row: i + 1, problem: "already_member" });
    });
  }
  if (problems.length)
    return { status: "problems", problems: problems.sort((a, b) => a.row - b.row) };

  const added = [];
  for (const r of rows) {
    const out = await addMember(tx, actor, r);
    added.push({
      nameAr: r.nameAr.trim(),
      nameEn: r.nameEn?.trim() || null,
      userId: out.userId,
      needsPassword: out.needsPassword,
    });
  }
  return { status: "added", added };
}
