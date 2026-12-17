import { cached } from "~/lib/cache";
import { prisma } from "~/lib/prisma";
import { mimeForKey, readStoredFile } from "~/lib/storage";

// Course photos are public marketing images. Only keys in the course-images folder are served here.
export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  if (!/^[a-z0-9]{10,40}$/i.test(id)) return new Response(null, { status: 404 });
  const c = await cached(`course-image:${id}`, 120, ["Course"], () => prisma.course.findFirst({ where: { id, deletedAt: null }, select: { imageKey: true } }));
  if (!c?.imageKey?.startsWith("course-images/")) return new Response(null, { status: 404 });
  try {
    const buf = await readStoredFile(c.imageKey);
    return new Response(new Uint8Array(buf), { headers: { "Content-Type": mimeForKey(c.imageKey), "Cache-Control": "public, max-age=86400", "X-Content-Type-Options": "nosniff" } });
  } catch {
    return new Response(null, { status: 404 });
  }
}
