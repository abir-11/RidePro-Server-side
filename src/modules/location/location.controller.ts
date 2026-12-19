import { bodyOf, controller, created, ok, userOf } from "~/shared/http";
import * as locations from "./location.service";
import type { locationSchema, locationUpdateSchema } from "./location.validation";

export const tree = controller(async () => ok(await locations.getLocationTree()));

export const create = controller(async (req) => created(await locations.createLocation(userOf(req), bodyOf<typeof locationSchema>(req))));

export const update = controller(async (req) => ok(await locations.updateLocation(userOf(req), req.params.level!, req.params.id!, bodyOf<typeof locationUpdateSchema>(req))));
