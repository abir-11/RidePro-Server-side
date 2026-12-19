/** Only paths on this website, so nobody can be sent to another site after signing in. */
export function safeNextPath(v: unknown): string | null {
  if (typeof v !== "string" || v.length > 300 || !/^\/(?![/\\])[\w\-./?=&%~+,:]*$/.test(v) || v.startsWith("/api")) return null;
  return v;
}
