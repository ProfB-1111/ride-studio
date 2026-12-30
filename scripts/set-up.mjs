// What the "Set up Ride Studio" workflow does (setup guide, step 5): turns the
// rider's empty Cloudflare Worker into Ride Studio and connects the website.
// Plain Node 20+, no packages.
//
// The Cloudflare key is the same narrow one the Worker updates use: Editor on
// one Worker. It can't create Workers or storage, so the rider makes both.
//
// The repo is public, so its logs are too: print names, never values.
import { readFile, writeFile, appendFile } from "node:fs/promises";
import { execFileSync } from "node:child_process";

const env = (k) => String(process.env[k] || "").trim(); // a phone's paste often adds a space
const TOKEN = env("CLOUDFLARE_API_TOKEN");
const ACCOUNT = env("CLOUDFLARE_ACCOUNT_ID");
const REPO = env("GITHUB_REPOSITORY");
const CF_API = env("CLOUDFLARE_API_BASE") || "https://api.cloudflare.com/client/v4";
const GH_API = env("GITHUB_API_URL") || "https://api.github.com";
const PAUSE = Number(process.env.SET_UP_PAUSE_MS || 5000);
const HOURLY = "13 * * * *";
const SETTINGS_JS = "site/settings.js";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

class Stop extends Error {} // an expected problem, already in plain words

async function say(line) {
  console.log(line);
  if (process.env.GITHUB_STEP_SUMMARY) await appendFile(process.env.GITHUB_STEP_SUMMARY, `${line}\n\n`);
}

// ---------- what the rider saved in GitHub ----------

// RIDE_STUDIO_SETTINGS: the text the guide writes, one "name = value" a line.
function readSettings() {
  const text = env("RIDE_STUDIO_SETTINGS");
  if (!text) throw new Stop("RIDE_STUDIO_SETTINGS isn't saved in GitHub yet (setup guide, step 5).");
  const got = Object.fromEntries(text.split(/\r?\n/).map((l) => /^\s*(\w+)\s*=\s*(.*?)\s*$/.exec(l)).filter(Boolean).map((m) => [m[1], m[2]]));
  const need = (key, ok, problem) => { if (!ok.test(got[key] || "")) throw new Stop(`${problem} Then copy your settings again and save them over RIDE_STUDIO_SETTINGS in GitHub.`); return got[key]; };
  const worker = need("worker", /^https:\/\/[a-z0-9-]+(\.[a-z0-9-]+)+\/?$/i, "Your Worker's address is missing or looks wrong. Fill it in on step 4 of the setup guide.").replace(/\/$/, "");
  const name = need("name", /^[a-z0-9][a-z0-9_-]*$/i, "Your Worker's address should end in .workers.dev. Fill it in on step 4 of the setup guide.");
  const storage = need("storage", /^[0-9a-f]{32}$/i, "Your storage's ID is missing or isn't 32 letters and numbers. Fill it in on step 4 of the setup guide.");
  const spot = got.device === "spot";
  const device = spot
    ? need("spot", /^[A-Za-z0-9]{20,40}$/, "Your SPOT XML Feed ID is missing or looks wrong. Fill it in on step 2 of the setup guide.")
    : need("mapshare", /^[A-Za-z0-9_.-]{2,60}$/, "Your MapShare name is missing or looks wrong. Fill it in on step 2 of the setup guide.");
  const googleKey = got.googlekey || "";
  if (googleKey && !/^[A-Za-z0-9_-]{20,100}$/.test(googleKey)) throw new Stop("Your Google key looks wrong. Copy it again on step 3 of the setup guide, then copy your settings again and save them over RIDE_STUDIO_SETTINGS in GitHub.");
  return { worker, name, storage, spot, device, googleKey, googleMaps: got.map === "google" };
}

// ---------- Cloudflare ----------

async function cf(name, path, init = {}) {
  let res;
  try {
    res = await fetch(`${CF_API}/accounts/${encodeURIComponent(ACCOUNT)}/workers/scripts/${encodeURIComponent(name)}${path}`, {
      ...init, headers: { Authorization: `Bearer ${TOKEN}`, ...init.headers }, signal: AbortSignal.timeout(60000),
    });
  } catch { throw new Stop("Cloudflare didn't answer. Run this again in a few minutes."); }
  if (res.ok) return res;
  const errors = ((await res.json().catch(() => null))?.errors || []).map((e) => `${e.code}: ${e.message}`).join("; ");
  const said = `(Cloudflare said ${res.status}${errors ? `, ${errors}` : ""})`;
  if (res.status === 404) throw new Stop(`Cloudflare has no Worker called "${name}" in this account. Check the Worker's address on step 4 of the setup guide, and CLOUDFLARE_ACCOUNT_ID in GitHub. ${said}`);
  if ((init.method || "GET") === "GET") throw new Stop(`Cloudflare didn't accept the key. The usual causes: it was copied incompletely, it's for a different Worker, it isn't set to Editor, or the Account ID is wrong. ${said}`);
  throw Object.assign(new Stop(`Cloudflare didn't take the change. ${said}`), { errors });
}
const cfResult = async (...a) => (await (await cf(...a)).json()).result;
const asJson = (method, body) => ({ method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

// A Worker that already does something else must never be replaced.
async function refuseOtherWorkers(name) {
  const code = await (await cf(name, "/content/v2")).text();
  if (!/Hello,? World/i.test(code) && !/^ \* Ride Studio — Cloudflare Worker/m.test(code)) throw new Stop(`The Worker "${name}" already has other code in it, so nothing was changed. Make a new one for Ride Studio (setup guide, step 4).`);
}

// The settings this run brings, and the ones it replaces.
function newBindings(s) {
  const out = [{ type: "kv_namespace", name: "RIDES", namespace_id: s.storage }];
  const gone = [];
  const text = (name, value) => out.push({ type: "plain_text", name, text: value });
  const secret = (name, value) => { if (value) out.push({ type: "secret_text", name, text: value }); };
  if (s.spot) { text("SPOT_FEED_ID", s.device); secret("SPOT_FEED_PASSWORD", env("SPOT_FEED_PASSWORD")); gone.push("MAPSHARE_ID", "MAPSHARE_PASSWORD"); }
  else { text("MAPSHARE_ID", s.device); secret("MAPSHARE_PASSWORD", env("MAPSHARE_PASSWORD")); gone.push("SPOT_FEED_ID", "SPOT_FEED_PASSWORD"); }
  if (s.googleKey) { text(s.googleMaps ? "GOOGLE_MAPS_KEY" : "GOOGLE_DRIVE_KEY", s.googleKey); gone.push(s.googleMaps ? "GOOGLE_DRIVE_KEY" : "GOOGLE_MAPS_KEY"); }
  secret("ADMIN_PASSWORD", env("ADMIN_PASSWORD"));
  secret("GITHUB_TOKEN", env("RIDE_STUDIO_TOKEN"));
  return { out, gone };
}

async function setUpWorker(s) {
  const code = await readFile("worker/worker.js", "utf8");
  await refuseOtherWorkers(s.name);
  const now = await cfResult(s.name, "/settings");
  const had = now.bindings || [];
  const rides = had.find((b) => b.name === "RIDES");
  if (rides && rides.namespace_id !== s.storage) throw new Stop("This Worker is already connected to a different storage, which may have rides in it, so nothing was changed. Check the storage's ID on step 4 of the setup guide.");
  if (!env("ADMIN_PASSWORD") && !had.some((b) => b.name === "ADMIN_PASSWORD")) throw new Stop("ADMIN_PASSWORD isn't saved in GitHub yet (setup guide, step 5). Nothing was changed.");

  const { out, gone } = newBindings(s);
  const replaced = new Set([...out.map((b) => b.name), ...gone]);
  const metadata = {
    main_module: "worker.js",
    // Without a date Cloudflare would fall back to its oldest behaviour.
    compatibility_date: now.compatibility_date || new Date().toISOString().slice(0, 10),
    compatibility_flags: now.compatibility_flags || [],
    ...(now.observability ? { observability: now.observability } : {}),
    // Anything else on the Worker (a Garmin Connect key, say) stays.
    bindings: [...out, ...had.filter((b) => !replaced.has(b.name)).map((b) => ({ type: "inherit", name: b.name }))],
  };
  const form = new FormData();
  form.set("metadata", new Blob([JSON.stringify(metadata)], { type: "application/json" }));
  form.set("worker.js", new File([code], "worker.js", { type: "application/javascript+module" }));
  try { await cf(s.name, "", { method: "PUT", body: form }); }
  catch (err) {
    if (/kv|namespace/i.test(err.errors || "")) throw new Stop(`Cloudflare doesn't know that storage. Check the storage's ID on step 4 of the setup guide. ${err.message}`);
    throw err;
  }
  await say(`✅ Your Worker has Ride Studio's code, its storage and these settings: ${out.map((b) => b.name).join(", ")}.`);

  // SPOT keeps only 7 days, so the Worker looks every hour by itself.
  if (s.spot) {
    const crons = ((await cfResult(s.name, "/schedules"))?.schedules || []).map((x) => x.cron);
    if (!crons.length) await cf(s.name, "/schedules", asJson("PUT", [{ cron: HOURLY }]));
    await say("✅ It checks SPOT every hour.");
  }
  if (new URL(s.worker).hostname.endsWith(".workers.dev") && !(await cfResult(s.name, "/subdomain"))?.enabled) {
    await cf(s.name, "/subdomain", asJson("POST", { enabled: true }));
  }
}

// ---------- does it answer? ----------

async function ask(url, headers = {}) {
  try {
    const res = await fetch(url, { headers, cache: "no-store", signal: AbortSignal.timeout(20000) });
    return { status: res.status, body: await res.json().catch(() => null) };
  } catch { return { status: 0, body: null }; }
}

// New code and passwords take a little while to reach everywhere.
async function checkWorker(s) {
  const pw = env("ADMIN_PASSWORD");
  let problem = "";
  for (let i = 0; i < 24; i++) {
    if (i) await sleep(PAUSE);
    const { status, body } = await ask(`${s.worker}/config?check=${Date.now()}`);
    if (status !== 200 || typeof body?.storage !== "boolean") { problem = `Your Worker's address doesn't answer as Ride Studio (${status || "no answer"}). Check the address on step 4 of the setup guide.`; continue; }
    if (!body.storage || !body.adminPassword) { problem = `The Worker answers, but without its ${body.storage ? "password" : "storage"}. Run this again in a few minutes.`; continue; }
    if (pw && (await ask(`${s.worker}/admin/check`, { Authorization: `Bearer ${pw}` })).status !== 200) { problem = "The Worker answers, but doesn't take your admin password. Use only plain letters, numbers and symbols, save it over ADMIN_PASSWORD in GitHub, and run this again."; continue; }
    await say("✅ It answers.");
    return;
  }
  throw new Stop(problem);
}

// ---------- the website ----------

const git = (...a) => execFileSync("git", a, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
const github = (path, token, init = {}) => fetch(`${GH_API}/repos/${REPO}${path}`, {
  ...init, signal: AbortSignal.timeout(30000),
  headers: { Authorization: `Bearer ${token}`, Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28", ...init.headers },
}).catch(() => ({ ok: false, status: 0 }));

async function connectWebsite(s) {
  const text = `// Ride Studio's settings: the address of your Cloudflare Worker, and your
// MapShare name (used for the "Garmin MapShare" backup link on your map).
// "Set up Ride Studio" wrote this (setup guide, step 5).
window.TRACKER_SETTINGS = {
  workerUrl: ${JSON.stringify(s.worker)},
  mapshareId: ${JSON.stringify(s.spot ? "" : s.device)},
};
`;
  if ((await readFile(SETTINGS_JS, "utf8").catch(() => "")) !== text) {
    await writeFile(SETTINGS_JS, text);
    git("config", "user.name", "tracker-updates");
    git("config", "user.email", "41898282+github-actions[bot]@users.noreply.github.com");
    git("add", SETTINGS_JS);
    git("commit", "-q", "-m", "Connect the website to the Worker");
    try { git("push", "-q", "origin", "HEAD"); }
    catch { throw new Stop("GitHub didn't save the website's settings file. Run this again."); }
  }
  // A push from a workflow doesn't publish the website by itself.
  const pages = await github("/pages/builds", env("GITHUB_TOKEN"), { method: "POST" });
  if (pages.status === 404) throw new Stop("Your Worker is ready, but your website isn't turned on yet. In GitHub: Settings → Pages → Branch: main and / (root) → Save.");
  await say(pages.ok ? "✅ Your website is connected. It shows in about a minute." : "Your website is connected. GitHub may take a few minutes to show it.");
}

// The rider's own token starts "Update Worker" as a check that changes
// nothing: only starting a job shows that it's allowed to.
async function tryOneTap() {
  const token = env("RIDE_STUDIO_TOKEN");
  if (!token) return say("One-tap updates are off: RIDE_STUDIO_TOKEN isn't saved in GitHub. Add it and run this again when you like.");
  const res = await github("/actions/workflows/update-worker.yml/dispatches", token, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ref: env("GITHUB_REF_NAME") || "main", inputs: { what: "Only check, change nothing" } }),
  });
  if (res.ok) return say("✅ One-tap updates work.");
  await say(`⚠️ Everything else is ready, but one-tap updates aren't: GitHub ${res.status === 401 ? "didn't accept" : "won't let this copy use"} your token (${res.status || "no answer"}). Check its Repository access (this copy) and Actions: Read and write, save it over RIDE_STUDIO_TOKEN, and run this again.`);
}

try {
  if (!TOKEN || !ACCOUNT) throw new Stop(`${!TOKEN ? "CLOUDFLARE_API_TOKEN" : "CLOUDFLARE_ACCOUNT_ID"} isn't saved in GitHub yet (setup guide, step 5). Nothing was changed.`);
  const s = readSettings();
  await setUpWorker(s);
  await checkWorker(s);
  await connectWebsite(s);
  await tryOneTap();
  await say("**Done.** Go back to the setup guide and tap Check this step.");
} catch (err) {
  await say(`❌ ${err instanceof Stop ? err.message : `Something unexpected went wrong (${err.name}). Run this again; if it happens twice, use Help and feedback in the guide.`}`);
  process.exitCode = 1;
}
