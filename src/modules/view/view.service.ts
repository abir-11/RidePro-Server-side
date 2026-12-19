import type { Role } from "@prisma/client";
import type { SessionUser } from "~/modules/auth/auth.model";
import * as admin from "./view.admin";
import * as pub from "./view.public";
import * as student from "./view.student";
import * as trainer from "./view.trainer";

type Access = "public" | "optional" | Role[];

type View<A extends Access, R> = { access: A; load: (me: A extends "public" | "optional" ? SessionUser | null : SessionUser, q: pub.Q) => Promise<R> };

const v = <A extends Access, R>(access: A, load: View<A, R>["load"]): View<A, R> => ({ access, load });

const ANY: Role[] = ["USER", "TRAINER", "ADMIN"];

/**
 * Page data for the website, one entry per screen. Each view checks the caller's role
 * on the server; the website never reads the database directly.
 */
export const views = {
  home: v("public", () => pub.home()),
  about: v("public", () => pub.about()),
  courses: v("public", () => pub.courses()),
  trainers: v("public", () => pub.trainersPage()),
  trainer: v("public", pub.trainer),
  book: v(ANY, pub.book),
  bikes: v("public", () => pub.bikes()),
  bike: v("public", pub.bike),
  contact: v("public", () => pub.contact()),
  "become-trainer": v("optional", pub.becomeTrainer),
  account: v(ANY, student.account),

  "user-overview": v(["USER"], student.userOverview),
  "user-trainers": v(["USER"], student.userTrainers),
  "user-payments": v(["USER"], student.userPayments),
  "user-payment": v(["USER"], student.userPayment),
  "user-bookings": v(["USER"], student.userBookings),
  "user-history": v(["USER"], student.userHistory),
  "user-application": v(["USER"], student.userApplication),
  "user-progress": v(["USER"], student.userProgress),
  "user-reviews": v(["USER"], student.userReviews),

  "trainer-overview": v(["TRAINER"], trainer.trainerHome),
  "trainer-profile": v(["TRAINER"], trainer.trainerProfile),
  "trainer-applications": v(["TRAINER"], trainer.trainerApplications),
  "trainer-bookings": v(["TRAINER"], trainer.trainerBookings),
  "trainer-students": v(["TRAINER"], trainer.trainerStudents),
  "trainer-schedule": v(["TRAINER"], trainer.trainerSchedule),
  "trainer-availability": v(["TRAINER"], trainer.trainerAvailability),
  "trainer-locations": v(["TRAINER"], trainer.trainerLocations),
  "trainer-courses": v(["TRAINER"], trainer.trainerCourses),
  "trainer-earnings": v(["TRAINER"], trainer.trainerEarningsView),
  "trainer-reviews": v(["TRAINER"], trainer.trainerReviews),

  "admin-overview": v(["ADMIN"], () => admin.adminHome()),
  "admin-users": v(["ADMIN"], admin.adminUsers),
  "admin-trainers": v(["ADMIN"], admin.adminTrainers),
  "admin-applications": v(["ADMIN"], admin.adminApplications),
  "admin-application": v(["ADMIN"], admin.adminApplication),
  "admin-documents": v(["ADMIN"], admin.adminDocuments),
  "admin-bookings": v(["ADMIN"], admin.adminBookings),
  "admin-booking": v(["ADMIN"], admin.adminBooking),
  "admin-assign": v(["ADMIN"], () => admin.adminAssignQueue()),
  "admin-courses": v(["ADMIN"], () => admin.adminCourses()),
  "admin-bikes": v(["ADMIN"], admin.adminBikes),
  "admin-trainer": v(["ADMIN"], admin.adminTrainer),
  "admin-contact-messages": v(["ADMIN"], admin.adminContactMessages),
  "admin-conversations": v(["ADMIN"], admin.adminConversations),
  "admin-emails": v(["ADMIN"], admin.adminEmails),
  "admin-content": v(["ADMIN"], () => admin.adminContent()),
  "admin-categories": v(["ADMIN"], () => admin.adminCategories()),
  "admin-locations": v(["ADMIN"], () => admin.adminLocations()),
  "admin-reviews": v(["ADMIN"], admin.adminReviews),
  "admin-payments": v(["ADMIN"], admin.adminPayments),
  "admin-payment-settings": v(["ADMIN"], () => admin.adminPaymentSettings()),
  "admin-whatsapp": v(["ADMIN"], admin.adminWhatsapp),
  "admin-sms": v(["ADMIN"], admin.adminSms),
  "admin-notifications": v(["ADMIN"], () => admin.adminNotifications()),
  "admin-reports": v(["ADMIN"], admin.adminReportsView),
  "admin-settings": v(["ADMIN"], admin.adminSettings),
  "admin-audit-logs": v(["ADMIN"], admin.adminAuditLogs),
};

export type Views = typeof views;

export type ViewName = keyof Views;

export type ViewData<N extends ViewName> = Awaited<ReturnType<Views[N]["load"]>>;
