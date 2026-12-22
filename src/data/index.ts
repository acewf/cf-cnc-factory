import type { Factory } from "../domain/types";
import factoryJson from "./factory.json";
import { REASONS } from "./reasons";
import { DATA_START, FACTORY_NOW } from "./scenario";

export const FACTORY = factoryJson as unknown as Factory;
export { FACTORY_NOW, DATA_START };
export const DEVICE_IDS = FACTORY.devices.map((d) => d.id);
export const LEAF_REASON_CODES: string[] = REASONS.filter(
  (r) => !REASONS.some((x) => x.parent === r.code),
).map((r) => r.code);
