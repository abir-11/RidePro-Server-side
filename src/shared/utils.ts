export function slugify(input: string) {
  return input
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^\w\s-]/g, "")
    .trim()
    .replace(/[\s_-]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

export function formatBDT(amount: number | string | { toString(): string }) {
  const n = typeof amount === "number" ? amount : Number(amount.toString());
  return `৳${n.toLocaleString("en-US", { maximumFractionDigits: 0 })}`;
}

export function initials(name: string) {
  return name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((p) => p[0]!.toUpperCase())
    .join("");
}

export function toNumber(d: { toString(): string } | number | null | undefined) {
  if (d == null) return 0;
  return typeof d === "number" ? d : Number(d.toString());
}
