// Which browser origins may open an agent WebSocket or POST to the API. Pure.
// ALLOWED_ORIGINS is a comma-separated list of origins; a trailing `:*` on an
// entry allows any port (`http://localhost:*`).

export function originAllowed(
  origin: string | null,
  allowList: string | undefined,
): boolean {
  if (!origin || !allowList) return false;
  return allowList
    .split(",")
    .map((e) => e.trim())
    .filter(Boolean)
    .some((entry) => {
      if (entry.endsWith(":*")) {
        const base = entry.slice(0, -2);
        return (
          origin === base ||
          (origin.startsWith(`${base}:`) &&
            /^\d{1,5}$/.test(origin.slice(base.length + 1)))
        );
      }
      return origin === entry;
    });
}
