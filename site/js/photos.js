/**
 * photos.js
 *
 * Lists the ride's Google Drive folder, places each photo and video on the
 * map by its capture time (interpolated between GPS pings, or along a
 * recorded track), and shows them as markers, with thumbnails for a picked day.
 *
 * Photo times come from EXIF: local wall-clock time without a timezone. Each
 * candidate timezone the ride passes through is tried; the one whose matched
 * position lies in that same timezone wins.
 *
 * Drive doesn't report when a video was recorded, and leaves the time out for
 * some photos, so theirs comes from the file name: Pixel
 * "PXL_20260713_180730123.jpg" is UTC; other Android "IMG_20260713_180730.jpg"
 * or "20260713_180730.mp4" is local time. Otherwise, for a video (iPhone "IMG_1234.MOV")
 * the recording time is read from the start of the file itself (QuickTime /
 * MP4 "mvhd", UTC). Failing all that, Drive's modified time is used and the
 * spot is marked approximate. Photos without a time inside (screenshots,
 * some edited or messaged copies) get the same fallback rather than being
 * left out.
 *
 * The photos can also come from an iCloud Shared Album with a public website
 * (beta, kit only): the ride's folder is then "icloud-<token>" and the Worker
 * lists the album (/rides/<id>/icloud), with each photo's time in UTC.
 */

// The Google key comes from the Worker settings (boot.js: driveKey()).
const LEGACY_DRIVE_FOLDER_ID = "";

// Further than this from the nearest ping → placement flagged approximate.
const APPROX_THRESHOLD_MS = 2 * 60 * 60 * 1000;
// …unless the points before and after are this close together: the rider
// stayed put (camp, a long stop), so the spot is known however long it took.
const STAYED_PUT_M = 300;
// A break in the recording (a ferry, a lift, tracking off): nothing says where
// the rider went in between, so a spot worked out from the points either side is
// approximate unless it is this close to one of them.
const NEAR_POINT_M = 2000;
const breakMs = () => Math.max(75, 4 * (window.tracker.ride?.intervalMin || 10)) * 60000;

let photoInfoWindow = null;

function ridePhotoFolderId() {
  const ride = window.tracker.ride || {};
  return ride.photosFolderId || (ride.legacyDefaultPhotos ? LEGACY_DRIVE_FOLDER_ID : null);
}

// Photos count when taken between the ride's start and end (Base Camp:
// start date / archive time). Uploaded recorded tracks widen that to cover
// the whole local days they span, so an early start or a late finish
// still gets its photos.
function inRideWindow(utcMs) {
  const ride = window.tracker.ride || {};
  let start = ride.startUtc ? Date.parse(ride.startUtc) : -Infinity;
  let end = ride.endUtc ? Date.parse(ride.endUtc) : Infinity;
  const trail = window.tracker.trail || [];
  if (trail.length) {
    const first = trail[0], last = trail[trail.length - 1];
    start = Math.min(start, localMidnight(first[0] * 1000, first[1], first[2], 0));
    end = Math.max(end, localMidnight(last[0] * 1000, last[1], last[2], 1));
  }
  return utcMs >= start && utcMs < end;
}

// Times removed on Base Camp (accidental recordings).
function isRemoved(utcMs) {
  return (window.tracker.ride?.excluded || []).some((r) => utcMs >= Date.parse(r.from) && utcMs <= Date.parse(r.to));
}

// Midnight (UTC ms) starting the local day of utcMs at (lon, lat), or the next one.
function localMidnight(utcMs, lon, lat, plusDays) {
  const tz = Geo.tzAt(lon, lat);
  const [y, m, d] = Geo.dateKey(utcMs, tz).split("-").map(Number);
  const next = new Date(Date.UTC(y, m - 1, d + plusDays));
  return Geo.zonedToUtc([next.getUTCFullYear(), next.getUTCMonth() + 1, next.getUTCDate(), 0, 0, 0], tz);
}

// ---------- where photos come from ----------
const ICLOUD_PREFIX = "icloud-";
const isICloud = (id) => String(id || "").startsWith(ICLOUD_PREFIX);

// A photo's picture at about px wide: Drive makes any size from the
// thumbnail link's =s<px>; an iCloud album has a small and a large copy.
function mediaUrl(p, px) {
  if (p.bigLink && px > 400) return p.bigLink;
  return (p.thumbnailLink || "").replace(/=s\d+$/, `=s${px}`);
}
function playUrl(p) {
  return p.playUrl || `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(p.id)}?alt=media&key=${driveKey()}`;
}
function openUrl(p) {
  return p.openUrl || `https://drive.google.com/file/d/${encodeURIComponent(p.id)}/view`;
}

// When and where: a UTC time from the source (iCloud, or a video's own
// header) wins; then EXIF (photos) or the file name (videos); then Drive's
// modified time, marked approximate.
// The capture time in a phone's own file name:
// "PXL_20260713_180730123.jpg" (UTC), "IMG_20260713_180730.jpg",
// "20260713_180730.jpg", "Screenshot_20260713-180730.png" (local time).
// → { utc, fields: [y, m, d, h, min, s] } or null
function timeInName(name) {
  const m = /(?:(?:^|[^A-Za-z])(PXL|VID|IMG|MVIMG|PANO|Screenshot)_|^)(20\d{2})(\d{2})(\d{2})[_-](\d{2})(\d{2})(\d{2})/.exec(name || "");
  if (!m) return null;
  const fields = m.slice(2).map(Number);
  const [, mo, d, h, mi, s] = fields;
  return mo >= 1 && mo <= 12 && d >= 1 && d <= 31 && h < 24 && mi < 60 && s < 60 ? { utc: m[1] === "PXL", fields } : null;
}
function placeByName(file, sortedTrack, zones) {
  const t = timeInName(file.name);
  if (!t) return null;
  const [y, mo, d, h, mi, s] = t.fields;
  return t.utc ? placeUtc(Date.UTC(y, mo - 1, d, h, mi, s), sortedTrack, false) : placeLocalFields(t.fields, sortedTrack, zones);
}

// Where the photo itself says it was taken (its own GPS), when it has one.
const PHOTO_GPS_MAX_M = 2000;
function photoGps(file) {
  const l = file.imageMediaMetadata?.location || file.gps;
  const lat = Number(l?.latitude ?? l?.lat), lng = Number(l?.longitude ?? l?.lng);
  return Number.isFinite(lat) && Number.isFinite(lng) && (lat || lng) ? { lat, lng } : null;
}
function metresBetween(a, b) {
  const r = Math.PI / 180, dLat = (b.lat - a.lat) * r, dLng = (b.lng - a.lng) * r;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin(dLng / 2) ** 2;
  return 2 * 6371000 * Math.asin(Math.sqrt(h));
}

// Placed by time along the track; then, if the photo has its own GPS within
// PHOTO_GPS_MAX_M of that spot, pinned exactly there (more precise between
// sparse pings). Further away is treated as a bad fix and ignored, except
// during a break in the recording (a ferry), when the spot is only a guess: then
// the photo's own GPS wins if the rider could have got there in the time.
const TOP_SPEED_MS = 130 / 3.6; // a ferry, bus or car
function reachable(gps, { utcMs, location }) {
  if (!location.approximate || location.timeUnknown) return false;
  return [location.before, location.after].every((p) => metresBetween(gps, p) <= PHOTO_GPS_MAX_M + TOP_SPEED_MS * Math.abs(utcMs - p.t) / 1000);
}
function placeFile(file, sortedTrack, zones) {
  const placed = placeFileByTime(file, sortedTrack, zones);
  const gps = placed && photoGps(file);
  if (gps && (metresBetween(gps, placed.location) <= PHOTO_GPS_MAX_M || reachable(gps, placed))) {
    placed.location = { lat: gps.lat, lng: gps.lng, approximate: !!file.approxTime, fromPhoto: true };
  }
  return placed;
}

function placeFileByTime(file, sortedTrack, zones) {
  if (file.utcTime) return placeUtc(Date.parse(file.utcTime), sortedTrack, !!file.approxTime);
  if ((file.mimeType || "").startsWith("video/")) return placeVideo(file, sortedTrack, zones);
  const placed = placePhoto(file.imageMediaMetadata?.time, sortedTrack, zones) || placeByName(file, sortedTrack, zones);
  if (placed) return placed;
  const t = Date.parse(file.modifiedTime || "");
  return Number.isFinite(t) ? placeUtc(t, sortedTrack, true) : null;
}

// The fields a placed photo keeps, from either source.
function photoFields(file) {
  return {
    id: file.id,
    name: file.name,
    thumbnailLink: file.thumbnailLink,
    bigLink: file.bigLink || "",
    playUrl: file.playUrl || "",
    openUrl: file.openUrl || "",
    durationMs: Number(file.videoMediaMetadata?.durationMillis) || 0,
    width: Number(file.videoMediaMetadata?.width) || 0,
    height: Number(file.videoMediaMetadata?.height) || 0,
  };
}

async function fetchAllPhotoFiles(folderId) {
  if (isICloud(folderId)) return fetchICloudFiles();
  const files = withoutLivePhotoClips(await fetchDriveFiles(folderId));
  await addVideoTimes(files);
  return files;
}

// A Live Photo uploaded as two files (IMG_1234.HEIC + a ~3 s IMG_1234.MOV)
// shows as the photo only.
function withoutLivePhotoClips(files) {
  const stem = (n) => String(n || "").toLowerCase().replace(/\.[^.]+$/, "");
  const photos = new Set(files.filter((f) => (f.mimeType || "").startsWith("image/")).map((f) => stem(f.name)));
  return files.filter((f) => !((f.mimeType || "").startsWith("video/") && photos.has(stem(f.name)) && Number(f.videoMediaMetadata?.durationMillis || 0) <= 4000));
}

// iCloud Shared Album (beta): the Worker reads the album's public website.
async function fetchICloudFiles(fresh) {
  const base = String(window.TRACKER_BOOT?.workerUrl || window.TRACKER_SETTINGS?.workerUrl || "").replace(/\/+$/, "");
  const res = await fetch(`${base}/rides/${encodeURIComponent(window.tracker.ride?.id || "")}/icloud${fresh ? `?t=${Date.now()}` : ""}`, fresh ? { cache: "no-store" } : undefined);
  if (!res.ok) throw new Error(`Couldn't read the iCloud album (${res.status}). Is its Public Website on?`);
  const data = await res.json();
  return (data.items || []).map((it) => ({
    id: it.id,
    name: it.name || (it.video ? "Video" : "Photo"),
    mimeType: it.video ? "video/mp4" : "image/jpeg",
    thumbnailLink: it.thumb || it.big,
    bigLink: it.big || it.thumb,
    playUrl: it.play || "",
    openUrl: it.big || "",
    utcTime: it.utcTime,
    approxTime: !!it.approxTime,
    videoMediaMetadata: { width: it.width || 0, height: it.height || 0 },
  }));
}

// iCloud download links expire after about 20 minutes. When a picture or
// video fails to load on a page left open longer, get fresh links once and
// try again, quietly. (Drive links don't expire: nothing to do.)
let iCloudFresh = null; // one refresh at a time: Promise<Map id → file>
function refreshICloudLinks() {
  if (!iCloudFresh) {
    iCloudFresh = fetchICloudFiles(true)
      .then((files) => new Map(files.map((f) => [f.id, f])))
      .catch(() => new Map());
    setTimeout(() => (iCloudFresh = null), 60000); // a later failure may refresh again
  }
  return iCloudFresh;
}
function retryWhenExpired(el, photo, url) {
  if (!isICloud(ridePhotoFolderId()) || el.dataset.retried) return;
  el.addEventListener("error", async () => {
    if (el.dataset.retried) return;
    el.dataset.retried = "1";
    const f = (await refreshICloudLinks()).get(photo.id);
    if (!f) return;
    Object.assign(photo, { thumbnailLink: f.thumbnailLink, bigLink: f.bigLink, playUrl: f.playUrl, openUrl: f.openUrl });
    el.src = url(photo);
    if (el.tagName === "VIDEO") { el.poster = mediaUrl(photo, 1000); el.load(); }
  });
}

// A video's recording time from its own header (QuickTime/MP4 "mvhd", UTC):
// two or three small range requests, remembered on this device.
const VIDEO_TIME_KEY = "photos.videoTime.";
async function addVideoTimes(files) {
  const todo = files.filter((f) => (f.mimeType || "").startsWith("video/") && !timeInName(f.name));
  let i = 0;
  const worker = async () => {
    while (i < todo.length) {
      const f = todo[i++];
      let t = null;
      try { t = localStorage.getItem(VIDEO_TIME_KEY + f.id); } catch (e) { /* private window */ }
      if (t === null) {
        t = String((await videoRecordedAt(f.id).catch(() => null)) || 0);
        try { localStorage.setItem(VIDEO_TIME_KEY + f.id, t); } catch (e) { /* full */ }
      }
      if (Number(t) > 0) f.utcTime = new Date(Number(t)).toISOString();
    }
  };
  await Promise.all([worker(), worker(), worker()]);
}

async function videoRecordedAt(id) {
  const url = `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(id)}?alt=media&key=${driveKey()}`;
  const CHUNK = 65536;
  const read = async (start) => {
    const r = await fetch(url, { headers: { Range: `bytes=${start}-${start + CHUNK - 1}` } });
    if (r.status !== 206) throw new Error("no range reads");
    return new Uint8Array(await r.arrayBuffer());
  };
  let pos = 0;
  for (let hops = 0; hops < 16; hops++) {
    const buf = await read(pos);
    let off = 0;
    while (off + 8 <= buf.length) {
      const dv = new DataView(buf.buffer, buf.byteOffset + off);
      let size = dv.getUint32(0), hdr = 8;
      const type = String.fromCharCode(buf[off + 4], buf[off + 5], buf[off + 6], buf[off + 7]);
      if (size === 1) { if (off + 16 > buf.length) break; size = Number(dv.getBigUint64(8)); hdr = 16; }
      if (size < hdr && size !== 0) return null;
      if (type === "moov") return mvhdTime(buf, off + hdr);
      if (size === 0) return null; // runs to the end of the file, no moov after it
      if (off + size > buf.length) { pos += off + size; off = -1; break; } // next atom is further on
      off += size;
    }
    if (off !== -1) pos += off; // header cut at the chunk's end: read from there
  }
  return null;
}

// "mvhd" is the first thing inside "moov": creation time in seconds since 1904 (UTC).
function mvhdTime(buf, start) {
  for (let o = start; o + 28 <= buf.length; ) {
    const dv = new DataView(buf.buffer, buf.byteOffset + o);
    const size = dv.getUint32(0);
    const type = String.fromCharCode(buf[o + 4], buf[o + 5], buf[o + 6], buf[o + 7]);
    if (type === "mvhd") {
      const secs = buf[o + 8] === 1 ? Number(dv.getBigUint64(12)) : dv.getUint32(12);
      const ms = (secs - 2082844800) * 1000;
      return ms > Date.UTC(2000, 0, 1) && ms < Date.now() + 86400000 ? ms : null;
    }
    if (size < 8) return null;
    o += size;
  }
  return null;
}

async function fetchDriveFiles(folderId) {
  const files = [];
  let pageToken = null;
  do {
    const params = new URLSearchParams({
      q: `'${folderId}' in parents and (mimeType contains 'image/' or mimeType contains 'video/') and trashed = false`,
      fields: "nextPageToken,files(id,name,mimeType,md5Checksum,thumbnailLink,modifiedTime,imageMediaMetadata(time,location),videoMediaMetadata(durationMillis,width,height))",
      key: driveKey(),
      pageSize: "1000",
    });
    if (pageToken) params.set("pageToken", pageToken);
    const res = await fetch(`https://www.googleapis.com/drive/v3/files?${params}`);
    if (!res.ok) throw new Error(`Drive API error ${res.status} (is the folder shared "Anyone with the link"?)`);
    const data = await res.json();
    files.push(...(data.files || []));
    pageToken = data.nextPageToken || null;
  } while (pageToken);
  return files;
}

// The same photo or video added to the folder twice shows once: identical
// files (same MD5 checksum), or the same name apart from a copy suffix
// ("IMG_1234 (1).jpg", "IMG_1234 copy.jpg") with the same capture time.
// The copy without a suffix is kept.
function dedupeFiles(files) {
  const base = (name) => (name || "").toLowerCase().replace(/\.[^.]+$/, "").replace(/(\s*\(\d+\)|[\s_-]*copy(\s*\d+)?)$/, "").trim();
  const isCopy = (name) => base(name) !== (name || "").toLowerCase().replace(/\.[^.]+$/, "").trim();
  const ordered = files.slice().sort((a, b) => isCopy(a.name) - isCopy(b.name) || (a.name || "").length - (b.name || "").length);
  const seen = new Set();
  const kept = [];
  let dropped = 0;
  ordered.forEach((f) => {
    const time = f.imageMediaMetadata?.time || (/(PXL|VID)_\d{8}_\d{6}/.exec(f.name || "") || [])[0] || "";
    const keys = [f.md5Checksum && `md5:${f.md5Checksum}`, time && `name:${base(f.name)}|${time}`].filter(Boolean);
    if (keys.some((k) => seen.has(k))) { dropped++; return; }
    keys.forEach((k) => seen.add(k));
    kept.push(f);
  });
  if (dropped) console.info(`photos: ${dropped} duplicate file(s) in the Drive folder not shown`);
  return kept;
}

// GPS pings plus any recorded device track (dense, so photos land on the
// roads actually ridden), sorted by time.
function buildSortedTrack(trackData, trail) {
  return (trackData?.features || [])
    .map((f) => ({ t: Date.parse(f.properties.timestamp), lat: f.geometry.coordinates[1], lng: f.geometry.coordinates[0] }))
    .concat((trail || []).map((q) => ({ t: q[0] * 1000, lat: q[2], lng: q[1] })))
    .sort((a, b) => a.t - b.t);
}

// Position at the photo's time, interpolated between the track points either side.
function matchPhotoLocation(utcMs, sortedTrack) {
  if (!sortedTrack.length) return null;
  let lo = 0, hi = sortedTrack.length; // first point at or after utcMs
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (sortedTrack[mid].t < utcMs) lo = mid + 1;
    else hi = mid;
  }
  const idx = lo === sortedTrack.length ? -1 : lo;
  let before, after;
  if (idx === -1) before = after = sortedTrack[sortedTrack.length - 1];
  else if (idx === 0) before = after = sortedTrack[0];
  else [before, after] = [sortedTrack[idx - 1], sortedTrack[idx]];

  const stayed = before !== after && metresBetween(before, after) <= STAYED_PUT_M;
  const nearest = Math.min(Math.abs(utcMs - before.t), Math.abs(utcMs - after.t));
  const frac = before.t === after.t ? 0 : Math.max(0, Math.min(1, (utcMs - before.t) / (after.t - before.t)));
  const spot = {
    lat: before.lat + (after.lat - before.lat) * frac,
    lng: before.lng + (after.lng - before.lng) * frac,
  };
  const inBreak = after.t - before.t > breakMs() && Math.min(metresBetween(spot, before), metresBetween(spot, after)) > NEAR_POINT_M;
  return { ...spot, before, after, approximate: (nearest > APPROX_THRESHOLD_MS || inBreak) && !stayed };
}

// "2026:07:16 08:00:00" (local, no zone) → { utcMs, tz, location }
function placePhoto(exifTime, sortedTrack, candidateZones) {
  const m = /^(\d{4}):(\d{2}):(\d{2})\s+(\d{2}):(\d{2}):(\d{2})/.exec(exifTime || "");
  if (!m) return null;
  return placeLocalFields(m.slice(1).map(Number), sortedTrack, candidateZones);
}

// A UTC time → { utcMs, tz (at the matched spot), location }
function placeUtc(utcMs, sortedTrack, approximate) {
  const location = matchPhotoLocation(utcMs, sortedTrack);
  if (!location) return null;
  if (approximate) location.approximate = location.timeUnknown = true;
  return { utcMs, tz: Geo.tzAt(location.lng, location.lat), location };
}

// A video's time: from the file name, else Drive's modified time.
function placeVideo(file, sortedTrack, candidateZones) {
  if (timeInName(file.name)) return placeByName(file, sortedTrack, candidateZones);
  const t = Date.parse(file.modifiedTime || "");
  return Number.isFinite(t) ? placeUtc(t, sortedTrack, true) : null;
}

function placeLocalFields(fields, sortedTrack, candidateZones) {
  let fallback = null;
  for (const tz of candidateZones) {
    const utcMs = Geo.zonedToUtc(fields, tz);
    const location = matchPhotoLocation(utcMs, sortedTrack);
    if (!location) return null;
    const result = { utcMs, tz, location };
    if (Geo.tzAt(location.lng, location.lat) === tz) return result;
    fallback = fallback || result;
  }
  return fallback;
}

// White badge ringed in the photo's day colour (dashed if approximate):
// a camera for photos, a play triangle for videos.
function cameraIconDataUrl(ring, approximate, video) {
  const dash = approximate ? ' stroke-dasharray="4,2.5"' : "";
  const glyph = video
    ? `<path d="M10.6 8.6v8.8l7-4.4z" fill="#2a2f33"/>`
    : `<path d="M8 10h2.2l1-1.6h3.6l1 1.6H18a1 1 0 0 1 1 1v5.4a1 1 0 0 1-1 1H8a1 1 0 0 1-1-1V11a1 1 0 0 1 1-1z" fill="#2a2f33"/><circle cx="13" cy="14" r="1.9" fill="#ffffff"/>`;
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32" viewBox="0 0 26 26">` +
    `<circle cx="13" cy="13" r="10.5" fill="#ffffff" stroke="${ring}" stroke-width="3"${dash}/>` +
    glyph + `</svg>`;
  return `data:image/svg+xml;charset=UTF-8,${encodeURIComponent(svg)}`;
}

function photoTimeLabel(photo) {
  return Geo.clockBoth(photo.utcMs, photo.tz);
}

function dayColor(key) {
  return (window.tracker.days || []).find((d) => d.key === key)?.color || "#888888";
}

// This photo in the album (same ride, same day filter).
function albumUrl(photo) {
  const q = new URLSearchParams({ ride: window.tracker.ride?.id || "" });
  if (window.tracker.currentDayKey) q.set("day", window.tracker.currentDayKey);
  q.set("photo", photo.id);
  return `album.html?${q}`;
}

// Large preview: Drive serves any size via the thumbnail's =s<px> suffix.
// Tapping the photo opens it in the album; the buttons to step through the
// photos in time sit under it. When it was taken goes in the pop-up's own top
// row, beside its ✕ (Google), or above the photo.
function buildInfoWindowContent(photo) {
  const wrap = document.createElement("div");
  wrap.className = "photo-infowindow";
  const time = document.createElement("div");
  time.className = "photo-time";
  wrap.appendChild(time);
  const stage = document.createElement("div");
  stage.className = "photo-stage";
  const link = document.createElement("a");
  link.href = albumUrl(photo);
  const img = document.createElement("img");
  img.src = mediaUrl(photo, 1000);
  img.alt = photo.name;
  retryWhenExpired(img, photo, (p) => mediaUrl(p, 1000));
  link.appendChild(img);
  stage.appendChild(link);
  wrap.appendChild(stage);
  if (photo.video) {
    // Tap the still to play it here: muted (wind noise), whole frame visible,
    // unmute from the controls. Falls back to Drive's own player.
    link.classList.add("video-still");
    link.addEventListener("click", (e) => {
      e.preventDefault();
      const video = document.createElement("video");
      video.src = playUrl(photo);
      retryWhenExpired(video, photo, playUrl);
      video.poster = img.src;
      video.muted = true;
      video.defaultMuted = true;
      video.autoplay = true;
      video.controls = true;
      video.playsInline = true;
      video.preload = "metadata";
      video.addEventListener("error", () => {
        if (photo.playUrl) return; // iCloud: no Drive player to fall back to
        const frame = document.createElement("iframe");
        frame.src = `https://drive.google.com/file/d/${encodeURIComponent(photo.id)}/preview`;
        frame.allow = "autoplay; fullscreen";
        frame.allowFullscreen = true;
        frame.title = photo.name;
        if (photo.width && photo.height) {
          frame.style.aspectRatio = `${photo.width} / ${photo.height}`;
          if (photo.height > photo.width) Object.assign(frame.style, { width: "auto", height: "min(62svh, 520px)", margin: "0 auto 6px" });
        }
        video.replaceWith(frame);
      }, { once: true });
      link.replaceWith(video);
      stage.classList.add("playing");
    });
  }
  const seq = photoSequence();
  const i = seq.indexOf(photo);
  const nav = document.createElement("div");
  nav.className = "photo-nav";
  nav.append(...photoSides(seq, i));
  wrap.appendChild(nav);
  const dur = photo.video && photo.durationMs ? ` · ${fmtDuration(photo.durationMs)}` : "";
  const count = i >= 0 && seq.length > 1 ? `${i + 1} / ${seq.length} · ` : "";
  time.textContent = `${count}${dayLabel(photo.dayKey)} · ${photoTimeLabel(photo)}${dur}`;
  const tip = document.createElement("div");
  tip.className = "photo-tip";
  tip.textContent = photo.video ? "Tap to play (muted)" : "Tap photo to open the album";
  wrap.appendChild(tip);
  if (photo.approximate) {
    const note = document.createElement("div");
    note.className = "photo-approx-note";
    note.textContent = !photo.timeKnown
      ? `Approximate spot: this ${photo.video ? "video" : "photo"} doesn't say when it was taken`
      : "Approximate spot: your position wasn't being recorded at this time";
    wrap.appendChild(note);
  }
  return wrap;
}

// The photos the arrows step through: the focused day's, or all, in time order.
function photoSequence() {
  const focus = window.tracker.currentDayKey;
  return (window.tracker.photos || []).filter((p) => !focus || p.dayKey === focus).sort((a, b) => a.utcMs - b.utcMs);
}

// Tall ‹ › just outside the photo's left and right edges.
function photoSides(seq, i) {
  // Both are always there (greyed out at the first and last photo).
  return [["prev", "‹", seq[i - 1], "Backward in time"], ["next", "›", seq[i + 1], "Forward in time"]]
    .map(([cls, arrow, target, label]) => {
      const b = document.createElement("button");
      b.type = "button";
      b.className = `photo-side ${cls}`;
      const mark = document.createElement("span");
      mark.setAttribute("aria-hidden", "true");
      mark.textContent = arrow;
      b.append(...(cls === "prev" ? [mark, label] : [label, mark]));
      if (!target) { b.disabled = true; return b; }
      // Keep the click from reaching the map, which would close the pop-up.
      b.addEventListener("click", (e) => { e.stopPropagation(); showPhoto(target); });
      return b;
    });
}

function fmtDuration(ms) {
  const s = Math.round(ms / 1000);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

function clearPhotoMarkers() {
  (window.tracker.photoMarkers || []).forEach((m) => m.setMap(null));
  window.tracker.photoMarkers = [];
}

function showPhoto(photo) {
  if (!photoInfoWindow) {
    photoInfoWindow = new google.maps.InfoWindow({ maxWidth: 420 });
  }
  const content = buildInfoWindowContent(photo);
  // Open once the photo has loaded, so the map pans to fit its real size.
  const im = content.querySelector("img");
  const token = (showPhoto.token = (showPhoto.token || 0) + 1);
  if (im && !im.complete) {
    let done = false;
    const go = () => { if (!done && token === showPhoto.token) { done = true; openPhotoWindow(photo, content); } };
    im.addEventListener("load", go, { once: true });
    im.addEventListener("error", go, { once: true });
    setTimeout(go, 1500);
    return;
  }
  openPhotoWindow(photo, content);
}

// Sizes follow the map on the screen, not the phone's model: the photo keeps
// its shape and is made as big as fits, up to 400 px wide and 520 px tall.
// Google keeps a pop-up 126 px narrower than the map (12 px of that its left
// margin, so 12 more for the right) and leaves its content 216 px less
// than the map's height; anything bigger is cut off.
function openPhotoWindow(photo, content) {
  const map = document.getElementById("map");
  const mapW = map?.clientWidth || window.innerWidth, mapH = map?.clientHeight || window.innerHeight;
  const maxW = Math.min(400, mapW - 150);
  const inHeader = typeof photoInfoWindow.setHeaderContent === "function";
  if (inHeader) {
    const time = content.querySelector(".photo-time");
    if (time) photoInfoWindow.setHeaderContent(time);
  }
  const im = content.querySelector(".photo-stage img");
  // A tall photo on a phone, or any on a very small map, gets the hint line's room too.
  const tight = !!im && im.naturalHeight > im.naturalWidth && mapH < 600 || mapH < 430;
  content.querySelector(".photo-tip").hidden = tight;
  const rows = 60 + (tight ? 0 : 24) + (photo.approximate ? 36 : 0) + (inHeader ? 0 : 24); // buttons, hint, note, time
  const maxH = Math.max(90, Math.min(520, mapH - 216 - rows));
  content.style.setProperty("--ph", `${maxH}px`);
  // Shrink the pop-up to the photo's width, so a tall photo isn't framed by
  // white space (the two buttons need 262 px).
  const shown = im && im.naturalWidth && im.naturalHeight ? im.naturalWidth * Math.min(1, maxH / im.naturalHeight, maxW / im.naturalWidth) : maxW;
  content.style.width = `${Math.round(Math.min(maxW, Math.max(262, shown)))}px`;
  photoInfoWindow.setContent(content);
  photoInfoWindow.open({ map: window.tracker.map, anchor: photo._marker });
}

// Every photo of the ride stays on the map; a focused day just fades the rest.
function renderPhotoMarkers() {
  clearPhotoMarkers();
  const focus = window.tracker.currentDayKey;
  window.tracker.photoMarkers = (window.tracker.photos || []).map((photo) => {
    const marker = new google.maps.Marker({
      position: { lat: photo.lat, lng: photo.lng },
      map: window.tracker.map,
      title: `${dayLabel(photo.dayKey)} ${photoTimeLabel(photo)}`,
      zIndex: 20,
      opacity: !focus || photo.dayKey === focus ? 1 : 0.45,
      icon: { url: cameraIconDataUrl(dayColor(photo.dayKey), photo.approximate, photo.video), scaledSize: new google.maps.Size(32, 32), anchor: new google.maps.Point(16, 16) },
    });
    marker.addListener("click", () => showPhoto(photo));
    photo._marker = marker;
    return marker;
  });
}

// The line under the calendar: how many photos, and the way to the album.
function photoNote(text, withAlbum) {
  const el = document.getElementById("photo-note");
  el.textContent = text;
  if (!withAlbum) return;
  const a = document.createElement("a");
  const q = new URLSearchParams({ ride: window.tracker.ride?.id || "" });
  if (window.tracker.currentDayKey) q.set("day", window.tracker.currentDayKey);
  a.href = `album.html?${q}`;
  a.textContent = "Open the photo album";
  el.append(" ", a);
}

// A picked day's photos as thumbnails to scroll through; none without a day.
function renderPhotoList(photos) {
  const container = document.getElementById("photo-list");
  container.innerHTML = "";
  photos
    .slice()
    .sort((a, b) => a.utcMs - b.utcMs)
    .forEach((photo) => {
      const item = document.createElement("button");
      item.type = "button";
      item.className = "photo-item" + (photo.approximate ? " approximate" : "") + (photo.video ? " video" : "");
      item.style.setProperty("--day", dayColor(photo.dayKey));
      const img = document.createElement("img");
      img.src = photo.thumbnailLink;
      retryWhenExpired(img, photo, (p) => p.thumbnailLink);
      img.alt = photo.name;
      img.loading = "lazy";
      item.appendChild(img);
      const meta = document.createElement("div");
      meta.className = "photo-item-meta";
      const time = document.createElement("div");
      time.className = "photo-item-time";
      time.textContent = photoTimeLabel(photo);
      meta.appendChild(time);
      if (photo.approximate) {
        const approx = document.createElement("div");
        approx.className = "photo-item-approx";
        approx.textContent = "approx. spot";
        meta.appendChild(approx);
      }
      item.appendChild(meta);
      item.addEventListener("click", () => {
        window.tracker.map.panTo({ lat: photo.lat, lng: photo.lng });
        showPhoto(photo);
        document.getElementById("map").scrollIntoView({ behavior: "smooth", block: "start" });
      });
      container.appendChild(item);
    });
}

function renderPhotos() {
  if (!window.tracker.photos) return;
  renderPhotoMarkers();
  const focus = window.tracker.currentDayKey, seq = photoSequence(), n = seq.length, all = window.tracker.photos.length;
  renderPhotoList(focus ? seq : []);
  if (!all) return photoNote(window.tracker.photoError || (ridePhotoFolderId() ? "No photos yet." : ""));
  const count = `${n} photo${n === 1 ? "" : "s"}`;
  if (focus) photoNote(n ? `${count} on ${dayLabel(focus)}.` : `No photos on ${dayLabel(focus)}.`, true);
  else photoNote(`${count} on the map. Tap a camera to see one.`, true);
}

async function initPhotos() {
  const albumLink = document.getElementById("album-link");
  if (albumLink && window.tracker.ride?.id) albumLink.href = `album.html?ride=${encodeURIComponent(window.tracker.ride.id)}`;
  const folderId = ridePhotoFolderId();
  if (!folderId) {
    window.tracker.photos = [];
    renderPhotos();
    return;
  }
  if (!window.tracker.photos) photoNote("Loading photos…");

  try {
    const files = await fetchAllPhotoFiles(folderId);
    const sortedTrack = buildSortedTrack(window.tracker.trackData, window.tracker.trail);
    const zones = [...new Set(window.tracker.trackData.features.map((f) => f.properties.tz))];
    if (!zones.length) zones.push(routeTimezone(window.tracker.ride));

    const photos = [];
    dedupeFiles(files).forEach((file) => {
      const video = (file.mimeType || "").startsWith("video/");
      const placed = placeFile(file, sortedTrack, zones);
      if (!placed || !inRideWindow(placed.utcMs) || isRemoved(placed.utcMs)) return;
      photos.push({
        video,
        timeKnown: file.utcTime ? !file.approxTime : !!((!video && file.imageMediaMetadata?.time) || timeInName(file.name)),
        ...photoFields(file),
        utcMs: placed.utcMs,
        tz: placed.tz,
        dayKey: Geo.dateKey(placed.utcMs, placed.tz),
        lat: placed.location.lat,
        lng: placed.location.lng,
        approximate: placed.location.approximate,
      });
    });

    window.tracker.photos = photos;
    window.tracker.photoError = "";
    const counts = {};
    photos.forEach((p) => (counts[p.dayKey] = (counts[p.dayKey] || 0) + 1));
    window.tracker.setPhotoDays(counts);
    renderPhotos();
  } catch (err) {
    console.error(err);
    window.tracker.photos = [];
    window.tracker.photoError = err.message;
    renderPhotos();
  }
}

document.addEventListener("tracker:data-loaded", initPhotos);
document.addEventListener("tracker:track-updated", initPhotos); // new pings may place new photos
document.addEventListener("tracker:day-selected", renderPhotos);
