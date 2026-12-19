# Ride Studio

Your own live map for a long bike ride: where you are, the route you planned, miles and climbing each day, weather where you are, and your photos placed along the way. It follows your Garmin inReach (or other Garmin MapShare device) automatically, or a SPOT tracker (beta).

Pages you get:

- **Map**: the live map for friends and family (`site/`)
- **Admin**: where you add routes, set the ride dates and connect a photo folder (`site/admin.html`)
- **Photo album**: every photo and video from a ride (`site/album.html`)
- **Offline planner**: a phone app (add it to your home screen) for distance and climbing between two points on your route, with offline maps GitHub builds for you (`site/plan/`)
- **Ride Studio**: one page linking every page and service; bookmark it (`site/studio.html`)
- **Route workshop**: load GPX files, then split, join, reverse, trim, recolour and add notes, and download them as tracks (for your Garmin) or routes (for MapShare); works on its own, and can send routes straight into a ride once you're signed in on the admin page (`site/routes.html`)
- **Go somewhere**: search for a place (or tap the map) and get bike routes from BRouter, with distance and climbing, as a GPX for your GPS; uses Google search with a Google Maps key, OpenStreetMap search otherwise (`site/go.html`)
- **Setup guide**: step-by-step instructions with copy buttons and a "Check my setup" button (`site/setup.html`)

## Getting started

1. Click the green **Use this template** button at the top of this page → **Create a new repository**. Name it (for example `ride-studio`), keep it **Public**, and click **Create repository**.
2. In your new repository: **Settings** → **Pages** → under *Branch* choose **main** and **/ (root)** → **Save**.
3. Wait about a minute, then open the setup guide in your browser:
   `https://YOUR-GITHUB-NAME.github.io/YOUR-REPOSITORY-NAME/site/setup.html`

The setup guide takes it from there. If you use an AI helper (Claude, ChatGPT), attach `AI_HELPER.txt` from this repository at the start of the chat so it knows how the tracker works.

## Private or public

Your map is public by default (anyone with the link). On the admin page you can make it private with a password for family and friends, and switch back any time.

## Updates

When a new version is out, your admin page says so, with what's new and whether it's "website only" (one button) or also needs new Worker code pasted into Cloudflare (step-by-step, on the same page). Your settings and rides are never touched, and **Actions → Undo last update** puts the previous version back.

## Photos from an iPhone

Google Drive is preferred and tested: the free Google Drive app uploads straight from an iPhone's camera roll. iPhone videos (`IMG_1234.MOV`) are placed by the recording time inside the file. Photos with no time inside (screenshots, some edited or messaged copies) still show, at an approximate spot.

An **iCloud Shared Album** shared with anyone with the link (Public Website on older iPhones) also works (beta): paste its link where the admin page asks for the photo folder. Apple has no official way to read shared albums, so the Worker reads the album's public website; if Apple changes it, photos stop showing until the Worker is updated.

## SPOT trackers (beta)

Ride Studio can follow a SPOT (Gen4, SPOT X and others with an XML Feed) instead of a Garmin: choose **SPOT (beta)** in step 2 of the setup guide. In Cloudflare that means `SPOT_FEED_ID` instead of `MAPSHARE_ID`, plus an hourly Cron Trigger, because SPOT only keeps the last 7 days and the Worker saves your positions as they come. It hasn't been tried with a real SPOT yet, so please send feedback if you use it.

## Recorded tracks from Ride with GPS (beta)

Optional. Your map joins GPS pings with straight lines until a ride's recorded track (GPX) is added on the admin page. With your own free Ride with GPS API client connected, the Worker does that by itself: when a finished ride reaches Ride with GPS (for example, sent there by Garmin Connect), its GPX is added to the ride whose dates it falls in, exactly as **Add GPX files** would. Walks, drives and indoor rides are left out (the admin page offers them with **Add to this ride**). Setup: the "Recorded tracks by themselves" section of the setup guide (four values from Ride with GPS into Cloudflare, then **Connect Ride with GPS** on the admin page). A free Worker has little CPU time per run, so it adds rides up to about an hour (1-second recording) itself and queues longer ones; the admin page adds those the next time it's opened, all at once and with nothing to click.

## Feedback

Something not working, or an idea? Use **Send feedback** on your admin page or Ride Studio page, or [open a form here](https://github.com/ProfB-1111/ride-studio/issues/new/choose). For open questions or to share a ride, use [Discussions](https://github.com/ProfB-1111/ride-studio/discussions). It's public, so never post passwords, keys or your Worker's address.

## Cost

Free. GitHub Pages, Cloudflare Workers, Garmin MapShare, SPOT's XML Feed and Ride with GPS's API are free for this (your device's own satellite plan aside), as are Google Drive and iCloud Shared Albums for photos. Maps are free too, unless you choose Google Maps in the setup guide, which needs a card on file with Google (a personal tracker normally stays within Google's free monthly allowance).

## What's where (for the curious)

- `site/settings.js`: the website-side settings (your Worker's address, and your MapShare name for the backup link; empty with SPOT)
- `site/version.json`: which version of the kit this is (the admin page compares it with the latest)
- `.github/workflows/update.yml` / `undo-update.yml`: get the latest version / put the previous one back
- `worker/worker.js`: the small backend that runs on Cloudflare; its settings (MapShare name or SPOT Feed ID, keys, admin password, optional Ride with GPS client) live in Cloudflare
- Map data © OpenStreetMap contributors; terrain map © OpenTopoMap (CC-BY-SA); weather and elevation from Open-Meteo
