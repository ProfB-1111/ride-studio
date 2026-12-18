# Publishing a kit update (for the kit's maintainer)

Copies of the kit get updates from the **`release`** branch of
`ProfB-1111/ride-tracker-kit`, not from `main`, so work in progress on `main`
never reaches anyone.

1. Finish and test the change on `main`.
2. In `site/version.json`: raise `version` (1.0.0 → 1.0.1 for fixes, 1.1.0 for
   features), set `date`, and write `notes` in plain words for riders.
3. If `worker/worker.js` changed: raise `WORKER_VERSION` at its top **and**
   `worker` in `site/version.json` to the same number. Keep new pages working
   with the previous Worker until it's updated (riders paste it in by hand).
4. Push `main`, then publish: `git push origin main:release`.

Riders' admin pages then show "Update available", labelled "website only" or
"website + Cloudflare Worker". Changes under `.github/` can't be copied by the
update (GitHub doesn't let workflows change workflows); avoid them, or say in
the notes what to copy by hand.
