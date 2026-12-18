import { z } from "zod";
import { cached } from "~/lib/cache";
import { env } from "~/lib/env";
import { email, requiredText, text } from "~/lib/validations/common";
import { readSetting, writeSetting } from "./settings";

/** Website texts an administrator can change without a new release. The defaults are the original texts. */
export const contentSchema = z.object({
  hero: z.object({ title: requiredText(5, 120, "Headline"), text: requiredText(10, 400, "Intro text") }),
  contact: z.object({ phone: text(40), email: z.union([email, z.literal("")]), address: text(200), hours: text(120), support: text(500) }),
  trainerCta: z.object({ title: requiredText(5, 120, "Title"), text: requiredText(10, 400, "Text") }),
  faqs: z.array(z.object({ group: requiredText(2, 40, "Group"), q: requiredText(5, 200, "Question"), a: requiredText(5, 1000, "Answer") })).max(40),
});
export type SiteContent = z.infer<typeof contentSchema>;

export const DEFAULT_CONTENT: SiteContent = {
  hero: {
    title: "Learn to ride with a trainer you can trust.",
    text: "Motorcycle, scooter, cycle and car training across Bangladesh. Choose a bike, a place and a time. Pick your trainer, or let us match you with one.",
  },
  contact: { phone: "+880 1700-000000", email: "", address: "Mirpur 10, Dhaka 1216, Bangladesh", hours: "Saturday to Thursday, 9 AM to 7 PM", support: "For a question about a booking, include your booking ID so we can find it quickly." },
  trainerCta: { title: "Teach with RidePro", text: "Experienced and licensed? Apply to become a trainer. We check every application and bring you students in your area." },
  faqs: [
    { group: "Booking", q: "How do I book training?", a: "Sign in with Google, choose a bike and a course, your training area, and an open date and time, then send the request. You get a booking ID immediately, and our team confirms your trainer and your booking." },
    { group: "Booking", q: "Can I choose my own trainer?", a: "Yes. While booking you can ask for a trainer who is free at your time, or let RidePro choose one for you. Our team makes the final assignment and tells you if your first choice is not available." },
    { group: "Payments", q: "How do I pay?", a: "Open the booking in your dashboard and pay the course price with bKash, using our QR code or number. Enter the transaction ID and we will check it and let you know when it is verified." },
    { group: "Learning", q: "Can I join without any experience?", a: "Yes. Most courses start from zero. Choose a beginner course and your trainer will start with balance and basic controls in a quiet area before moving to real roads." },
    { group: "Learning", q: "Do I need my own bike, cycle or car?", a: "Choose one of our training bikes while booking. If no bike is listed for your course, ask us on WhatsApp whether you can use a training vehicle or your own." },
    { group: "Learning", q: "How are the other sessions planned?", a: "Your booking fixes the first session. After each one, your trainer records your progress and plans the next session with you until the course is complete." },
    { group: "Booking", q: "Can I cancel or change the time?", a: "You can cancel a request while it is waiting, and a confirmed booking up to the cancellation time shown on your booking page. To change a time, message us on WhatsApp with your booking ID." },
    { group: "Safety", q: "Are trainers verified?", a: "Yes. Every trainer applies with identity documents and a driving licence, and our team checks each document before they can be assigned to a student." },
    { group: "Safety", q: "Where does training take place?", a: "In or near the area you choose when booking. Once a trainer is assigned you can message them from your dashboard to agree on the exact meeting point." },
    { group: "Trainers", q: "How do I become a RidePro trainer?", a: "Sign in with Google, open Become a trainer, fill in your details and upload your documents. We review applications within 2 to 3 working days and notify you." },
  ],
};

export const getContent = () => cached("site-content", env.cacheTtl, ["PlatformSetting"], () => readSetting("content", DEFAULT_CONTENT));
export const saveContent = (c: SiteContent) => writeSetting("content", c);
