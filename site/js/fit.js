/* Garmin activity files for recorded tracks: unzip Garmin Connect's
 * download, and read a .FIT file's track points (time, position, altitude).
 *
 * The same functions are copied into worker/worker.js (it's pasted into
 * Cloudflare as one file); keep the two in step.
 *
 * FIT reading follows the published FIT protocol: header, definition and data
 * messages, compressed timestamps, both byte orders, developer fields skipped.
 * Only "record" messages (#20) are used: timestamp (253), position_lat (0),
 * position_long (1), altitude (2) and enhanced_altitude (78).
 */
(function (root) {
  "use strict";

  const FIT_EPOCH = 631065600; // 1989-12-31T00:00:00Z in Unix seconds
  const SEMI = 180 / 2147483648; // semicircles → degrees

  // First .fit / .gpx file in a ZIP (Garmin Connect's "original file" download).
  async function unzipFirst(bytes) {
    const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
    if (u8.length < 4 || dv.getUint32(0, true) !== 0x04034b50) return { name: "", bytes: u8 }; // not a ZIP
    let eocd = -1;
    for (let i = u8.length - 22; i >= Math.max(0, u8.length - 65557); i--) {
      if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
    }
    if (eocd < 0) throw new Error("Damaged ZIP file");
    const count = dv.getUint16(eocd + 10, true);
    let p = dv.getUint32(eocd + 16, true);
    const entries = [];
    for (let k = 0; k < count && dv.getUint32(p, true) === 0x02014b50; k++) {
      const method = dv.getUint16(p + 10, true);
      const csize = dv.getUint32(p + 20, true);
      const nlen = dv.getUint16(p + 28, true), xlen = dv.getUint16(p + 30, true), clen = dv.getUint16(p + 32, true);
      const local = dv.getUint32(p + 42, true);
      const name = new TextDecoder().decode(u8.subarray(p + 46, p + 46 + nlen));
      entries.push({ method, csize, local, name });
      p += 46 + nlen + xlen + clen;
    }
    const e = entries.find((x) => /\.fit$/i.test(x.name)) || entries.find((x) => /\.gpx$/i.test(x.name)) || entries[0];
    if (!e) throw new Error("Empty ZIP file");
    const start = e.local + 30 + dv.getUint16(e.local + 26, true) + dv.getUint16(e.local + 28, true);
    const data = u8.subarray(start, start + e.csize);
    if (e.method === 0) return { name: e.name, bytes: data };
    if (e.method !== 8) throw new Error("Unsupported ZIP compression");
    const out = new Response(new Blob([data]).stream().pipeThrough(new DecompressionStream("deflate-raw")));
    return { name: e.name, bytes: new Uint8Array(await out.arrayBuffer()) };
  }

  const isFit = (u8) => u8.length >= 12 && u8[8] === 0x2e && u8[9] === 0x46 && u8[10] === 0x49 && u8[11] === 0x54; // ".FIT"

  // Track points of a FIT file: [{ t: Unix seconds, lat, lon, ele? }], in file order.
  function fitRecords(bytes) {
    const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
    const out = [];
    let pos = 0;
    while (pos + 12 <= u8.length && isFit(u8.subarray(pos))) { // chained FIT files, one after another
      const hsize = u8[pos];
      const dsize = dv.getUint32(pos + 4, true);
      const end = Math.min(pos + hsize + dsize, u8.length);
      const defs = new Array(16);
      let last = 0; // last full timestamp, for compressed timestamp headers
      let p = pos + hsize;
      while (p < end) {
        const h = u8[p++];
        let local, ts = null;
        if (h & 0x80) { // compressed timestamp header: a data message
          local = (h >> 5) & 3;
          const off = h & 0x1f;
          ts = (last & ~0x1f) + off + (off < (last & 0x1f) ? 0x20 : 0);
          ts >>>= 0;
          last = ts;
        } else if (h & 0x40) { // definition message
          local = h & 0x0f;
          const le = u8[p + 1] === 0;
          const num = dv.getUint16(p + 2, le);
          const n = u8[p + 4];
          p += 5;
          const fields = [];
          let size = 0;
          for (let i = 0; i < n; i++, p += 3) { fields.push([u8[p], u8[p + 1], size]); size += u8[p + 1]; }
          if (h & 0x20) { const nd = u8[p++]; for (let i = 0; i < nd; i++, p += 3) size += u8[p + 1]; }
          defs[local] = { le, num, fields, size };
          continue;
        } else local = h & 0x0f;
        const d = defs[local];
        if (!d) throw new Error("Damaged FIT file");
        const at = p;
        p += d.size;
        if (p > end) break;
        let lat = null, lon = null, alt = null, ealt = null;
        for (const [f, s, o] of d.fields) {
          const q = at + o;
          if (f === 253 && s === 4) { const v = dv.getUint32(q, d.le); if (v !== 0xffffffff) { ts = v; last = v; } }
          else if (d.num !== 20) continue;
          else if (f === 0 && s === 4) { const v = dv.getInt32(q, d.le); if (v !== 0x7fffffff) lat = v; }
          else if (f === 1 && s === 4) { const v = dv.getInt32(q, d.le); if (v !== 0x7fffffff) lon = v; }
          else if (f === 2 && s === 2) { const v = dv.getUint16(q, d.le); if (v !== 0xffff) alt = v; }
          else if (f === 78 && s === 4) { const v = dv.getUint32(q, d.le); if (v !== 0xffffffff) ealt = v; }
        }
        if (d.num !== 20 || ts === null || lat === null || lon === null) continue;
        const r = { t: ts + FIT_EPOCH, lat: lat * SEMI, lon: lon * SEMI };
        const a = ealt !== null ? ealt : alt;
        if (a !== null) r.ele = a / 5 - 500;
        out.push(r);
      }
      pos = end + 2; // CRC
    }
    return out;
  }

  // The same points as a GPX file (full precision), so the admin page can add
  // them through the same steps as any GPX file.
  function fitToGpx(recs) {
    const iso = (t) => new Date(t * 1000).toISOString().replace(".000Z", "Z");
    const pts = recs.map((r) => `<trkpt lat="${r.lat}" lon="${r.lon}">${r.ele !== undefined ? `<ele>${r.ele}</ele>` : ""}<time>${iso(r.t)}</time></trkpt>`);
    return `<?xml version="1.0" encoding="UTF-8"?>\n<gpx version="1.1" creator="Ride Studio (from FIT)" xmlns="http://www.topografix.com/GPX/1/1"><trk><trkseg>\n${pts.join("\n")}\n</trkseg></trk></gpx>`;
  }

  root.FitFile = { unzipFirst, fitRecords, fitToGpx, isFit };
})(typeof window !== "undefined" ? window : globalThis);
