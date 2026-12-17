import { cached } from "~/lib/cache";
import { prisma } from "~/lib/prisma";
import { mimeForKey, readStoredFile } from "~/lib/storage";

// Avatars are public profile images (not private documents). Only image keys in
// the avatars folder are ever served here.
export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  if (!/^[a-z0-9]{10,40}$/i.test(id)) return new Response(null, { status: 404 });
  const user = await cached(`avatar:${id}`, 120, ["User"], () => prisma.user.findUnique({ where: { id }, select: { avatarKey: true, deletedAt: true } }));
  if (!user?.avatarKey || user.deletedAt || !user.avatarKey.startsWith("avatars/")) return new Response(null, { status: 404 });
  try {
    const buf = await readStoredFile(user.avatarKey);
    return new Response(new Uint8Array(buf), {
      headers: { "Content-Type": mimeForKey(user.avatarKey), "Cache-Control": "public, max-age=300", "X-Content-Type-Options": "nosniff" },
    });
  } catch {
    return new Response(null, { status: 404 });
  }
}
