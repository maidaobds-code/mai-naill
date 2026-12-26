// Runs every *-check test: `npm test`, or `npm test -- catalog staff` for some.
// Browser tests need the app, so this builds it into its own folder and starts
// it on a free port (set QA_BASE_URL to use a running one). APIs are mocked.
import { spawn } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";

const folder = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(folder, "../..");
const filters = process.argv.slice(2);
const tests = fs.readdirSync(folder).filter((name) => /check\.(mjs|cjs)$/.test(name) && (!filters.length || filters.some((text) => name.includes(text))));
const needsApp = (name) => fs.readFileSync(path.join(folder, name), "utf8").includes("ui-test-env.cjs");
const env = { ...process.env };
let server;

function stopServer() {
  if (!server?.pid) return;
  server.kill();
  server = null;
}

const next = (args) => spawn(process.execPath, ["node_modules/next/dist/bin/next", ...args], { cwd: root, env: { ...process.env, NEXT_DIST_DIR: ".next-verify", NEXT_TELEMETRY_DISABLED: "1" }, windowsHide: true });

function buildApp() {
  return new Promise((resolve, reject) => {
    let output = "";
    const build = next(["build", "--webpack"]);
    for (const stream of [build.stdout, build.stderr]) stream.on("data", (chunk) => { output = (output + chunk).slice(-4000); });
    build.on("close", (code) => (code === 0 ? resolve() : reject(new Error(`The test app did not build:\n${output}`))));
  });
}

async function startServer() {
  const port = await new Promise((resolve) => { const probe = net.createServer().listen(0, "127.0.0.1", () => { const { port: free } = probe.address(); probe.close(() => resolve(free)); }); });
  env.QA_BASE_URL = `http://127.0.0.1:${port}`;
  let output = "";
  server = next(["start", "-H", "127.0.0.1", "-p", String(port)]);
  for (const stream of [server.stdout, server.stderr]) stream.on("data", (chunk) => { output = (output + chunk).slice(-4000); });
  const deadline = Date.now() + 60_000;
  while (!await fetch(env.QA_BASE_URL, { signal: AbortSignal.timeout(10_000) }).then((response) => response.ok, () => false)) {
    if (server.exitCode !== null || Date.now() > deadline) throw new Error(`The test app did not start:\n${output}`);
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
}

function run(name) {
  return new Promise((resolve) => {
    let output = "";
    const child = spawn(process.execPath, [path.join("artifacts/booking-qa", name)], { cwd: root, env, windowsHide: true });
    const timer = setTimeout(() => { output += "\nTimed out after 120 s"; child.kill(); }, 120_000);
    for (const stream of [child.stdout, child.stderr]) stream.on("data", (chunk) => { output += chunk; });
    child.on("close", (code) => { clearTimeout(timer); console.log(`${code === 0 ? "PASS" : "FAIL"} ${name}`); resolve({ name, ok: code === 0, output }); });
  });
}

async function runPool(names, size) {
  const queue = [...names];
  const results = [];
  await Promise.all(Array.from({ length: size }, async () => { while (queue.length) results.push(await run(queue.shift())); }));
  return results;
}

process.on("SIGINT", () => { stopServer(); process.exit(130); });
const uiTests = tests.filter(needsApp);
try {
  const ownApp = uiTests.length > 0 && !env.QA_BASE_URL;
  const [results] = await Promise.all([runPool(tests.filter((name) => !needsApp(name)), 3), ownApp ? buildApp() : null]);
  if (uiTests.length) {
    if (ownApp) await startServer();
    results.push(...await runPool(uiTests, 3));
  }
  const failed = results.filter((result) => !result.ok);
  for (const { name, output } of failed) console.log(`\n--- ${name}\n${output.trim().slice(-2500)}`);
  console.log(`\n${results.length - failed.length}/${results.length} passed`);
  process.exitCode = failed.length || !results.length ? 1 : 0;
} finally {
  stopServer();
}
