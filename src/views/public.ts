import type { SessionUser } from "~/lib/session";
import { prisma } from "~/lib/prisma";
import { env } from "~/lib/env";
import { getCourseCatalog, getHomeData, getLocationTree, getPlatformStats } from "~/services/public";
import { getPublicTrainer } from "~/services/trainers";
import { getSettings, getWhatsappLink } from "~/services/settings";
import { EDITABLE, listMyApplications } from "~/services/applications";
import { badRequest } from "~/lib/errors";

export type Q = Record<string, string | undefined>;

export const home = () => getHomeData();
export const about = () => getPlatformStats();
export const courses = () => getCourseCatalog();
export async function trainersPage() {
  const [tree, catalog] = await Promise.all([getLocationTree(), getCourseCatalog()]);
  return { tree, catalog };
}
export async function trainer(_me: SessionUser | null, q: Q) {
  if (!q.slug) throw badRequest("Missing trainer.");
  return getPublicTrainer(q.slug);
}
/** The booking wizard: course → location → date and time → review. */
export async function book(me: SessionUser) {
  const [catalog, settings, u, whatsappLink] = await Promise.all([
    getCourseCatalog(),
    getSettings(),
    prisma.user.findUniqueOrThrow({ where: { id: me.id }, select: { name: true, emailVerified: true, phone: true, profile: { select: { preferredAreaId: true } } } }),
    getWhatsappLink(),
  ]);
  return {
    role: me.role,
    courses: catalog.flatMap((c) => c.courses.map((co) => ({ ...co, category: c.name, vehicleType: c.vehicleType }))).sort((a, b) => Number(b.isFeatured) - Number(a.isFeatured)),
    cancellationWindowHours: settings.cancellationWindowHours,
    me: { name: u.name, phone: u.phone },
    preferredAreaId: u.profile?.preferredAreaId ?? null,
    needsVerify: env.requireEmailVerification && !u.emailVerified,
    whatsappLink,
  };
}
export async function contact() {
  return { whatsappLink: await getWhatsappLink() };
}
/** Data for /become-a-trainer: depends on who is asking. */
export async function becomeTrainer(me: SessionUser | null) {
  if (!me || me.role !== "USER") return { role: (me?.role ?? null) as "TRAINER" | "ADMIN" | null, apps: undefined };
  return becomeTrainerForStudent(me);
}
async function becomeTrainerForStudent(me: SessionUser) {
  const [tree, apps, u] = await Promise.all([getLocationTree(), listMyApplications(me.id), prisma.user.findUniqueOrThrow({ where: { id: me.id }, select: { name: true, email: true, phone: true, emailVerified: true } })]);
  return { role: "USER" as const, tree, apps, me: u, needsVerify: env.requireEmailVerification && !u.emailVerified, editableStatuses: EDITABLE };
}
