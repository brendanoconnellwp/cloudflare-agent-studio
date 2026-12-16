import { DurableObject } from "cloudflare:workers";

export type CodeLanguage = "python" | "javascript" | "shell";

export interface CodeRunResult {
  exitCode: number | null;
  stdout: string;
  stderr: string;
  durationMs: number;
  error?: string;
}

const INACTIVITY_MS = 10 * 60 * 1000;
const RUN_TIMEOUT_S = 60;
const MAX_OUTPUT_CHARS = 10_000;

/**
 * One container per chat session (instance name = the session's DO name), so
 * files written in one call are there for the next. Internet is off inside the
 * container; tool output is untrusted and goes back to the model as data.
 */
export class CodeSandbox extends DurableObject<Env> {
  async run(language: CodeLanguage, code: string): Promise<CodeRunResult> {
    const started = Date.now();
    const container = this.ctx.container;
    if (!container) {
      return {
        exitCode: null,
        stdout: "",
        stderr: "",
        durationMs: 0,
        error:
          "Code execution isn't available here: containers are disabled in this environment " +
          "(local dev on Windows, or dev.enable_containers is false). It works once deployed.",
      };
    }
    try {
      if (!container.running) {
        const image = container.images.py;
        if (!image) throw new Error("The sandbox image is not configured.");
        container.start({ image, entrypoint: ["sleep", "infinity"], enableInternet: false });
      }
      await container.setInactivityTimeout(INACTIVITY_MS);

      const argv =
        language === "python" ? ["python3", "-c", code] : language === "javascript" ? ["node", "-e", code] : ["bash", "-lc", code];
      // coreutils timeout also kills child processes.
      const proc = await container.exec(["timeout", "--kill-after=5", String(RUN_TIMEOUT_S), ...argv], { cwd: "/workspace" });
      const out = await proc.output();
      const dec = new TextDecoder();
      const clip = (s: string) => (s.length > MAX_OUTPUT_CHARS ? `…[${s.length - MAX_OUTPUT_CHARS} chars cut]\n${s.slice(-MAX_OUTPUT_CHARS)}` : s);
      return {
        exitCode: out.exitCode,
        stdout: clip(dec.decode(out.stdout)),
        stderr: clip(dec.decode(out.stderr)),
        durationMs: Date.now() - started,
        ...(out.exitCode === 124 ? { error: `Timed out after ${RUN_TIMEOUT_S}s.` } : {}),
      };
    } catch (e) {
      return { exitCode: null, stdout: "", stderr: "", durationMs: Date.now() - started, error: e instanceof Error ? e.message : String(e) };
    }
  }
}
