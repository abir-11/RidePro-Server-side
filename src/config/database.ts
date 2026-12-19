import { PrismaClient } from "@prisma/client";
import { modelWritten } from "~/shared/cache";

const globalForPrisma = globalThis as unknown as { prisma?: PrismaClient };

const base =
  globalForPrisma.prisma ??
  new PrismaClient({ log: process.env.NODE_ENV === "development" ? ["warn", "error"] : ["error"] });

if (process.env.NODE_ENV !== "production") globalForPrisma.prisma = base;

const WRITES = new Set(["create", "createMany", "createManyAndReturn", "update", "updateMany", "updateManyAndReturn", "upsert", "delete", "deleteMany"]);

/** Bookkeeping columns that no cached data contains. Changing only these keeps the cache. */
const UNCACHED: Record<string, string[]> = { User: ["lastLoginAt"], Booking: ["reminderSentAt"] };

const onlyBookkeeping = (model: string, args: unknown) => {
  const data = (args as { data?: object }).data;
  return !!data && !!UNCACHED[model] && Object.keys(data).every((k) => UNCACHED[model]!.includes(k));
};

/** Every write tells the cache which model changed, so no route has to remember to. */
export const prisma = base.$extends({
  query: {
    $allModels: {
      async $allOperations({ model, operation, args, query }) {
        const result = await query(args);
        if (WRITES.has(operation) && !onlyBookkeeping(model, args)) await modelWritten(model);
        return result;
      },
    },
  },
}) as unknown as PrismaClient;

export type Tx = Omit<PrismaClient, "$connect" | "$disconnect" | "$on" | "$transaction" | "$extends">;
