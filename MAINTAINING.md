# Publishing a kit update (for the kit's maintainer)

Copies of the kit get updates from the **`release`** branch of
`ProfB-1111/ride-studio`, not from `main`, so work in progress on `main`
never reaches anyone.

1. Finish and test the change on `main`.
2. Version numbers are `1.W.S`:
   - **S** (last digit) goes up by one for every release that changes the
     website: 1.0.1 → 1.0.2.
   - **W** (middle digit) goes up by one for every release that changes the
     Worker: 1.0.2 → 1.1.2. Neither digit is reset by the other, so a release
     that changes both raises both: 1.1.2 → 1.2.3.
   First run `node scripts/keep-notes.mjs`: it keeps the version now in
   `site/version.json` in `site/changes.json`, for the Change log page (Base
   Camp → Update). The new version shows there by itself. If you carry notes
   over from an earlier version, keep them word for word: the page then shows
   each only where it was new.
   In `site/version.json` set `version`, `date`, and `notes` in plain words for
   riders (what the website part brings).
3. If `worker/worker.js` changed: raise `WORKER_VERSION` at its top **and**
   `worker` in `site/version.json` to the same number, and list what only the
   new Worker makes work in `workerNotes`. The website must keep working with
   the previous Worker: features that need the new one say so where they are
   ("needs the latest Worker") instead of failing. Riders without the
   one-tap setup may take a while to finish that part.
4. Push `main`, then publish: `git push origin main:release`.

Riders' Base Camps then show "Update available" with one **Update** button and
the notes (plus the workerNotes when the Worker changed). It does the website
part and then the Worker's. Riders without the one-tap setup get the website
part, then "One more step to finish the update". Never make riders tell the
two parts apart: call both "update" everywhere they read. Changes under `.github/` can't be copied by the
update (GitHub doesn't let workflows change workflows); avoid them, or say in
the notes what to copy by hand. `.github/workflows/update-worker.yml` and its
copy `site/guide/update-worker.yml.txt` (older copies add it from the guide's One-tap page)
must stay the same; put changes in `scripts/update-worker.sh` instead.

`.github/workflows/set-up.yml` finishes a new rider's first setup (guide step
5). Its work is in `scripts/set-up.mjs`. New copies are made from `main`, so a
fix there reaches new riders as soon as it's merged.
