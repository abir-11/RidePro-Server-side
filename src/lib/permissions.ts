import type { Role } from "@prisma/client";

export const DASHBOARD_BY_ROLE: Record<Role, string> = {
  USER: "/dashboard/user",
  TRAINER: "/dashboard/trainer",
  ADMIN: "/dashboard/admin",
};

/** Which roles may open each dashboard area. Each dashboard is for its own role only. */
export const DASHBOARD_ACCESS: { prefix: string; roles: Role[] }[] = [
  { prefix: "/dashboard/admin", roles: ["ADMIN"] },
  { prefix: "/dashboard/trainer", roles: ["TRAINER"] },
  { prefix: "/dashboard/user", roles: ["USER"] },
];

export function canAccessPath(role: Role | undefined, pathname: string) {
  const rule = DASHBOARD_ACCESS.find((r) => pathname === r.prefix || pathname.startsWith(r.prefix + "/"));
  if (!rule) return true;
  return !!role && rule.roles.includes(role);
}
