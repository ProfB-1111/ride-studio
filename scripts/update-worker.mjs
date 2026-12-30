// Puts new code into the live Cloudflare Worker, and nothing else. Used by the
// "Update Worker" workflow; plain Node 20+, no packages.
//
//   node scripts/update-worker.mjs save <file>    write the code that is live now to <file>
//   node scripts/update-worker.mjs check <file>   compare <file> with the live code; changes nothing
//   node scripts/update-worker.mjs put <file>     make <file> the live code
//
// "put" uses Cloudflare's "Replace Worker Script Content", which leaves the
// storage binding, secrets, variables and cron triggers alone. (`wrangler
// deploy` doesn't: it drops whatever was set in the dashboard but isn't in its
// config file.) It still looks at the settings and the Worker's answers before
// and after, and puts the old version back if anything differs.
//
// The repo is public, so its logs are too: print setting names, never values.
import { readFile, writeFile, appendFile } from "node:fs/promises";
import { isDeepStrictEqual } from "node:util";

const env = (k) => String(process.env[k] || "").trim(); // a phone's paste often adds a space
const TOKEN = env("CLOUDFLARE_API_TOKEN");
const ACCOUNT = env("CLOUDFLARE_ACCOUNT_ID");
const NAME = env("WORKER_NAME");
const SITE = env("WORKER_URL").replace(/\/+$/, "");
const API = env("CLOUDFLARE_API_BASE") || "https://api.cloudflare.com/client/v4";
const PAUSE = Number(process.env.UPDATE_WORKER_PAUSE_MS || 5000);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

class Stop extends Error {} // an expected problem, already in plain words

async function say(line) {
  console.log(line);
  if (process.env.GITHUB_STEP_SUMMARY) await appendFile(process.env.GITHUB_STEP_SUMMARY, `${line}\n\n`);
}

// ---------- Cloudflare ----------

async function cf(path, init = {}) {
  let res;
  try {
    res = await fetch(`${API}/accounts/${encodeURIComponent(ACCOUNT)}/workers/scripts/${encodeURIComponent(NAME)}${path}`, {
      ...init, headers: { Authorization: `Bearer ${TOKEN}`, ...init.headers }, signal: AbortSignal.timeout(60000),
    });
  } catch { throw new Stop("Cloudflare didn't answer. Try again in a few minutes."); }
  if (res.ok) return res;
  const errors = ((await res.json().catch(() => null))?.errors || []).map((e) => `${e.code}: ${e.message}`).join("; ");
  if ([400, 401, 403].includes(res.status) && (init.method || "GET") === "GET") {
    throw new Stop(`Cloudflare didn't accept the key. It may have run out or been copied incompletely, it may be for a different Worker, or the Account ID may be wrong. Make a new key and save it over CLOUDFLARE_API_TOKEN in GitHub. (Cloudflare said ${res.status}${errors ? `, ${errors}` : ""})`);
  }
  if (res.status === 404) throw new Stop(`Cloudflare has no Worker called "${NAME}" in this account. Check the Account ID. (${errors || 404})`);
  throw new Stop(`Cloudflare answered ${res.status}${errors ? ` (${errors})` : ""}.`);
}
const cfResult = async (path, init) => (await (await cf(path, init)).json()).result;

async function liveCode() {
  const res = await cf("/content/v2");
  if (!(res.headers.get("content-type") || "").startsWith("multipart/")) throw new Stop("The live Worker is in an older format this button can't replace.");
  const files = [...(await res.formData()).entries()].filter(([name]) => !name.endsWith(".map"));
  const main = res.headers.get("cf-entrypoint") || files[0]?.[0];
  if (files.length !== 1 || files[0][0] !== main) throw new Stop("The live Worker isn't a single file, so this button won't replace it.");
  const part = files[0][1];
  return { main, code: typeof part === "string" ? part : await part.text() };
}

const sameCode = (a, b) => a.replace(/\r\n/g, "\n").trim() === b.replace(/\r\n/g, "\n").trim();

async function liveVersion() {
  const versions = (await cfResult("/deployments"))?.deployments?.[0]?.versions || [];
  if (versions.length !== 1) throw new Stop("Cloudflare is running two versions of the Worker at once. Finish that in Cloudflare first (Deployments).");
  return versions[0].version_id;
}

// What must be the same afterwards. Secrets come back as names only.
async function settings() {
  const [s, c] = [await cfResult("/settings"), await cfResult("/schedules")];
  return {
    bindings: [...(s.bindings || [])].sort((a, b) => (a.name < b.name ? -1 : 1)),
    compatibility: [s.compatibility_date || "", [...(s.compatibility_flags || [])].sort()],
    schedules: (c?.schedules || []).map((x) => x.cron).sort(),
  };
}
function changed(before, after) {
  const out = [];
  const names = new Set([...before.bindings, ...after.bindings].map((b) => b.name));
  for (const n of names) {
    const [a, b] = [before, after].map((s) => s.bindings.filter((x) => x.name === n));
    if (!isDeepStrictEqual(a, b)) out.push(b.length ? n : `${n} (missing)`);
  }
  if (!isDeepStrictEqual(before.compatibility, after.compatibility)) out.push("compatibility settings");
  if (!isDeepStrictEqual(before.schedules, after.schedules)) out.push("schedule");
  return out;
}

// ---------- the Worker itself ----------

// Status and shape only: positions and ride details change by the minute.
async function ask(path) {
  try {
    const res = await fetch(`${SITE}${path}${path.includes("?") ? "&" : "?"}check=${Date.now()}`, { cache: "no-store", signal: AbortSignal.timeout(20000) });
    const body = await res.json().catch(() => undefined);
    return { status: res.status, kind: Array.isArray(body) ? "list" : typeof body, body };
  } catch { return { status: 0, kind: "none" }; }
}
async function answers() {
  const rides = await ask("/rides");
  const out = { "/rides": rides };
  const list = Array.isArray(rides.body) ? rides.body : rides.body?.rides || [];
  for (const id of list.map((r) => r?.id).filter(Boolean).slice(0, 2)) {
    for (const p of ["", "/track"]) out[`/rides/${encodeURIComponent(id)}${p}`] = await ask(`/rides/${encodeURIComponent(id)}${p}`);
  }
  return out;
}
async function stillAnswers(before) {
  for (const [path, was] of Object.entries(before)) {
    const now = await ask(path);
    if (was.status < 500 && was.status > 0 ? now.status !== was.status || now.kind !== was.kind : false) return `${path.split("/").length > 3 ? "the live track" : path === "/rides" ? "the ride list" : "a ride"} (${now.status || "no answer"})`;
  }
  return "";
}
// New code takes a little while to reach everywhere, so one good answer can
// still be the old code: it takes four good rounds in a row.
async function healthy(before) {
  let good = 0, problem = "";
  for (let i = 0; i < 12 && good < 4; i++) {
    await sleep(PAUSE);
    problem = await stillAnswers(before);
    good = problem ? 0 : good + 1;
  }
  return good >= 4 ? "" : problem || "answers that come and go";
}

// ---------- the update ----------

async function put(file) {
  const code = await readFile(file, "utf8");
  if (!/^export default\b/m.test(code) || code.length < 1000) throw new Stop("The new code doesn't look like a whole Worker. Nothing was changed.");
  const { main } = await liveCode();
  const oldVersion = await liveVersion();
  const [before, answered] = [await settings(), await answers()];
  if (![200, 401].includes(answered["/rides"].status)) await say(`Note: before the update, the Worker's ride list answered ${answered["/rides"].status || "nothing"}.`);

  const form = new FormData();
  form.set("metadata", new Blob([JSON.stringify({ main_module: main })], { type: "application/json" }));
  form.set(main, new File([code], main, { type: "application/javascript+module" }));

  let problem = "";
  try {
    await cf("/content", { method: "PUT", body: form });
    // Cloudflare may need a moment before it reports the new state.
    for (let i = 0; i < 4; i++) {
      if (i) await sleep(PAUSE);
      const diff = changed(before, await settings());
      problem = diff.length ? `these settings changed: ${diff.join(", ")}` : sameCode((await liveCode()).code, code) ? "" : "Cloudflare didn't take the new code";
      if (!problem) break;
    }
    if (!problem) {
      const bad = await healthy(answered);
      if (bad) problem = `the Worker stopped answering properly for ${bad}`;
    }
  } catch (err) {
    problem = err instanceof Stop ? err.message : `something unexpected went wrong (${err.name})`;
  }
  if (!problem) {
    await say("✅ **The Worker is updated.** Storage, passwords, settings and schedule are the same as before, and it's answering normally.");
    return;
  }
  await putBack(oldVersion, before, answered, problem);
}

async function putBack(oldVersion, before, answered, problem) {
  const why = `The update didn't work: ${problem.replace(/\.$/, "")}.`;
  try {
    let moved = false;
    if ((await liveVersion()) !== oldVersion) {
      await cf("/deployments", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ strategy: "percentage", versions: [{ version_id: oldVersion, percentage: 100 }], annotations: { "workers/message": "Update Worker button: put the old version back" } }),
      });
      moved = true;
    }
    // Versions don't include cron triggers.
    if (!isDeepStrictEqual((await settings()).schedules, before.schedules)) {
      await cf("/schedules", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(before.schedules.map((cron) => ({ cron }))) });
      moved = true;
    }
    const diff = changed(before, await settings());
    if (diff.length) throw new Stop(`these settings still differ: ${diff.join(", ")}`);
    if ((await liveVersion()) !== oldVersion) throw new Stop("Cloudflare is still on the new version");
    const bad = moved ? await healthy(answered) : await stillAnswers(answered);
    if (bad) throw new Stop(`the Worker isn't answering properly for ${bad}`);
    throw Object.assign(new Stop(`${why} ${moved ? "The old version is back and working" : "Nothing was changed"}.`), { done: true });
  } catch (err) {
    if (err.done) throw err;
    throw new Stop(`${why} **Putting the old version back also had a problem** (${err instanceof Stop ? err.message : err.name}). In Cloudflare, open Workers & Pages → ${NAME} → Deployments, tap the three dots beside the version before the newest, then Rollback.`);
  }
}

async function check(file) {
  const [code, live] = [await readFile(file, "utf8"), await liveCode()];
  await liveVersion();
  const s = await settings();
  const rides = await ask("/rides");
  await say(`✅ **The key works.** Nothing was changed.`);
  await say(sameCode(live.code, code) ? "The live code is the same as the code here." : "The live code is different from the code here, so there is an update to put in.");
  await say(`Settings found: ${s.bindings.map((b) => b.name).join(", ") || "none"}. Schedule: ${s.schedules.length ? "yes" : "none"}. Ride list: ${rides.status === 200 ? "answering" : rides.status === 401 ? "answering (your map is private)" : `answered ${rides.status || "nothing"}`}.`);
}

try {
  const [cmd, file] = process.argv.slice(2);
  if (!TOKEN || !ACCOUNT) throw new Stop(`${!TOKEN ? "CLOUDFLARE_API_TOKEN" : "CLOUDFLARE_ACCOUNT_ID"} isn't saved in GitHub yet (Settings → Secrets and variables → Actions). Nothing was changed.`);
  if (!NAME || !SITE || !file) throw new Stop("WORKER_NAME, WORKER_URL and a file are needed.");
  if (cmd === "save") await writeFile(file, (await liveCode()).code);
  else if (cmd === "check") await check(file);
  else if (cmd === "put") await put(file);
  else throw new Stop("Use save, check or put.");
} catch (err) {
  await say(`❌ ${err instanceof Stop ? err.message : `Something unexpected went wrong (${err.name}: ${err.message}).`}`);
  process.exitCode = 1;
}
