import { stepStatuses, type ActiveReport } from "../../state";

export function ReportProgress({ active }: { active: ActiveReport }) {
  return (
    <div>
      <ol className="flex flex-col gap-1">
        {stepStatuses(active).map((s, i) => (
          <li
            key={s.id}
            data-status={s.status}
            className="flex items-center gap-2 text-xs text-text-muted data-[status=complete]:text-text-secondary data-[status=error]:text-bad data-[status=running]:text-accent"
          >
            <span
              aria-hidden="true"
              className="grid size-4 place-items-center rounded-full border border-current text-[10px] data-[status=complete]:bg-good-dim"
              data-status={s.status}
            >
              {s.status === "complete"
                ? "✓"
                : s.status === "error"
                  ? "!"
                  : i + 1}
            </span>
            <span>{s.label}</span>
            <span className="sr-only">{s.status}</span>
          </li>
        ))}
      </ol>
      <p className="mt-2 text-xs text-text-muted">{active.message}</p>
    </div>
  );
}
