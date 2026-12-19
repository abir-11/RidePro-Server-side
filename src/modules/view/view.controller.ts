import type { Role } from "@prisma/client";
import type { NextFunction, Request, Response } from "express";
import { optionalAuth, requireAuth } from "~/middlewares/auth.middleware";
import { notFound } from "~/shared/errors";
import { controller, ok, PRIVATE, queryOf } from "~/shared/http";
import { views } from "./view.service";
import type { viewQuerySchema } from "./view.validation";

type AnyView = { access: "public" | "optional" | Role[]; load: (me: unknown, q: Record<string, string>) => Promise<unknown> };

function findView(name: string): AnyView {
  if (!Object.hasOwn(views, name)) throw notFound("Unknown view.");
  return (views as unknown as Record<string, AnyView>)[name]!;
}

/** Each view names the roles that may open it. */
export function checkAccess(req: Request<Record<string, string>>, res: Response, next: NextFunction) {
  const { access } = findView(req.params.name!);
  if (access === "public") return next();
  return (access === "optional" ? optionalAuth : requireAuth(...access))(req, res, next);
}

/** The data one website screen needs. Public views never learn who is asking. */
export const load = controller(async (req) => {
  const view = findView(req.params.name!);
  const me = view.access === "public" ? null : (req.user ?? null);
  return ok(await view.load(me, queryOf<typeof viewQuerySchema>(req)), undefined, { headers: PRIVATE });
});
