# Ride Studio

Your own live map for a long bike ride: where you are, the route you planned, miles and climbing each day, weather where you are, and your photos placed along the way. It follows your Garmin inReach (or other Garmin MapShare device) automatically, or a SPOT tracker (beta).

Pages you get:

- **Map**: the live map for friends and family (`site/`)
- **Admin**: where you add routes, set the ride dates and connect a photo folder (`site/admin.html`)
- **Photo album**: every photo and video from a ride (`site/album.html`)
- **Offline planner**: a phone app (add it to your home screen) for distance and climbing between two points on your route, with offline maps GitHub builds for you (`site/plan/`)
- **Ride Studio**: one page linking every page and service; bookmark it (`site/studio.html`)
- **Route workshop**: load GPX files, then split, join, reverse, trim, recolour and add notes, and download them as tracks (for your Garmin) or routes (for MapShare); works on its own, and can send routes straight into a ride once you're signed in on Base Camp (`site/routes.html`)
- **Go somewhere**: search for a place (or tap the map) and get bike routes from BRouter, with distance and climbing, as a GPX for your GPS; uses Google search with a Google Maps key, OpenStreetMap search otherwise (`site/go.html`)
- **Setup guide**: step-by-step instructions with copy buttons and a "Check my setup" button (`site/guide/`)

## Getting started

1. Click the green **Use this template** button at the top of this page → **Create a new repository**. Name it (for example `ride-studio`), keep it **Public**, and click **Create repository**.
2. In your new repository: **Settings** → **Pages** → under *Branch* choose **main** and **/ (root)** → **Save**.
3. Wait about a minute, then open the setup guide in your browser:
   `https://YOUR-GITHUB-NAME.github.io/YOUR-REPOSITORY-NAME/site/guide/`

The setup guide takes it from there. Stuck? Tap **Stuck? Ask Evan** at the bottom of the step. Evan makes Ride Studio, and no GitHub account is needed for it. Questions are public, so never include passwords, keys or your Worker address.

## Private or public

Your map is public by default (anyone with the link). On Base Camp you can make it private with a password for family and friends, and switch back any time.

## Updates

When a new version is out, Base Camp says so, with what's new and whether it's "website only" (one button) or also needs new Worker code pasted into Cloudflare (step-by-step, on the same page). Your settings and rides are never touched, and **Actions → Undo last update** puts the previous version back.

## Photos from an iPhone

Google Drive is preferred and tested: the free Google Drive app uploads straight from an iPhone's camera roll. iPhone videos (`IMG_1234.MOV`) are placed by the recording time inside the file. Photos with no time inside (screenshots, some edited or messaged copies) still show, at an approximate spot.

An **iCloud Shared Album** shared with anyone with the link (Public Website on older iPhones) also works (beta): paste its link where Base Camp asks for the photo folder. Apple has no official way to read shared albums, so the Worker reads the album's public website; if Apple changes it, photos stop showing until the Worker is updated.

## SPOT trackers (beta)

Ride Studio can follow a SPOT (Gen4, SPOT X and others with an XML Feed) instead of a Garmin: choose **SPOT (beta)** in step 2 of the setup guide. In Cloudflare that means `SPOT_FEED_ID` instead of `MAPSHARE_ID`, plus an hourly Cron Trigger, because SPOT only keeps the last 7 days and the Worker saves your positions as they come. It hasn't been tried with a real SPOT yet, so please send feedback if you use it.

## Recorded tracks by themselves (beta)

Optional. Your map joins GPS pings with straight lines until a ride's recorded track is added on Base Camp. The Worker can do that by itself, from either:

- **Garmin Connect**: one Personal API key from Garmin Connect's settings, added to the Worker as the secret `GARMIN_CONNECT_KEY`. No new account. Garmin doesn't announce new activities, so the Worker asks when Base Camp opens and at most every 15 minutes while someone has the map open. Keys expire (a year at most); Base Camp says when to make a new one.
- **Ride with GPS**: your own free API client (four values into Cloudflare), then **Connect Ride with GPS** on Base Camp. Ride with GPS tells the Worker about each new ride.

Either way, each finished ride inside one of your rides' dates is added exactly as **Add GPX files** would add it (a Garmin .FIT file goes through the same steps as a GPX). Walks, drives and indoor rides are left out; Base Camp offers them with **Add to this ride**. A free Worker has little CPU time per run, so it adds short rides itself and queues full days; Base Camp adds those the next time it's opened, all at once and with nothing to click. Setup: "Recorded tracks by themselves" in the setup guide.

## Ride Studio as an app

**Ride Studio home** (`site/studio.html`) shows your current ride at a glance: today (ridden, weather, sunset), tomorrow (distance, climbing, forecast at both ends), and the whole ride (progress, days left, finish date). Set a daily plan (distance and climbing ranges, rest days per week) on Base Camp; rest days you've taken are found from days with no tracking. Tap a day to open it in the planner with A and B set; tap the ride to open the map. It opens with no signal too, from data saved on the phone.

On a phone, open Base Camp → Tools and settings and tap **Install the Ride Studio app**: one app on your home screen with tabs for Studio, Map, Album, Plan, Workshop and Go. Base Camp (`site/admin.html`, the password page where you set up rides and settings) opens from the gear on the Studio tab. In a normal browser the pages look as before. People following your ride get their own, simpler app: **Download the RideTracker app** on the live map puts the map and photo album on their phone, as **RideTracker** (two tabs). On iPhone an installed app keeps its own sign-ins, so sign in to Base Camp and download planner maps once inside it.

## Changing a service later

Switching from Garmin to SPOT, from the free map to Google Maps, between photo sources, or between Garmin Connect and Ride with GPS doesn't mean setting up again: Base Camp → **Switch a device or service** (or `site/guide/change.html`) shows what your Ride Studio uses now and only the steps to switch, including which old settings to delete.

## Feedback

Something not working, or an idea? Use **Send feedback** in Base Camp → Tools and settings, or [open a form here](https://github.com/ProfB-1111/ride-studio/issues/new/choose). For open questions or to share a ride, use [Discussions](https://github.com/ProfB-1111/ride-studio/discussions). It's public, so never post passwords, keys or your Worker's address.

## Cost

Free. GitHub Pages, Cloudflare Workers, Garmin MapShare, SPOT's XML Feed, Garmin's Personal API and Ride with GPS's API are free for this (your device's own satellite plan aside), as are Google Drive and iCloud Shared Albums for photos. Maps are free too, unless you choose Google Maps in the setup guide, which needs a card on file with Google (a personal tracker normally stays within Google's free monthly allowance).

## What's where (for the curious)

- `site/settings.js`: the website-side settings (your Worker's address, and your MapShare name for the backup link; empty with SPOT)
- `site/version.json`: which version of the kit this is (Base Camp compares it with the latest)
- `.github/workflows/update.yml` / `undo-update.yml`: get the latest version / put the previous one back
- `worker/worker.js`: the small backend that runs on Cloudflare; its settings (MapShare name or SPOT Feed ID, keys, admin password, optional Garmin Connect key or Ride with GPS client) live in Cloudflare
- Map data © OpenStreetMap contributors; terrain map © OpenTopoMap (CC-BY-SA); weather and elevation from Open-Meteo
