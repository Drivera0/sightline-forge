/**
 * A sector label as part of a storage key. A Forge storage key allows letters, digits, spaces and
 * : . _ - #. Grid labels (A1 .. D4) and most segment names ("Creek Bottom") are used as they are, so
 * existing keys never change. Any other character, and ":" (the key's separator) and "_" (the escape
 * itself), is written as _ and four hex digits ("Ridge/North" -> "Ridge_002fNorth"). The encoding is
 * one-to-one, so a key reads back to its name.
 */
export const sectorKeyPart = (label) => String(label).replace(/[^A-Za-z0-9. #-]/g, (c) => `_${c.charCodeAt(0).toString(16).padStart(4, '0')}`);

/** The label a key part was made from (the inverse of sectorKeyPart). */
export const sectorFromKeyPart = (part) => String(part).replace(/_([0-9a-f]{4})/g, (_, h) => String.fromCharCode(parseInt(h, 16)));
