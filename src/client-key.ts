// The network a request comes from, as one string: an IPv4 address, or the
// /64 of an IPv6 address (one subscriber holds a whole /64, so counting single
// addresses would let them hold billions of "clients"). Pure.

const V4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;
const GROUP = /^[0-9a-f]{1,4}$/;

function v4(s: string): string | null {
  const m = V4.exec(s);
  if (!m || m.slice(1).some((o) => Number(o) > 255)) return null;
  return m.slice(1).map(Number).join(".");
}

export function clientKey(ip: string | null | undefined): string {
  const s = (ip ?? "").trim().toLowerCase().split("%")[0];
  if (!s) return "unknown";
  if (!s.includes(":")) return v4(s) ?? "unknown";
  let text = s;
  const tail = /^(.*:)(\d{1,3}(?:\.\d{1,3}){3})$/.exec(s);
  if (tail) {
    const addr = v4(tail[2]);
    if (!addr) return "unknown";
    if (tail[1] === "::ffff:" || tail[1] === "0:0:0:0:0:ffff:") return addr;
    const [a, b, c, d] = addr.split(".").map(Number);
    text = `${tail[1]}${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`;
  }
  const halves = text.split("::");
  if (halves.length > 2) return "unknown";
  const head = halves[0] ? halves[0].split(":") : [];
  const rest = halves.length === 2 && halves[1] ? halves[1].split(":") : [];
  const fill = 8 - head.length - rest.length;
  if (halves.length === 1 ? fill !== 0 : fill < 1) return "unknown";
  const groups = [...head, ...Array<string>(fill).fill("0"), ...rest];
  if (groups.length !== 8 || !groups.every((g) => GROUP.test(g))) {
    return "unknown";
  }
  return `v6:${groups
    .slice(0, 4)
    .map((g) => g.padStart(4, "0"))
    .join(":")}`;
}

/** The coarser network of a `clientKey`: an IPv6 /64 widens to its /48 (a
 *  subscriber may hold many /64s of one /48); an IPv4 address is its own. */
export function coarseKey(key: string): string {
  if (!key.startsWith("v6:")) return key;
  return `v6/48:${key.split(":").slice(1, 4).join(":")}`;
}
