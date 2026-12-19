/**
 * Read the GPS position from a JPEG's EXIF block, if the camera or drone wrote one. Pure (takes an
 * ArrayBuffer), so it is tested in node. Returns { lat, lon } or null. Reads only the first 256 KB.
 */
export function readExifGps(buffer) {
  try {
    const v = new DataView(buffer, 0, Math.min(buffer.byteLength, 262144));
    if (v.byteLength < 4 || v.getUint16(0) !== 0xffd8) return null;
    let off = 2;
    while (off + 4 <= v.byteLength) {
      if (v.getUint8(off) !== 0xff) return null;
      const marker = v.getUint8(off + 1);
      const len = v.getUint16(off + 2);
      if (marker === 0xe1 && off + 10 <= v.byteLength && v.getUint32(off + 4) === 0x45786966 /* "Exif" */) {
        return readTiffGps(v, off + 10);
      }
      if (marker === 0xda || marker === 0xd9) return null; // image data starts: no EXIF before it
      off += 2 + len;
    }
  } catch {
    // A truncated or odd file has no usable position.
  }
  return null;
}

function readTiffGps(v, tiff) {
  const little = v.getUint16(tiff) === 0x4949;
  const u16 = (o) => v.getUint16(tiff + o, little);
  const u32 = (o) => v.getUint32(tiff + o, little);
  if (u16(2) !== 42) return null;
  const ifd0 = u32(4);
  const entries = (ifd) => {
    const n = u16(ifd);
    const out = new Map();
    for (let i = 0; i < n; i++) {
      const e = ifd + 2 + i * 12;
      out.set(u16(e), { type: u16(e + 2), count: u32(e + 4), at: e + 8 });
    }
    return out;
  };
  const gpsPtr = entries(ifd0).get(0x8825);
  if (!gpsPtr) return null;
  const gps = entries(u32(gpsPtr.at));
  const ascii = (tag) => {
    const e = gps.get(tag);
    return e ? String.fromCharCode(v.getUint8(tiff + e.at)) : '';
  };
  const dms = (tag) => {
    const e = gps.get(tag);
    if (!e || e.type !== 5 || e.count < 3) return NaN; // RATIONAL x 3
    const base = u32(e.at);
    const r = (k) => {
      const den = u32(base + k * 8 + 4);
      return den ? u32(base + k * 8) / den : NaN;
    };
    return r(0) + r(1) / 60 + r(2) / 3600;
  };
  let lat = dms(2);
  let lon = dms(4);
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
  if (ascii(1) === 'S') lat = -lat;
  if (ascii(3) === 'W') lon = -lon;
  if (Math.abs(lat) > 90 || Math.abs(lon) > 180 || (lat === 0 && lon === 0)) return null;
  return { lat, lon };
}
