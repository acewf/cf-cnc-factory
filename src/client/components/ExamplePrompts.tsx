import { EXAMPLE_PROMPTS } from "../examplePrompts";

export function ExamplePrompts({
  onPick,
  disabled,
}: {
  onPick: (text: string) => void;
  disabled: boolean;
}) {
  return (
    <details open className="border-t border-border px-4 py-2">
      <summary className="cursor-pointer text-xs uppercase tracking-wide text-text-muted">
        Example prompts
      </summary>
      <div className="mt-2 flex flex-wrap gap-2">
        {EXAMPLE_PROMPTS.map((text) => (
          <button
            key={text}
            type="button"
            disabled={disabled}
            onClick={() => onPick(text)}
            className="rounded-full border border-border bg-panel2 px-3 py-1 text-left text-xs text-text-secondary hover:border-accent hover:text-text-primary disabled:opacity-50"
          >
            {text}
          </button>
        ))}
      </div>
    </details>
  );
}
