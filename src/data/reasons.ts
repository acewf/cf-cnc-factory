import type { Reason } from "../domain/types";

// The downtime reason tree (Undrd #362 downtime reasons), English labels only.
export const REASONS: readonly Reason[] = [
  {
    code: "setup",
    parent: null,
    label_en: "Setup / changeover",
    category: "planned_stop",
  },
  {
    code: "tool_change",
    parent: null,
    label_en: "Tool change",
    category: "planned_stop",
  },
  {
    code: "quality_check",
    parent: null,
    label_en: "Quality check",
    category: "planned_stop",
  },
  {
    code: "material",
    parent: null,
    label_en: "Waiting for material",
    category: "unplanned_stop",
  },
  {
    code: "no_operator",
    parent: null,
    label_en: "No operator",
    category: "unplanned_stop",
  },
  {
    code: "breakdown",
    parent: null,
    label_en: "Breakdown",
    category: "unplanned_stop",
  },
  {
    code: "breakdown.mechanical",
    parent: "breakdown",
    label_en: "Mechanical",
    category: "unplanned_stop",
  },
  {
    code: "breakdown.electrical",
    parent: "breakdown",
    label_en: "Electrical",
    category: "unplanned_stop",
  },
  {
    code: "breakdown.cnc_alarm",
    parent: "breakdown",
    label_en: "CNC alarm",
    category: "unplanned_stop",
  },
  {
    code: "planned_maintenance",
    parent: null,
    label_en: "Planned maintenance",
    category: "not_scheduled",
  },
  {
    code: "no_orders",
    parent: null,
    label_en: "No production orders",
    category: "not_scheduled",
  },
];

export function reasonByCode(code: string): Reason | undefined {
  return REASONS.find((r) => r.code === code);
}
