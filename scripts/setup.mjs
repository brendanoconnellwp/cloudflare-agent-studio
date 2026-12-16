#!/usr/bin/env node
// Agent Studio installer (the command-line alternative to the Deploy to Cloudflare
// button). Safe to re-run: every step checks before it creates.
//
//   pnpm run setup            install into the Cloudflare account you're logged in to
//   pnpm run setup --local    prepare local dev (.dev.vars + local D1 migrations)
//
// Remote steps: queue -> build + deploy (creates the D1 database) -> migrations
// -> SECRETS_KEY and ADMIN_PASSWORD (generated once, never replaced).
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const QUEUE = "agent-studio-tasks";

const args = new Set(process.argv.slice(2));
const local = args.has("--local");

const c = { dim: "\x1b[2m", green: "\x1b[32m", yellow: "\x1b[33m", red: "\x1b[31m", bold: "\x1b[1m", reset: "\x1b[0m" };
const step = (m) => console.log(`\n${c.bold}› ${m}${c.reset}`);
const ok = (m) => console.log(`  ${c.green}✓${c.reset} ${m}`);
const warn = (m) => console.log(`  ${c.yellow}!${c.reset} ${m}`);
function fail(m) {
  console.error(`\n${c.red}✗ ${m}${c.reset}`);
  process.exit(1);
}

/** Runs a command from the repo root. `capture` returns stdout instead of streaming it. */
function run(cmd, { capture = false, input, allowFail = false } = {}) {
  const res = spawnSync(cmd, {
    cwd: root,
    shell: true,
    encoding: "utf8",
    input,
    stdio: capture || input !== undefined ? ["pipe", "pipe", "pipe"] : "inherit",
  });
  if (res.status !== 0 && !allowFail) {
    if (capture || input !== undefined) process.stderr.write(`${res.stdout ?? ""}${res.stderr ?? ""}`);
    fail(`Command failed: ${cmd}`);
  }
  return { ok: res.status === 0, out: `${res.stdout ?? ""}`, err: `${res.stderr ?? ""}` };
}
const wrangler = (a, o) => run(`pnpm exec wrangler ${a}`, o);

const newKey = () => randomBytes(32).toString("base64");
const newPassword = () => randomBytes(18).toString("base64url");

// ---------------------------------------------------------------- local

if (local) {
  step("Local dev setup");
  const file = join(root, ".dev.vars");
  let body = existsSync(file) ? readFileSync(file, "utf8") : readFileSync(join(root, ".dev.vars.example"), "utf8");
  if (/^SECRETS_KEY=.+$/m.test(body)) ok(".dev.vars already has SECRETS_KEY");
  else {
    body = /^SECRETS_KEY=.*$/m.test(body) ? body.replace(/^SECRETS_KEY=.*$/m, `SECRETS_KEY=${newKey()}`) : `${body.trimEnd()}\nSECRETS_KEY=${newKey()}\n`;
    ok("generated SECRETS_KEY in .dev.vars");
  }
  if (!/^ADMIN_PASSWORD=/m.test(body)) body = `${body.trimEnd()}\nADMIN_PASSWORD=\n`;
  writeFileSync(file, body);
  ok("ADMIN_PASSWORD left empty: the login is skipped on localhost (set one in .dev.vars to try it)");
  step("Applying migrations to the local database");
  run("pnpm run db:migrate:local");
  console.log(`\n${c.green}${c.bold}Ready.${c.reset} Run ${c.bold}pnpm dev${c.reset} and open the URL it prints.`);
  console.log(`${c.dim}Workers AI and AI Search run against your real account even in dev, so run \`npx wrangler login\` if you haven't.${c.reset}`);
  process.exit(0);
}

// ---------------------------------------------------------------- remote

step("Checking your Cloudflare login");
const who = wrangler("whoami", { capture: true, allowFail: true });
if (!who.ok || /not authenticated|You are not logged in/i.test(who.out + who.err)) {
  fail("Not logged in. Run `npx wrangler login` (or set CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID), then re-run.");
}
const account = (who.out.match(/│\s*(.+?)\s*│\s*([0-9a-f]{32})\s*│/) ?? [])[1];
ok(account ? `Logged in. Account: ${account}` : "Logged in.");
if (!process.env.CLOUDFLARE_ACCOUNT_ID && (who.out.match(/[0-9a-f]{32}/g) ?? []).length > 1) {
  warn("You have access to several accounts. Set CLOUDFLARE_ACCOUNT_ID to choose which one to install into.");
}

step(`Queue "${QUEUE}"`);
const q = wrangler(`queues create ${QUEUE}`, { capture: true, allowFail: true });
if (q.ok) ok("created");
else if (/already (exists|taken)|11009/i.test(q.out + q.err)) ok("already exists");
else fail(`Couldn't create the queue:\n${q.out}${q.err}`);

step("Building and deploying (creates the D1 database on first run, then applies migrations)");
if (!run("docker info", { capture: true, allowFail: true }).ok) {
  fail("Docker isn't running. Deploying builds the code-execution container image with Docker. Start Docker and re-run.");
}
const res = spawnSync("pnpm run deploy", { cwd: root, shell: true, encoding: "utf8", stdio: ["inherit", "pipe", "inherit"] });
process.stdout.write(res.stdout ?? "");
if (res.status !== 0) fail("Deploy failed.");
const studioUrl = (res.stdout.match(/https:\/\/[^\s]+\.workers\.dev/) ?? [])[0] ?? "";

step("Secrets");
const list = wrangler("secret list --format json -c wrangler.jsonc", { capture: true, allowFail: true });
let existing = [];
try {
  existing = JSON.parse(list.out.slice(list.out.indexOf("["))).map((s) => s.name);
} catch {
  fail(`Couldn't list the Worker's secrets:\n${list.out}${list.err}`);
}
if (existing.includes("SECRETS_KEY")) ok("SECRETS_KEY already set (left alone: changing it would make stored secrets unreadable)");
else {
  wrangler("secret put SECRETS_KEY -c wrangler.jsonc", { input: newKey() });
  ok("generated SECRETS_KEY");
}
let password = "";
if (existing.includes("ADMIN_PASSWORD")) ok("ADMIN_PASSWORD already set");
else {
  password = newPassword();
  wrangler("secret put ADMIN_PASSWORD -c wrangler.jsonc", { input: password });
  ok("generated ADMIN_PASSWORD");
}

console.log(`\n${c.green}${c.bold}Installed.${c.reset}${studioUrl ? ` Studio: ${c.bold}${studioUrl}${c.reset}` : ""}`);
if (password) {
  console.log(`\n  Admin password: ${c.bold}${password}${c.reset}`);
  console.log(`  ${c.dim}Shown once. Change it any time with: npx wrangler secret put ADMIN_PASSWORD${c.reset}`);
}
console.log(`
Next:
  1. Sign in, then open ${c.bold}Setup${c.reset} in the studio to confirm every check is green.
  2. Optional: put Cloudflare Access in front of the studio as well, with a Bypass policy for ${c.bold}/hooks/*${c.reset}.
  3. Email triggers only: Email Routing → route the address to the ${c.bold}agent-studio${c.reset} Worker.
`);
