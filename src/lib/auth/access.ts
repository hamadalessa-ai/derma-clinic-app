import { and, asc, eq, isNull } from "drizzle-orm";
import { getDb } from "@/db/client";
import { withTenant } from "@/db/tenant";
import { branches, tenantMembers, tenants, users, tenantSettings } from "@/db/schema";
import { staffMaySignIn } from "@/lib/tenant/status";
import { activeGrant } from "@/lib/support/grants";
import type { Role } from "./permissions";

export type Branch = typeof branches.$inferSelect;

export interface StaffAccess {
  /** All roles in this clinic (at least one). */
  roles: Role[];
  memberId: string | null;
  /** Set when this person may only work in one branch. */
  restrictedBranchId: string | null;
  /** Branches this person may switch between (all, or only their own). */
  branches: Branch[];
  titleAr: string | null;
  titleEn: string | null;
  /** The clinic admin requires two-step sign-in for admins and doctors (tenant_settings). */
  requireTwoFactor: boolean;
  /** Set while the platform owner works in this clinic under a support grant from its admin. */
  support: { grantId: string; expiresAt: Date; allowChanges: boolean } | null;
}

/**
 * What a signed-in user may do inside one clinic. Returns null when they don't belong to it.
 * Clinic membership wins over platform-owner status.
 */
export async function getStaffAccess(
  tenantId: string,
  user: { id: string; isPlatformOwner?: boolean | null },
): Promise<StaffAccess | null> {
  if (!user.isPlatformOwner && !(await clinicOpenToStaff(tenantId))) return null;
  return withTenant(tenantId, async (tx) => {
    const [member] = await tx
      .select()
      .from(tenantMembers)
      .where(eq(tenantMembers.userId, user.id))
      .limit(1);

    // A deactivated member (left the clinic) has no access, like a non-member.
    if (member?.deactivatedAt && !user.isPlatformOwner) return null;
    if (!member && !user.isPlatformOwner) return null;

    const all = await tx
      .select()
      .from(branches)
      .orderBy(asc(branches.sortOrder), asc(branches.nameEn));
    const visible = member?.branchId ? all.filter((b) => b.id === member.branchId) : all;

    const isMember = !!member && !member.deactivatedAt;
    const [settings] = await tx
      .select({ requireTwoFactor: tenantSettings.requireTwoFactor })
      .from(tenantSettings)
      .limit(1);
    // The platform owner (not a member): platform pages only — or, while the clinic's admin has
    // granted support access, a clinic admin's view (never clinical notes).
    const grant = !isMember && user.isPlatformOwner ? await activeGrant(tx) : null;
    return {
      roles: isMember
        ? member.roles
        : grant
          ? (["platform_owner", "clinic_admin"] as Role[])
          : (["platform_owner"] as Role[]),
      memberId: isMember ? member.id : null,
      restrictedBranchId: isMember ? member.branchId : null,
      branches: visible,
      titleAr: member?.titleAr ?? null,
      titleEn: member?.titleEn ?? null,
      requireTwoFactor: settings?.requireTwoFactor ?? false,
      support: grant
        ? { grantId: grant.id, expiresAt: grant.expiresAt, allowChanges: grant.allowChanges }
        : null,
    };
  });
}

/** Before checking a password: is this email allowed to sign in to this clinic at all? */
export async function canSignInToClinic(tenantId: string, email: string): Promise<boolean> {
  const [user] = await getDb()
    .select({ id: users.id, isPlatformOwner: users.isPlatformOwner })
    .from(users)
    .where(eq(users.email, email.trim().toLowerCase()))
    .limit(1);
  if (!user) return false;
  if (user.isPlatformOwner) return true;
  if (!(await clinicOpenToStaff(tenantId))) return false;
  const rows = await withTenant(tenantId, (tx) =>
    tx
      .select({ id: tenantMembers.id })
      .from(tenantMembers)
      .where(
        and(
          eq(tenantMembers.userId, user.id),
          eq(tenantMembers.tenantId, tenantId),
          isNull(tenantMembers.deactivatedAt),
        ),
      )
      .limit(1),
  );
  return rows.length > 0;
}

/** A suspended clinic: nobody but the platform owner signs in (existing sessions stop working). */
async function clinicOpenToStaff(tenantId: string) {
  const [t] = await getDb()
    .select({ status: tenants.status })
    .from(tenants)
    .where(eq(tenants.id, tenantId))
    .limit(1);
  return !!t && staffMaySignIn(t);
}
