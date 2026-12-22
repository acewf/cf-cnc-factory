// The optional `device_id` of a fleet-wide tool is applied only when the user's
// last message names that machine: Llama otherwise fills it with a machine it
// picked itself and narrows the answer. Pure.

import type { DeviceId } from "./domain/types";

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** true when `text` names the machine by id ("cnc-02", "cnc 02", "cnc02",
 *  "cnc #2") or by name ("Lathe 2", "LATHE 02", "lathe #2", "mill-turn 1"),
 *  case-insensitive, whole numbers only. */
export function mentionsDevice(
  text: string,
  device: { id: string; name: string },
): boolean {
  const patterns: string[] = [];
  const id = /^([a-z]+)[\s_-]*0*(\d+)$/i.exec(device.id);
  if (id) patterns.push(`${escape(id[1])}[\\s#_-]*0*${id[2]}`);
  else patterns.push(escape(device.id));
  const words = device.name.trim().split(/[\s-]+/);
  const num = /^\d+$/.test(words[words.length - 1]) ? words.pop() : null;
  const head = words.map(escape).join("[\\s-]*");
  patterns.push(num ? `${head}[\\s#-]*0*${num}` : head);
  return patterns.some((p) =>
    new RegExp(`(?<![A-Za-z0-9])${p}(?![0-9])`, "i").test(text),
  );
}

export interface DeviceFilter {
  device_id: DeviceId | undefined;
  /** the id that was dropped, when the user did not name that machine */
  ignored?: DeviceId;
}

/** Apply `requested` only when the user's last message names it. With no text
 *  (a test, no chat) the filter is applied as given. */
export function guardDevice(
  requested: DeviceId | undefined,
  text: string | undefined,
  devices: readonly { id: string; name: string }[],
): DeviceFilter {
  if (!requested || text === undefined) return { device_id: requested };
  const d = devices.find((x) => x.id === requested);
  if (d && mentionsDevice(text, d)) return { device_id: requested };
  return { device_id: undefined, ignored: requested };
}

const STARTS_FOLLOW_UP = /^\s*(and|also)\b|^\s*(what|how) about\b/i;
const NAMES_SAME_MACHINE = /\b(that|this|the same) machine\b/i;
const REFERENCE_WORD = /\b(it|its|there)\b/i;

/** A follow-up starts with and/also/what about/how about, or says "that
 *  machine", or is short (4 words at most) with a reference word ("Explain
 *  it", "Show stops there"); a long fresh question with "it" in it is not. */
function isFollowUp(text: string): boolean {
  if (STARTS_FOLLOW_UP.test(text) || NAMES_SAME_MACHINE.test(text)) return true;
  const words = text.trim().split(/\s+/).filter(Boolean);
  return words.length <= 4 && REFERENCE_WORD.test(text);
}

/** The text a machine may be named in: the current message, plus the previous
 *  one only when the current names no machine and reads as a follow-up ("And
 *  its OEE?"), so a fresh fleet question does not inherit an old machine. */
export function deviceContext(
  previous: string,
  current: string,
  devices: readonly { id: string; name: string }[],
): string {
  if (devices.some((d) => mentionsDevice(current, d))) return current;
  return isFollowUp(current) ? `${previous}\n${current}` : current;
}
