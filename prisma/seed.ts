/* RidePro development seed. Never run against production. */
import { PrismaClient, type Gender, type Prisma } from "@prisma/client";
import bcrypt from "bcryptjs";
import { createHash, randomUUID } from "crypto";
import { copyFileSync, mkdirSync, readFileSync } from "fs";
import path from "path";
import { addDays, dateOnly, dhakaToUtc, todayInDhaka } from "../src/shared/time";
import { slugify } from "../src/shared/utils";

const prisma = new PrismaClient();

if (process.env.NODE_ENV === "production" && process.env.ALLOW_PRODUCTION_SEED !== "true") {
  throw new Error("Refusing to seed a production database.");
}

const ADMIN_EMAIL = process.env.SEED_ADMIN_EMAIL || "admin@ridepro.test";
const ADMIN_PASSWORD = process.env.SEED_ADMIN_PASSWORD || "ChangeMe!Admin123";
const DEMO_PASSWORD = process.env.SEED_DEMO_PASSWORD || "Demo!Pass123";
const STORAGE = path.resolve(process.env.STORAGE_DIR || "./storage");
const ASSETS = path.resolve(__dirname, "seed-assets");

function storeAsset(file: string, folder: "avatars" | "documents") {
  const ext = path.extname(file);
  const key = `${folder}/${randomUUID()}${ext}`;
  mkdirSync(path.join(STORAGE, folder), { recursive: true });
  copyFileSync(path.join(ASSETS, file), path.join(STORAGE, key));
  return { key, size: readFileSync(path.join(ASSETS, file)).length, sha256: createHash("sha256").update(readFileSync(path.join(ASSETS, file))).digest("hex") };
}

const LOCATIONS: Record<string, Record<string, string[]>> = {
  Dhaka: {
    Dhaka: ["Mirpur", "Uttara", "Mohammadpur", "Dhanmondi", "Gulshan", "Banani", "Bashundhara", "Badda", "Motijheel", "Farmgate", "Khilgaon", "Shyamoli"],
    Gazipur: ["Tongi", "Board Bazar", "Joydebpur"],
    Narayanganj: ["Chashara", "Fatullah", "Siddhirganj"],
  },
  Chattogram: {
    Chattogram: ["Agrabad", "Nasirabad", "GEC Circle", "Halishahar", "Khulshi", "Chawkbazar"],
    "Cox's Bazar": ["Kolatoli", "Sugandha"],
    Cumilla: ["Kandirpar", "Tomsom Bridge"],
  },
  Sylhet: { Sylhet: ["Zindabazar", "Amberkhana", "Uposhohor", "Shibganj"] },
  Rajshahi: { Rajshahi: ["Shaheb Bazar", "Uposhohor", "Kazla"], Bogura: ["Satmatha", "Sherpur Road"] },
  Khulna: { Khulna: ["Sonadanga", "Boyra", "Khalishpur"], Jashore: ["Monihar", "Palbari"] },
  Barishal: { Barishal: ["Nathullabad", "Rupatoli", "Sadar Road"] },
  Rangpur: { Rangpur: ["Jahaj Company Mor", "Modern Mor", "Dhap"] },
  Mymensingh: { Mymensingh: ["Ganginarpar", "Charpara", "Kewatkhali"] },
};

async function main() {
  console.log("Resetting data…");
  // Order respects foreign keys.
  await prisma.$transaction([
    prisma.emailDelivery.deleteMany(),
    prisma.otpChallenge.deleteMany(),
    prisma.refreshSession.deleteMany(),
    prisma.message.deleteMany(),
    prisma.conversation.deleteMany(),
    prisma.messageDelivery.deleteMany(),
    prisma.paymentSubmission.deleteMany(),
    prisma.transaction.deleteMany(),
    prisma.payment.deleteMany(),
    prisma.review.deleteMany(),
    prisma.bookingStatusHistory.deleteMany(),
    prisma.bookingAssignment.deleteMany(),
    prisma.sessionLog.deleteMany(),
    prisma.booking.deleteMany(),
    prisma.availabilitySlot.deleteMany(),
    prisma.availability.deleteMany(),
    prisma.trainerCourse.deleteMany(),
    prisma.trainerLocation.deleteMany(),
    prisma.trainerProfile.deleteMany(),
    prisma.trainerDocument.deleteMany(),
    prisma.trainerApplicationEvent.deleteMany(),
    prisma.trainerApplication.deleteMany(),
    prisma.notification.deleteMany(),
    prisma.announcement.deleteMany(),
    prisma.auditLog.deleteMany(),
    prisma.passwordResetToken.deleteMany(),
    prisma.emailVerificationToken.deleteMany(),
    prisma.userProfile.deleteMany(),
    prisma.user.deleteMany(),
    prisma.bike.deleteMany(),
    prisma.course.deleteMany(),
    prisma.courseCategory.deleteMany(),
    prisma.area.deleteMany(),
    prisma.district.deleteMany(),
    prisma.division.deleteMany(),
    prisma.contactMessage.deleteMany(),
    prisma.rateLimitBucket.deleteMany(),
    prisma.platformSetting.deleteMany(),
  ]);

  // ── Locations ──
  const areaId: Record<string, string> = {};
  for (const [division, districts] of Object.entries(LOCATIONS)) {
    const d = await prisma.division.create({ data: { name: division, slug: slugify(division) } });
    for (const [district, areas] of Object.entries(districts)) {
      const dis = await prisma.district.create({ data: { name: district, slug: slugify(`${division}-${district}`), divisionId: d.id } });
      for (const a of areas) {
        const row = await prisma.area.create({ data: { name: a, slug: slugify(`${district}-${a}`), districtId: dis.id } });
        areaId[`${district}/${a}`] = row.id;
      }
    }
  }
  const A = (k: string) => {
    const id = areaId[k];
    if (!id) throw new Error(`Unknown area ${k}`);
    return id;
  };

  // ── Courses ──
  const cats = {
    car: await prisma.courseCategory.create({ data: { name: "Car Driving", slug: "car-driving", vehicleType: "CAR", sortOrder: 1, description: "Manual and automatic car lessons from first drive to licence test." } }),
    bike: await prisma.courseCategory.create({ data: { name: "Motorbike Training", slug: "motorbike-training", vehicleType: "MOTORBIKE", sortOrder: 2, description: "Practical, safety-first motorcycle instruction." } }),
    cycle: await prisma.courseCategory.create({ data: { name: "Cycle Training", slug: "cycle-training", vehicleType: "BICYCLE", sortOrder: 3, description: "Balance, braking and confident cycling for all ages." } }),
    scooter: await prisma.courseCategory.create({ data: { name: "Scooter Lessons", slug: "scooter-lessons", vehicleType: "SCOOTER", sortOrder: 4, description: "Easy-going scooter lessons for city commuting." } }),
  };
  type C = Omit<Prisma.CourseUncheckedCreateInput, "slug">;
  const courseDefs: C[] = [
    { categoryId: cats.car.id, title: "Basic Car Driving", summary: "Your first steps behind the wheel: controls, clutch, steering and calm city driving.", description: "A structured beginner course covering vehicle controls, mirrors and blind spots, clutch control, gear changes, steering, lane discipline and low-traffic city driving. Ends with a guided drive on real Dhaka roads.", level: "BEGINNER", totalSessions: 12, sessionMinutes: 60, price: 9600, minPricePerSession: 800, maxPricePerSession: 2000, highlights: ["12 one-hour sessions", "Dual-control training car", "Road safety essentials", "Pick-up from your area"] },
    { categoryId: cats.car.id, title: "Advanced Car Driving", summary: "Heavy traffic, highways, night driving and defensive techniques.", description: "For drivers who already know the basics. Covers heavy-traffic decision making, overtaking, highway entry and exit, night and rain driving, and defensive driving habits.", level: "ADVANCED", totalSessions: 8, sessionMinutes: 90, price: 9600, minPricePerSession: 1200, maxPricePerSession: 2500, highlights: ["8 sessions of 90 minutes", "Highway & night practice", "Defensive driving", "Personal feedback report"] },
    { categoryId: cats.car.id, title: "Automatic Car Lessons", summary: "Learn to drive an automatic car with confidence in city traffic.", description: "Ideal for learners who will drive an automatic. Focuses on smooth acceleration and braking, parking, reversing and navigating Dhaka traffic.", level: "BEGINNER", totalSessions: 10, sessionMinutes: 60, price: 9000, minPricePerSession: 900, maxPricePerSession: 2200, highlights: ["10 one-hour sessions", "Automatic transmission", "Parking & reversing", "Flexible timing"] },
    { categoryId: cats.car.id, title: "Driving Test Preparation", summary: "BRTA test practice: zig-zag, parking, ramp and road test routes.", description: "Targeted practice for the BRTA practical driving test including the zig-zag track, parallel parking, ramp start and the oral road-sign questions.", level: "INTERMEDIATE", totalSessions: 5, sessionMinutes: 60, price: 4500, minPricePerSession: 900, maxPricePerSession: 2000, highlights: ["5 focused sessions", "BRTA test routine", "Road signs practice", "Mock test"] },
    { categoryId: cats.bike.id, title: "Bike Training", summary: "Build practical road skills with focused, instructor-led motorcycle training.", description: "Practical motorcycle training covering balance at low speed, gear and clutch control, braking, cornering and safe riding in traffic.", level: "INTERMEDIATE", totalSessions: 5, sessionMinutes: 60, price: 2000, isFeatured: true, sortOrder: 1, minPricePerSession: 300, maxPricePerSession: 800, highlights: ["5 Practical Sessions", "Road Safety Essentials", "Professional Guidance", "Beginner-Friendly Training"] },
    { categoryId: cats.bike.id, title: "Bike Training for Beginners", summary: "A complete beginner path, from balance fundamentals to confident riding.", description: "Our complete beginner path. Starts with balance and posture, progresses through clutch and throttle control, and ends with confident riding on quiet roads.", level: "BEGINNER", totalSessions: 7, sessionMinutes: 60, price: 2500, isFeatured: true, sortOrder: 2, minPricePerSession: 300, maxPricePerSession: 700, highlights: ["7 Progressive Sessions", "Balance Training Included", "Beginner-Friendly Guidance", "Practical Road Training"] },
    { categoryId: cats.cycle.id, title: "Cycle Training", summary: "Learn balance, control, braking and safe cycling in a supportive setting.", description: "Learn to ride a bicycle in a calm, safe space. Covers balance, pedalling, steering, braking and basic road rules. Cycle provided.", level: "BEGINNER", totalSessions: 4, sessionMinutes: 60, price: 1500, isFeatured: true, sortOrder: 3, minPricePerSession: 250, maxPricePerSession: 600, highlights: ["4 Practical Sessions", "Cycle Provided", "Balance and Control", "Safety Guidance"] },
    { categoryId: cats.scooter.id, title: "Scooter for Beginners", summary: "Easy scooter lessons for daily commuting.", description: "Gearless scooter lessons covering balance, throttle and brake control, U-turns and commuting through city traffic.", level: "BEGINNER", totalSessions: 5, sessionMinutes: 60, price: 1800, minPricePerSession: 300, maxPricePerSession: 700, highlights: ["5 sessions", "Gearless scooter", "City commuting skills"] },
  ];
  const course: Record<string, string> = {};
  for (const c of courseDefs) {
    const row = await prisma.course.create({ data: { ...c, slug: slugify(c.title) } });
    course[c.title] = row.id;
  }

  // ── Bikes ── (demo data; add photos in Admin → Bikes)
  const bikeDefs: Omit<Prisma.BikeUncheckedCreateInput, "slug">[] = [
    { categoryId: cats.bike.id, name: "City Trainer 125", brand: "RidePro Demo", model: "CT 125", year: 2024, engine: "125 cc", transmission: "5-speed manual", summary: "Light, low and forgiving. The bike most beginners start on.", description: "A light commuter bike with a low seat and a soft clutch. It is easy to hold up at walking pace, which makes it ideal for the first balance and clutch lessons.", features: ["Low seat height", "Soft clutch", "Crash guards", "Helmet included"], isFeatured: true, sortOrder: 1 },
    { categoryId: cats.bike.id, name: "Road Trainer 150", brand: "RidePro Demo", model: "RT 150", year: 2023, engine: "150 cc", transmission: "5-speed manual", summary: "More power for riders who are ready for real traffic.", description: "A stable 150 cc bike for riders who already manage the basics and want to practise braking, cornering and riding in city traffic.", features: ["Front disc brake", "Single-channel ABS", "Crash guards", "Helmet included"], isFeatured: true, sortOrder: 2 },
    { categoryId: cats.scooter.id, name: "Easy Scooter 110", brand: "RidePro Demo", model: "ES 110", year: 2024, engine: "110 cc", transmission: "Automatic", summary: "No gears and a flat floor. A calm start for daily commuting.", description: "A gearless scooter with combined braking. Good for learners who want to commute in the city without learning to change gears.", features: ["Automatic", "Combined braking", "Under-seat storage", "Helmet included"], isFeatured: true, sortOrder: 3 },
    { categoryId: cats.cycle.id, name: "Learner Cycle", brand: "RidePro Demo", model: "LC 26", transmission: "Single speed", summary: "A sturdy cycle with an adjustable seat for all ages.", description: "A sturdy bicycle with an adjustable seat and reliable brakes. We use it for first balance lessons and for basic road practice.", features: ["Adjustable seat", "Two hand brakes", "Helmet included"], sortOrder: 4 },
  ];
  for (const b of bikeDefs) await prisma.bike.create({ data: { ...b, slug: slugify(b.name) } });

  // ── Users ──
  const adminHash = await bcrypt.hash(ADMIN_PASSWORD, 12);
  const demoHash = await bcrypt.hash(DEMO_PASSWORD, 12);
  const admin = await prisma.user.create({ data: { name: "RidePro Admin", email: ADMIN_EMAIL, phone: "01700000000", passwordHash: adminHash, role: "ADMIN", canModerateMessages: true, emailVerified: new Date(), profile: { create: {} } } });

  const studentDefs = [
    { name: "Rahim Ahmed", email: "rahim@ridepro.test", phone: "01711000001", area: "Dhaka/Mirpur", gender: "MALE" },
    { name: "Farzana Haque", email: "farzana@ridepro.test", phone: "01711000002", area: "Dhaka/Dhanmondi", gender: "FEMALE" },
    { name: "Nusrat Jahan", email: "nusrat@ridepro.test", phone: "01711000003", area: "Dhaka/Uttara", gender: "FEMALE" },
    { name: "Tahmid Islam", email: "tahmid@ridepro.test", phone: "01711000004", area: "Dhaka/Mohammadpur", gender: "MALE" },
    { name: "Sadia Rahman", email: "sadia@ridepro.test", phone: "01711000005", area: "Chattogram/Agrabad", gender: "FEMALE" },
    { name: "Arif Hossain", email: "arif@ridepro.test", phone: "01711000006", area: "Dhaka/Gulshan", gender: "MALE" },
    { name: "Mehnaz Chowdhury", email: "mehnaz@ridepro.test", phone: "01711000007", area: "Dhaka/Mirpur", gender: "FEMALE" },
  ] as const;
  const students: Record<string, string> = {};
  for (const s of studentDefs) {
    const u = await prisma.user.create({
      data: { name: s.name, email: s.email, phone: s.phone, passwordHash: demoHash, role: "USER", emailVerified: new Date(), profile: { create: { preferredAreaId: A(s.area), gender: s.gender as Gender, address: `${s.area.split("/")[1]}, ${s.area.split("/")[0]}` } } },
    });
    students[s.email] = u.id;
  }

  // ── Trainers (each with an approved application + verified documents) ──
  type T = {
    name: string; email: string; phone: string; gender: Gender; avatar?: string; headline: string; bio: string;
    driving: number; teaching: number; license: string; cat: string; specs: string[]; areas: string[]; base: string;
    courses: [string, number][]; days: number[]; hours: [number, number]; slot: number; rating: number; showContact?: boolean;
  };
  const trainerDefs: T[] = [
    { name: "Tanvir Hasan", email: "tanvir@ridepro.test", phone: "01811000001", gender: "MALE", avatar: "trainer-tanvir.jpg", headline: "Calm, patient car & bike instructor for first-time learners", bio: "I have been teaching new drivers in Dhaka for nine years. My lessons start in quiet streets and move to real traffic only when you feel ready. I use a dual-control car, so you are always safe, and I explain every manoeuvre step by step. Many of my students passed their BRTA test on the first try.", driving: 14, teaching: 9, license: "DK-0123456-CL", cat: "Light + Motorcycle", specs: ["Basic Car Driving", "Motorbike Training", "Driving Test Preparation"], areas: ["Dhaka/Mirpur", "Dhaka/Shyamoli", "Dhaka/Mohammadpur"], base: "Dhaka/Mirpur", courses: [["Basic Car Driving", 1200], ["Driving Test Preparation", 1300], ["Bike Training", 450], ["Bike Training for Beginners", 400]], days: [0, 1, 2, 3, 4], hours: [8, 17], slot: 60, rating: 4.9, showContact: true },
    { name: "Sabrina Akter", email: "sabrina@ridepro.test", phone: "01811000002", gender: "FEMALE", avatar: "trainer-sabrina.jpg", headline: "Women-only cycle, scooter & car lessons in a relaxed setting", bio: "I specialise in training women and complete beginners who feel nervous about the road. We go at your pace, focus on balance and control first, and practise in safe open spaces before city roads. Cycles and scooters are provided for every session.", driving: 10, teaching: 6, license: "DK-0456789-L", cat: "Light (Car/Jeep/Microbus)", specs: ["Women-only Training", "Cycle Training", "Scooter Training", "Basic Car Driving"], areas: ["Dhaka/Dhanmondi", "Dhaka/Mohammadpur", "Dhaka/Uttara"], base: "Dhaka/Dhanmondi", courses: [["Cycle Training", 400], ["Scooter for Beginners", 500], ["Basic Car Driving", 1400]], days: [5, 6, 0, 1], hours: [9, 18], slot: 60, rating: 4.8 },
    { name: "Kamal Uddin", email: "kamal@ridepro.test", phone: "01811000003", gender: "MALE", headline: "Advanced & highway driving coach, ex-professional driver", bio: "Twenty years as a professional driver taught me how to stay safe on Bangladeshi highways. I coach confident drivers who want to handle heavy traffic, night driving and long trips. Expect honest feedback and lots of real-road practice.", driving: 22, teaching: 11, license: "DK-0789012-P", cat: "Professional", specs: ["Advanced Car Driving", "Highway Driving", "Defensive Driving", "Manual Transmission"], areas: ["Dhaka/Uttara", "Dhaka/Banani", "Dhaka/Gulshan", "Gazipur/Tongi"], base: "Dhaka/Uttara", courses: [["Advanced Car Driving", 2000], ["Basic Car Driving", 1500]], days: [0, 2, 4, 6], hours: [7, 13], slot: 90, rating: 4.7 },
    { name: "Rafiq Mia", email: "rafiq@ridepro.test", phone: "01811000004", gender: "MALE", headline: "Affordable motorbike lessons around Mirpur & Pallabi", bio: "Motorbikes are my passion. I teach clutch and throttle control, emergency braking and safe lane positioning. My beginner course has helped more than two hundred riders get on the road safely.", driving: 12, teaching: 7, license: "DK-0345678-M", cat: "Motorcycle", specs: ["Motorbike Training", "Scooter Training"], areas: ["Dhaka/Mirpur", "Dhaka/Badda", "Dhaka/Khilgaon"], base: "Dhaka/Mirpur", courses: [["Bike Training", 400], ["Bike Training for Beginners", 350], ["Scooter for Beginners", 400]], days: [1, 2, 3, 4, 5], hours: [14, 20], slot: 60, rating: 4.6 },
    { name: "Shirin Sultana", email: "shirin@ridepro.test", phone: "01811000005", gender: "FEMALE", headline: "Automatic car specialist · Gulshan, Banani & Bashundhara", bio: "I teach automatic car driving to busy professionals and students. Lessons can start from your home or office. We cover parking in tight spaces, reversing and the everyday routes you actually drive.", driving: 11, teaching: 5, license: "DK-0567890-L", cat: "Light (Car/Jeep/Microbus)", specs: ["Automatic Transmission", "Parking & Reversing", "Women-only Training"], areas: ["Dhaka/Gulshan", "Dhaka/Banani", "Dhaka/Bashundhara"], base: "Dhaka/Gulshan", courses: [["Automatic Car Lessons", 1800], ["Driving Test Preparation", 1600]], days: [0, 1, 2, 3, 4, 6], hours: [10, 19], slot: 60, rating: 4.9 },
    { name: "Jahid Hasan", email: "jahid@ridepro.test", phone: "01811000006", gender: "MALE", headline: "Car & bike lessons in Agrabad and Nasirabad", bio: "Chattogram's hilly roads need special skills. I teach hill starts, careful overtaking and calm driving in port-area traffic. Friendly lessons for beginners and refresher courses for returning drivers.", driving: 13, teaching: 6, license: "CTG-0234567-CL", cat: "Light + Motorcycle", specs: ["Basic Car Driving", "Motorbike Training", "Manual Transmission"], areas: ["Chattogram/Agrabad", "Chattogram/Nasirabad", "Chattogram/GEC Circle"], base: "Chattogram/Agrabad", courses: [["Basic Car Driving", 1100], ["Bike Training", 400]], days: [0, 1, 2, 3, 4], hours: [9, 17], slot: 60, rating: 4.5 },
    { name: "Mahmudul Karim", email: "mahmud@ridepro.test", phone: "01811000007", gender: "MALE", headline: "BRTA test preparation · Sylhet", bio: "I help learners in Sylhet prepare for the BRTA practical test. We rehearse the full test routine until it feels easy, and I share tips on the oral exam too.", driving: 9, teaching: 4, license: "SYL-0098765-L", cat: "Light (Car/Jeep/Microbus)", specs: ["Driving Test Preparation", "Basic Car Driving"], areas: ["Sylhet/Zindabazar", "Sylhet/Amberkhana", "Sylhet/Uposhohor"], base: "Sylhet/Zindabazar", courses: [["Driving Test Preparation", 1000], ["Basic Car Driving", 1000]], days: [6, 0, 1, 2, 3], hours: [8, 14], slot: 60, rating: 4.4 },
    { name: "Nazmul Haque", email: "nazmul@ridepro.test", phone: "01811000008", gender: "MALE", headline: "Weekend car lessons for working learners · Mohammadpur", bio: "Working full time? I run focused weekend and evening lessons so you can learn without taking leave. Patient teaching, clear explanations and practice on the routes you will drive every day.", driving: 8, teaching: 3, license: "DK-0678901-L", cat: "Light (Car/Jeep/Microbus)", specs: ["Basic Car Driving", "Parking & Reversing"], areas: ["Dhaka/Mohammadpur", "Dhaka/Dhanmondi", "Dhaka/Farmgate"], base: "Dhaka/Mohammadpur", courses: [["Basic Car Driving", 1000], ["Automatic Car Lessons", 1200]], days: [5, 6], hours: [8, 20], slot: 60, rating: 4.6 },
  ];

  const trainers: Record<string, { profileId: string; userId: string }> = {};
  for (const t of trainerDefs) {
    const avatar = t.avatar ? storeAsset(t.avatar, "avatars") : null;
    const u = await prisma.user.create({ data: { name: t.name, email: t.email, phone: t.phone, passwordHash: demoHash, role: "TRAINER", emailVerified: new Date(), avatarKey: avatar?.key, profile: { create: { gender: t.gender } } } });
    const baseArea = await prisma.area.findUniqueOrThrow({ where: { id: A(t.base) }, include: { district: true } });
    const app = await prisma.trainerApplication.create({
      data: {
        userId: u.id, status: "APPROVED", fullName: t.name, email: t.email, phone: t.phone, dateOfBirth: dateOnly("1988-04-12"), gender: t.gender,
        address: `${t.base.split("/")[1]}, ${t.base.split("/")[0]}`, divisionId: baseArea.district.divisionId, districtId: baseArea.districtId, areaId: baseArea.id,
        drivingYears: t.driving, teachingYears: t.teaching, licenseNumber: t.license, licenseCategory: t.cat, specializations: t.specs,
        preferredAreaIds: t.areas.map(A), workingDays: t.days, bio: t.bio, submittedAt: new Date(Date.now() - 120 * 86400_000), reviewedAt: new Date(Date.now() - 110 * 86400_000), reviewedById: admin.id,
        events: { create: [{ toStatus: "SUBMITTED", actorId: u.id }, { fromStatus: "SUBMITTED", toStatus: "APPROVED", actorId: admin.id, note: "All documents verified." }] },
      },
    });
    for (const [type, file, mime] of [["NID", "sample-id.png", "image/png"], ["DRIVING_LICENSE", "sample-id.png", "image/png"], ["PROFILE_PHOTO", t.avatar ?? "sample-id.png", t.avatar ? "image/jpeg" : "image/png"]] as const) {
      const s = storeAsset(file, "documents");
      await prisma.trainerDocument.create({ data: { applicationId: app.id, type, storageKey: s.key, originalName: file, mimeType: mime, sizeBytes: s.size, sha256: s.sha256, status: "VERIFIED", verifiedById: admin.id, verifiedAt: new Date() } });
    }
    const p = await prisma.trainerProfile.create({
      data: {
        userId: u.id, slug: slugify(t.name), headline: t.headline, bio: t.bio, gender: t.gender, drivingYears: t.driving, teachingYears: t.teaching,
        licenseNumber: t.license, licenseCategory: t.cat, licenseVerified: true, specializations: t.specs, baseDistrictId: baseArea.districtId,
        pricePerSession: Math.min(...t.courses.map((c) => c[1])), sessionMinutes: t.slot, showContact: !!t.showContact, approvedAt: new Date(Date.now() - 110 * 86400_000),
        locations: { create: t.areas.map((a, i) => ({ areaId: A(a), meetingPoint: i === 0 ? `Near ${a.split("/")[1]} main road` : null })) },
        courses: { create: t.courses.map(([title, price]) => ({ courseId: course[title]!, pricePerSession: price })) },
        availability: {
          create: t.days.map((d) => ({ dayOfWeek: d, startMinute: t.hours[0] * 60, endMinute: t.hours[1] * 60, slotMinutes: t.slot, bufferMinutes: 0, ...(t.hours[1] - t.hours[0] > 6 ? { breakStartMinute: 13 * 60, breakEndMinute: 14 * 60 } : {}) })),
        },
      },
    });
    trainers[t.email] = { profileId: p.id, userId: u.id };
  }

  // ── Bookings: past completed (with reviews & payments), upcoming confirmed/pending, cancelled ──
  const today = todayInDhaka();
  const comments = [
    "Very patient and explained everything clearly. I feel much more confident on the road now.",
    "Lessons were structured, practical and focused on safety. Highly recommended!",
    "Punctual, friendly and professional. My parking has improved a lot.",
    "Great instructor. He never rushed me and always gave useful feedback after each session.",
    "I was nervous at first but by the third session I was driving in traffic comfortably.",
    "Good lessons overall, would book again for the advanced course.",
  ];
  let seq = 0;
  async function booking(opts: { student: string; trainer: string; course: string; area: string; dayOffset: number; startHour: number; status: "COMPLETED" | "CONFIRMED" | "PENDING" | "TRAINER_ASSIGNED" | "CANCELLED" | "REJECTED"; rating?: number }) {
    const t = trainerDefs.find((x) => x.email === opts.trainer)!;
    const tr = trainers[opts.trainer]!;
    const date = addDays(today, opts.dayOffset);
    const startAt = dhakaToUtc(date, opts.startHour * 60);
    const endAt = dhakaToUtc(date, opts.startHour * 60 + t.slot);
    const price = t.courses.find((c) => c[0] === opts.course)![1];
    const code = `RP-SEED${(++seq).toString().padStart(3, "0")}`;
    const b = await prisma.booking.create({
      data: {
        code, userId: students[opts.student]!, trainerId: opts.status === "PENDING" ? null : tr.profileId, sessionsDone: opts.status === "COMPLETED" ? 1 : 0, courseId: course[opts.course]!, areaId: A(opts.area), startAt, endAt, price, status: opts.status,
        confirmedAt: ["COMPLETED", "CONFIRMED"].includes(opts.status) ? new Date(startAt.getTime() - 3 * 86400_000) : null,
        completedAt: opts.status === "COMPLETED" ? endAt : null,
        cancelledAt: opts.status === "CANCELLED" ? new Date(startAt.getTime() - 86400_000) : null,
        cancelReason: opts.status === "CANCELLED" ? "Schedule conflict at work" : null,
        cancelledById: opts.status === "CANCELLED" ? students[opts.student] : null,
        rejectionReason: opts.status === "REJECTED" ? "Fully booked that morning, please choose another time" : null,
        trainerFeedback: opts.status === "COMPLETED" ? ["Good clutch control. Work on mirror checks before turning.", "Smooth braking today. Next: parallel parking.", "Confident in light traffic. Ready for busier roads."][seq % 3] : null,
        progressScore: opts.status === "COMPLETED" ? 55 + ((seq * 7) % 40) : null,
        createdAt: new Date(startAt.getTime() - 5 * 86400_000),
        history: { create: [{ toStatus: "PENDING", changedById: students[opts.student] }, ...(opts.status !== "PENDING" ? [{ fromStatus: "PENDING" as const, toStatus: opts.status, changedById: opts.status === "CANCELLED" ? students[opts.student] : tr.userId }] : [])] },
      },
    });
    if (["COMPLETED", "CONFIRMED", "PENDING", "TRAINER_ASSIGNED"].includes(opts.status)) {
      const fee = Math.round(price * 10) / 100;
      const paid = opts.status === "COMPLETED";
      const pay = await prisma.payment.create({
        data: { bookingId: b.id, amount: price, platformFee: fee, trainerAmount: price - fee, method: paid ? (seq % 2 ? "BKASH" : "CASH") : "CASH", status: paid ? "VERIFIED" : "UNPAID", paidAt: paid ? endAt : null, payoutStatus: paid && opts.dayOffset < -20 ? "PAID" : "PENDING", payoutAt: paid && opts.dayOffset < -20 ? new Date(endAt.getTime() + 7 * 86400_000) : null, recordedById: paid ? admin.id : null },
      });
      if (paid) await prisma.transaction.create({ data: { paymentId: pay.id, type: "CHARGE", amount: price, actorId: admin.id, note: "Recorded at session" } });
    }
    if (opts.status === "COMPLETED" && opts.rating) {
      await prisma.review.create({ data: { bookingId: b.id, userId: students[opts.student]!, trainerId: tr.profileId, rating: opts.rating, behaviorRating: Math.min(5, opts.rating + (seq % 2)), comment: comments[seq % comments.length]!, createdAt: endAt } });
    }
    return b;
  }

  // Past sessions across the last ~5 months
  const past: Parameters<typeof booking>[0][] = [
    { student: "rahim@ridepro.test", trainer: "tanvir@ridepro.test", course: "Basic Car Driving", area: "Dhaka/Mirpur", dayOffset: -140, startHour: 9, status: "COMPLETED", rating: 5 },
    { student: "rahim@ridepro.test", trainer: "tanvir@ridepro.test", course: "Basic Car Driving", area: "Dhaka/Mirpur", dayOffset: -133, startHour: 9, status: "COMPLETED" },
    { student: "rahim@ridepro.test", trainer: "tanvir@ridepro.test", course: "Basic Car Driving", area: "Dhaka/Mirpur", dayOffset: -95, startHour: 10, status: "COMPLETED" },
    { student: "rahim@ridepro.test", trainer: "tanvir@ridepro.test", course: "Basic Car Driving", area: "Dhaka/Mirpur", dayOffset: -40, startHour: 10, status: "COMPLETED" },
    { student: "rahim@ridepro.test", trainer: "tanvir@ridepro.test", course: "Basic Car Driving", area: "Dhaka/Mirpur", dayOffset: -12, startHour: 11, status: "COMPLETED" },
    { student: "farzana@ridepro.test", trainer: "sabrina@ridepro.test", course: "Cycle Training", area: "Dhaka/Dhanmondi", dayOffset: -110, startHour: 10, status: "COMPLETED", rating: 5 },
    { student: "farzana@ridepro.test", trainer: "sabrina@ridepro.test", course: "Cycle Training", area: "Dhaka/Dhanmondi", dayOffset: -75, startHour: 10, status: "COMPLETED" },
    { student: "farzana@ridepro.test", trainer: "sabrina@ridepro.test", course: "Cycle Training", area: "Dhaka/Dhanmondi", dayOffset: -30, startHour: 11, status: "COMPLETED", rating: 5 },
    { student: "nusrat@ridepro.test", trainer: "kamal@ridepro.test", course: "Advanced Car Driving", area: "Dhaka/Uttara", dayOffset: -88, startHour: 8, status: "COMPLETED", rating: 5 },
    { student: "nusrat@ridepro.test", trainer: "kamal@ridepro.test", course: "Advanced Car Driving", area: "Dhaka/Uttara", dayOffset: -60, startHour: 8, status: "COMPLETED", rating: 4 },
    { student: "tahmid@ridepro.test", trainer: "rafiq@ridepro.test", course: "Bike Training for Beginners", area: "Dhaka/Mirpur", dayOffset: -70, startHour: 15, status: "COMPLETED", rating: 5 },
    { student: "tahmid@ridepro.test", trainer: "rafiq@ridepro.test", course: "Bike Training for Beginners", area: "Dhaka/Mirpur", dayOffset: -45, startHour: 16, status: "COMPLETED", rating: 4 },
    { student: "tahmid@ridepro.test", trainer: "tanvir@ridepro.test", course: "Driving Test Preparation", area: "Dhaka/Mohammadpur", dayOffset: -20, startHour: 14, status: "COMPLETED", rating: 5 },
    { student: "arif@ridepro.test", trainer: "shirin@ridepro.test", course: "Automatic Car Lessons", area: "Dhaka/Gulshan", dayOffset: -55, startHour: 11, status: "COMPLETED", rating: 5 },
    { student: "arif@ridepro.test", trainer: "shirin@ridepro.test", course: "Automatic Car Lessons", area: "Dhaka/Gulshan", dayOffset: -25, startHour: 11, status: "COMPLETED", rating: 5 },
    { student: "sadia@ridepro.test", trainer: "jahid@ridepro.test", course: "Basic Car Driving", area: "Chattogram/Agrabad", dayOffset: -35, startHour: 10, status: "COMPLETED", rating: 4 },
    { student: "mehnaz@ridepro.test", trainer: "rafiq@ridepro.test", course: "Bike Training", area: "Dhaka/Mirpur", dayOffset: -8, startHour: 17, status: "COMPLETED" },
    { student: "mehnaz@ridepro.test", trainer: "nazmul@ridepro.test", course: "Basic Car Driving", area: "Dhaka/Mohammadpur", dayOffset: -15, startHour: 10, status: "CANCELLED" },
    { student: "nusrat@ridepro.test", trainer: "kamal@ridepro.test", course: "Advanced Car Driving", area: "Dhaka/Uttara", dayOffset: -5, startHour: 8, status: "REJECTED" },
  ];
  for (const b of past) await booking(b);

  // Upcoming sessions: pick dates that fall on each trainer's working days.
  function nextWorkingOffset(trainerEmail: string, minOffset: number) {
    const t = trainerDefs.find((x) => x.email === trainerEmail)!;
    for (let o = minOffset; o < minOffset + 14; o++) {
      const dow = new Date(`${addDays(today, o)}T00:00:00Z`).getUTCDay();
      if (t.days.includes(dow)) return o;
    }
    return minOffset;
  }
  const upcoming: Parameters<typeof booking>[0][] = [
    { student: "rahim@ridepro.test", trainer: "tanvir@ridepro.test", course: "Basic Car Driving", area: "Dhaka/Mirpur", dayOffset: nextWorkingOffset("tanvir@ridepro.test", 2), startHour: 9, status: "CONFIRMED" },
    { student: "rahim@ridepro.test", trainer: "tanvir@ridepro.test", course: "Basic Car Driving", area: "Dhaka/Mirpur", dayOffset: nextWorkingOffset("tanvir@ridepro.test", 6), startHour: 9, status: "PENDING" },
    { student: "mehnaz@ridepro.test", trainer: "tanvir@ridepro.test", course: "Bike Training for Beginners", area: "Dhaka/Mirpur", dayOffset: nextWorkingOffset("tanvir@ridepro.test", 3), startHour: 15, status: "PENDING" },
    { student: "farzana@ridepro.test", trainer: "sabrina@ridepro.test", course: "Scooter for Beginners", area: "Dhaka/Dhanmondi", dayOffset: nextWorkingOffset("sabrina@ridepro.test", 2), startHour: 10, status: "CONFIRMED" },
    { student: "arif@ridepro.test", trainer: "shirin@ridepro.test", course: "Driving Test Preparation", area: "Dhaka/Banani", dayOffset: nextWorkingOffset("shirin@ridepro.test", 4), startHour: 16, status: "TRAINER_ASSIGNED" },
    { student: "nusrat@ridepro.test", trainer: "kamal@ridepro.test", course: "Advanced Car Driving", area: "Dhaka/Uttara", dayOffset: nextWorkingOffset("kamal@ridepro.test", 3), startHour: 8, status: "CONFIRMED" },
    { student: "tahmid@ridepro.test", trainer: "rafiq@ridepro.test", course: "Bike Training", area: "Dhaka/Badda", dayOffset: nextWorkingOffset("rafiq@ridepro.test", 2), startHour: 16, status: "CONFIRMED" },
  ];
  for (const b of upcoming) await booking(b);

  // Recompute rating aggregates from real reviews.
  for (const { profileId } of Object.values(trainers)) {
    const agg = await prisma.review.aggregate({ where: { trainerId: profileId, status: "VISIBLE" }, _avg: { rating: true }, _count: true });
    const done = await prisma.booking.count({ where: { trainerId: profileId, status: "COMPLETED" } });
    await prisma.trainerProfile.update({ where: { id: profileId }, data: { ratingAvg: agg._avg.rating ?? 0, ratingCount: agg._count, completedSessions: done } });
  }

  // ── Pending trainer applications from students ──
  const applicant = await prisma.user.create({ data: { name: "Imran Kabir", email: "imran@ridepro.test", phone: "01911000001", passwordHash: demoHash, role: "USER", emailVerified: new Date(), profile: { create: { preferredAreaId: A("Dhaka/Badda") } } } });
  const badda = await prisma.area.findUniqueOrThrow({ where: { id: A("Dhaka/Badda") }, include: { district: true } });
  const pendingApp = await prisma.trainerApplication.create({
    data: {
      userId: applicant.id, status: "SUBMITTED", fullName: "Imran Kabir", email: "imran@ridepro.test", phone: "01911000001", dateOfBirth: dateOnly("1990-08-21"), gender: "MALE",
      address: "House 12, Road 4, Badda, Dhaka", divisionId: badda.district.divisionId, districtId: badda.districtId, areaId: badda.id, drivingYears: 10, teachingYears: 3,
      licenseNumber: "DK-0912345-L", licenseCategory: "Light (Car/Jeep/Microbus)", specializations: ["Basic Car Driving", "Manual Transmission"], preferredAreaIds: [A("Dhaka/Badda"), A("Dhaka/Khilgaon")],
      workingDays: [0, 1, 2, 3], bio: "Former company driver with ten years of accident-free driving. I have taught friends and family for three years and want to help more people learn to drive safely and confidently in Dhaka.",
      submittedAt: new Date(Date.now() - 2 * 86400_000), events: { create: [{ toStatus: "DRAFT", actorId: applicant.id }, { fromStatus: "DRAFT", toStatus: "SUBMITTED", actorId: applicant.id }] },
    },
  });
  for (const [type, file, mime] of [["NID", "sample-id.png", "image/png"], ["DRIVING_LICENSE", "sample-id.png", "image/png"], ["PROFILE_PHOTO", "sample-id.png", "image/png"], ["EXPERIENCE_CERTIFICATE", "sample-certificate.pdf", "application/pdf"]] as const) {
    const s = storeAsset(file, "documents");
    await prisma.trainerDocument.create({ data: { applicationId: pendingApp.id, type, storageKey: s.key, originalName: `${type.toLowerCase()}${path.extname(file)}`, mimeType: mime, sizeBytes: s.size, sha256: s.sha256 } });
  }
  const applicant2 = await prisma.user.create({ data: { name: "Lamia Sarker", email: "lamia@ridepro.test", phone: "01911000002", passwordHash: demoHash, role: "USER", emailVerified: new Date(), profile: { create: {} } } });
  const app2 = await prisma.trainerApplication.create({
    data: {
      userId: applicant2.id, status: "RESUBMISSION_REQUIRED", fullName: "Lamia Sarker", email: "lamia@ridepro.test", phone: "01911000002", dateOfBirth: dateOnly("1993-02-11"), gender: "FEMALE",
      address: "Uttara Sector 7, Dhaka", divisionId: badda.district.divisionId, districtId: badda.districtId, areaId: A("Dhaka/Uttara"), drivingYears: 6, teachingYears: 2,
      licenseNumber: "DK-0811111-L", licenseCategory: "Light (Car/Jeep/Microbus)", specializations: ["Women-only Training", "Automatic Transmission"], preferredAreaIds: [A("Dhaka/Uttara")],
      workingDays: [5, 6], bio: "I want to help women in Uttara learn to drive automatic cars in a comfortable, judgement-free environment. I have taught my sisters and colleagues over the last two years.",
      submittedAt: new Date(Date.now() - 6 * 86400_000), reviewedAt: new Date(Date.now() - 4 * 86400_000), reviewedById: admin.id, decisionReason: "Your driving licence scan is blurry. Please upload a clear photo of both sides.",
      events: { create: [{ toStatus: "SUBMITTED", actorId: applicant2.id }, { fromStatus: "SUBMITTED", toStatus: "RESUBMISSION_REQUIRED", actorId: admin.id, note: "Your driving licence scan is blurry. Please upload a clear photo of both sides." }] },
    },
  });
  for (const [type, status] of [["NID", "VERIFIED"], ["DRIVING_LICENSE", "REJECTED"], ["PROFILE_PHOTO", "VERIFIED"]] as const) {
    const s = storeAsset("sample-id.png", "documents");
    await prisma.trainerDocument.create({ data: { applicationId: app2.id, type, storageKey: s.key, originalName: `${type.toLowerCase()}.png`, mimeType: "image/png", sizeBytes: s.size, sha256: s.sha256, status, verifiedById: admin.id, verifiedAt: new Date(), reviewNote: status === "REJECTED" ? "Image is blurry" : null } });
  }

  // ── Notifications, announcement, audit trail ──
  await prisma.notification.createMany({
    data: [
      { userId: students["rahim@ridepro.test"]!, type: "BOOKING_CONFIRMED", title: "Booking confirmed", body: "Tanvir Hasan confirmed your Basic Car Driving session.", link: "/dashboard/user/bookings" },
      { userId: students["rahim@ridepro.test"]!, type: "SESSION_REMINDER", title: "Upcoming session", body: "Don't forget: your next lesson is in a few days. Bring your learner licence.", link: "/dashboard/user/bookings" },
      { userId: students["farzana@ridepro.test"]!, type: "BOOKING_CONFIRMED", title: "Booking confirmed", body: "Sabrina Akter confirmed your Scooter for Beginners session.", link: "/dashboard/user/bookings" },
      { userId: admin.id, type: "BOOKING_REQUEST", title: "New booking request", body: "Mehnaz Chowdhury requested Bike Training for Beginners.", link: "/dashboard/admin/assign" },
      { userId: trainers["tanvir@ridepro.test"]!.userId, type: "REVIEW_RECEIVED", title: "New 5★ review", body: "Tahmid Islam reviewed your Driving Test Preparation session.", link: "/dashboard/trainer/reviews" },
      { userId: admin.id, type: "APPLICATION_SUBMITTED", title: "New trainer application", body: "Imran Kabir submitted a trainer application.", link: `/dashboard/admin/applications/${pendingApp.id}` },
      { userId: applicant2.id, type: "APPLICATION_UPDATE", title: "Action needed on your application", body: "Please upload a clear photo of your driving licence.", link: "/become-a-trainer" },
    ],
  });
  const allIds = (await prisma.user.findMany({ where: { role: { in: ["USER", "TRAINER"] } }, select: { id: true } })).map((u) => u.id);
  const ann = await prisma.announcement.create({ data: { authorId: admin.id, title: "Welcome to RidePro", body: "Book verified trainers near you, track your progress and learn at your own pace. Happy driving!", audience: "ALL", recipientCount: allIds.length } });
  await prisma.notification.createMany({ data: allIds.map((userId) => ({ userId, type: "ANNOUNCEMENT" as const, title: ann.title, body: ann.body, readAt: new Date() })) });
  await prisma.auditLog.createMany({
    data: [
      { actorId: admin.id, action: "TRAINER_APPLICATION_APPROVED", targetType: "TrainerApplication", metadata: { seed: true, trainer: "Tanvir Hasan" } },
      { actorId: admin.id, action: "TRAINER_APPLICATION_RESUBMISSION", targetType: "TrainerApplication", targetId: app2.id, metadata: { note: "Blurry licence" } },
      { actorId: admin.id, action: "ANNOUNCEMENT_SENT", targetType: "Announcement", targetId: ann.id, metadata: { audience: "ALL" } },
    ],
  });
  await prisma.platformSetting.create({ data: { key: "platform", value: { cancellationWindowHours: 12, platformFeePercent: 10, bookingHorizonDays: 45, minLeadHours: 2 } } });

  console.log("Seed complete.");
  console.log(`  Admin:    ${ADMIN_EMAIL} / (SEED_ADMIN_PASSWORD)`);
  console.log(`  Student:  rahim@ridepro.test / (SEED_DEMO_PASSWORD)`);
  console.log(`  Trainer:  tanvir@ridepro.test / (SEED_DEMO_PASSWORD)`);
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
