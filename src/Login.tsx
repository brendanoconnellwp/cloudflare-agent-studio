import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { AUTH_REQUIRED_EVENT } from "./api";
import { BrandMark } from "./icons";

type AuthState = "loading" | "ok" | "login" | "no-password";

/** Shows the studio once signed in; otherwise the password screen. */
export function AuthGate({ children }: { children: ReactNode }) {
  const [state, setState] = useState<AuthState>("loading");

  useEffect(() => {
    fetch("/api/auth/me")
      .then((r) => r.json() as Promise<{ auth: AuthState }>)
      .then((d) => setState(d.auth))
      .catch(() => setState("login"));
    // Any API call that comes back 401 (session expired, password changed) sends us here.
    const onRequired = (e: Event) => setState(((e as CustomEvent).detail as AuthState) ?? "login");
    window.addEventListener(AUTH_REQUIRED_EVENT, onRequired);
    return () => window.removeEventListener(AUTH_REQUIRED_EVENT, onRequired);
  }, []);

  if (state === "loading") return <div className="h-dvh bg-canvas" />;
  if (state === "ok") return <>{children}</>;
  return <LoginScreen noPassword={state === "no-password"} onDone={() => setState("ok")} />;
}

function LoginScreen({ noPassword, onDone }: { noPassword: boolean; onDone: () => void }) {
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError("");
    const res = await fetch("/api/auth/login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ password }),
    }).catch(() => null);
    setBusy(false);
    if (res?.ok) return onDone();
    const data = (await res?.json().catch(() => ({}))) as { error?: string } | undefined;
    setError(data?.error ?? "Could not reach the studio.");
  }

  return (
    <div className="flex h-dvh items-center justify-center bg-canvas p-6">
      <div className="panel w-full max-w-sm p-7">
        <div className="mb-6 flex items-center gap-2.5">
          <BrandMark size={28} />
          <div className="text-[15px] font-semibold tracking-[-0.01em]">Agent Studio</div>
        </div>
        {noPassword ? (
          <div className="space-y-3 text-[13px] text-zinc-600 dark:text-zinc-400">
            <p className="font-medium text-zinc-900 dark:text-zinc-100">Set an admin password to open the studio.</p>
            <p>
              This install has no <code className="font-mono">ADMIN_PASSWORD</code>, so it only opens on localhost. Add one in the
              Cloudflare dashboard (Workers &amp; Pages → agent-studio → Settings → Variables and Secrets, type <em>Secret</em>) or run:
            </p>
            <pre className="rounded-md bg-zinc-100 px-3 py-2 font-mono text-[12px] dark:bg-zinc-900">npx wrangler secret put ADMIN_PASSWORD</pre>
            <p>Then reload this page.</p>
          </div>
        ) : (
          <form onSubmit={submit} className="space-y-4">
            <label className="block">
              <span className="label">Admin password</span>
              <input
                className="field mt-1.5 w-full"
                type="password"
                autoComplete="current-password"
                autoFocus
                value={password}
                onChange={(e) => setPassword(e.target.value)}
              />
            </label>
            {error && <p className="text-[12px] text-red-600 dark:text-red-400">{error}</p>}
            <button className="btn-primary w-full justify-center" disabled={busy || !password}>
              {busy ? "Signing in…" : "Sign in"}
            </button>
          </form>
        )}
      </div>
    </div>
  );
}

export async function signOut() {
  await fetch("/api/auth/logout", { method: "POST" }).catch(() => undefined);
  window.location.reload();
}
