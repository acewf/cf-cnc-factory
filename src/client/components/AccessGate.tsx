import { useState, type FormEvent } from "react";

export function AccessGate({ onGranted }: { onGranted: () => void }) {
  const [passcode, setPasscode] = useState("");
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setFailed(false);
    try {
      const res = await fetch("/api/access", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ passcode }),
      });
      if (res.ok) onGranted();
      else setFailed(true);
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  }

  return (
    <form
      onSubmit={submit}
      className="mx-auto mt-24 flex w-full max-w-sm flex-col gap-3 rounded-lg border border-border bg-panel p-6"
    >
      <h2 className="text-lg font-semibold text-text-primary">Demo access</h2>
      <p className="text-sm text-text-secondary">
        This demo asks for a passcode.
      </p>
      <input
        type="password"
        autoFocus
        value={passcode}
        onChange={(e) => setPasscode(e.target.value)}
        aria-label="Passcode"
        className="rounded-md border border-border bg-input-bg px-3 py-2 text-text-primary outline-none focus:border-accent"
      />
      {failed && (
        <p role="alert" className="text-sm text-bad">
          That passcode did not work.
        </p>
      )}
      <button
        type="submit"
        disabled={busy || passcode.length === 0}
        className="rounded-md bg-accent px-3 py-2 font-medium text-bg disabled:opacity-50"
      >
        Enter
      </button>
    </form>
  );
}
