// At a kit release, before raising site/version.json: keeps the version now in
// it (its notes and workerNotes) in site/changes.json, for the Change log page.
// workerNotes count only if the middle number went up. Notes carried over word for word from an earlier version are left out.
// Run in the kit:  node scripts/keep-notes.mjs   (twice does no harm)
import fs from "node:fs";

const read = (f) => JSON.parse(fs.readFileSync(f, "utf8"));
const now = read("site/version.json"), log = read("site/changes.json");
if (log.some((v) => v.version === now.version)) console.log(`${now.version} is already in the change log.`);
else if (!now.date) console.log("No date in version.json: nothing to keep.");
else {
  const before = new Set(log.flatMap((v) => [...v.notes, ...(v.workerNotes || [])]));
  const fresh = (list) => (list || []).filter((n) => !before.has(n));
  const middle = (v) => Number(v.version.split(".")[1]);
  const notes = fresh(now.notes), workerNotes = middle(now) > middle(log[0]) ? fresh(now.workerNotes) : [];
  fs.writeFileSync("site/changes.json", JSON.stringify([{ version: now.version, date: now.date, notes, ...(workerNotes.length && { workerNotes }) }, ...log], null, 2) + "\n");
  console.log(`Kept ${now.version}: ${notes.length + workerNotes.length} notes.`);
}
