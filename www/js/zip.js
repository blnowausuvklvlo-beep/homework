/**
 * Zero-dependency pure ES module ZIP archive builder (STORE method 0).
 * Supports UTF-8 Chinese filenames (flag 0x0800), nested directories,
 * explicit empty directory entries, IEEE 802.3 CRC-32, and duplicate deduplication.
 * Works identically in browsers, Android WebView, and Node.js tests.
 */

const UTF8_ENCODER = new TextEncoder();

// Precompute IEEE 802.3 CRC-32 lookup table
const CRC32_TABLE = new Uint32Array(256);
for (let i = 0; i < 256; i++) {
  let c = i;
  for (let k = 0; k < 8; k++) {
    c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
  }
  CRC32_TABLE[i] = c >>> 0;
}

export function crc32(bytes) {
  let crc = 0xFFFFFFFF;
  for (let i = 0; i < bytes.length; i++) {
    crc = CRC32_TABLE[(crc ^ bytes[i]) & 0xFF] ^ (crc >>> 8);
  }
  return (crc ^ 0xFFFFFFFF) >>> 0;
}

/**
 * Sanitizes a single folder or file name segment for cross-platform ZIP compatibility.
 */
export function sanitizePathSegment(name, fallback = '未命名') {
  const cleaned = String(name ?? '')
    .replace(/[\\/:*?"<>|\u0000-\u001F]/g, '_')
    .replace(/\s+/g, ' ')
    .replace(/\.+$/g, '')
    .trim();
  return cleaned || fallback;
}

function normalizeZipPath(rawPath, isDir) {
  const parts = String(rawPath || '')
    .replace(/\\/g, '/')
    .split('/')
    .map((p) => p.trim())
    .filter((p) => p.length > 0 && p !== '.' && p !== '..')
    .map((p) => sanitizePathSegment(p, 'item'));
  if (parts.length === 0) return isDir ? '' : 'file.bin';
  return isDir ? `${parts.join('/')}/` : parts.join('/');
}

function deduplicateFilePath(path, usedPaths) {
  if (!usedPaths.has(path)) {
    usedPaths.add(path);
    return path;
  }
  const slashIdx = path.lastIndexOf('/');
  const dir = slashIdx >= 0 ? path.slice(0, slashIdx + 1) : '';
  const baseName = slashIdx >= 0 ? path.slice(slashIdx + 1) : path;
  const dotIdx = baseName.lastIndexOf('.');
  const stem = dotIdx > 0 ? baseName.slice(0, dotIdx) : baseName;
  const ext = dotIdx > 0 ? baseName.slice(dotIdx) : '';

  let counter = 2;
  let candidate = `${dir}${stem} (${counter})${ext}`;
  while (usedPaths.has(candidate)) {
    counter += 1;
    candidate = `${dir}${stem} (${counter})${ext}`;
  }
  usedPaths.add(candidate);
  return candidate;
}

function toDosDateTime(dateObj) {
  const d = dateObj instanceof Date && !Number.isNaN(dateObj.getTime()) ? dateObj : new Date();
  const year = Math.max(1980, Math.min(2107, d.getFullYear()));
  const dosTime =
    ((d.getHours() & 0x1F) << 11) |
    ((d.getMinutes() & 0x3F) << 5) |
    ((Math.floor(d.getSeconds() / 2)) & 0x1F);
  const dosDate =
    (((year - 1980) & 0x7F) << 9) |
    (((d.getMonth() + 1) & 0x0F) << 5) |
    (d.getDate() & 0x1F);
  return { dosTime, dosDate };
}

async function toUint8Array(data) {
  if (!data) return new Uint8Array(0);
  if (data instanceof Uint8Array) return data;
  if (data instanceof ArrayBuffer) return new Uint8Array(data);
  if (typeof data.arrayBuffer === 'function') {
    return new Uint8Array(await data.arrayBuffer());
  }
  if (typeof data === 'string') {
    return UTF8_ENCODER.encode(data);
  }
  throw new TypeError('Unsupported ZIP entry data type');
}

/**
 * Builds a valid ZIP archive Blob from an array of entries:
 *   { path: string, data?: Uint8Array|ArrayBuffer|Blob|string, isDir?: boolean, mtime?: Date }
 */
export async function buildZip(entries, onProgress) {
  const localParts = [];
  const centralParts = [];
  const usedFilePaths = new Set();
  const usedDirPaths = new Set();

  let offset = 0;
  let totalEntries = 0;
  const totalCount = entries.length || 1;

  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i];
    const isDir = Boolean(entry.isDir);
    let normalized = normalizeZipPath(entry.path, isDir);
    if (!normalized) continue;

    if (isDir) {
      if (usedDirPaths.has(normalized)) continue;
      usedDirPaths.add(normalized);
    } else {
      normalized = deduplicateFilePath(normalized, usedFilePaths);
    }

    const nameBytes = UTF8_ENCODER.encode(normalized);
    const dataBytes = isDir ? new Uint8Array(0) : await toUint8Array(entry.data);
    const crc = isDir ? 0 : crc32(dataBytes);
    const { dosTime, dosDate } = toDosDateTime(entry.mtime);

    // Local File Header (30 bytes + filename)
    const lfh = new Uint8Array(30 + nameBytes.length);
    const lfhView = new DataView(lfh.buffer);
    lfhView.setUint32(0, 0x04034b50, true); // Local file header signature
    lfhView.setUint16(4, 20, true);         // Version needed to extract (2.0)
    lfhView.setUint16(6, 0x0800, true);     // General purpose bit flag: UTF-8
    lfhView.setUint16(8, 0, true);          // Compression method: STORE (0)
    lfhView.setUint16(10, dosTime, true);   // Last mod file time
    lfhView.setUint16(12, dosDate, true);   // Last mod file date
    lfhView.setUint32(14, crc, true);       // CRC-32
    lfhView.setUint32(18, dataBytes.length, true); // Compressed size
    lfhView.setUint32(22, dataBytes.length, true); // Uncompressed size
    lfhView.setUint16(26, nameBytes.length, true); // File name length
    lfhView.setUint16(28, 0, true);         // Extra field length
    lfh.set(nameBytes, 30);

    localParts.push(lfh);
    if (dataBytes.length > 0) {
      localParts.push(dataBytes);
    }

    // Central Directory File Header (46 bytes + filename)
    const cdh = new Uint8Array(46 + nameBytes.length);
    const cdhView = new DataView(cdh.buffer);
    cdhView.setUint32(0, 0x02014b50, true); // Central directory signature
    cdhView.setUint16(4, 20, true);         // Version made by
    cdhView.setUint16(6, 20, true);         // Version needed to extract
    cdhView.setUint16(8, 0x0800, true);     // General purpose bit flag: UTF-8
    cdhView.setUint16(10, 0, true);         // Compression method: STORE (0)
    cdhView.setUint16(12, dosTime, true);   // Last mod file time
    cdhView.setUint16(14, dosDate, true);   // Last mod file date
    cdhView.setUint32(16, crc, true);       // CRC-32
    cdhView.setUint32(20, dataBytes.length, true); // Compressed size
    cdhView.setUint32(24, dataBytes.length, true); // Uncompressed size
    cdhView.setUint16(28, nameBytes.length, true); // File name length
    cdhView.setUint16(30, 0, true);         // Extra field length
    cdhView.setUint16(32, 0, true);         // File comment length
    cdhView.setUint16(34, 0, true);         // Disk number start
    cdhView.setUint16(36, 0, true);         // Internal file attributes
    cdhView.setUint32(38, isDir ? 0x10 : 0, true); // External file attributes (0x10 = directory)
    cdhView.setUint32(42, offset, true);    // Relative offset of local header
    cdh.set(nameBytes, 46);

    centralParts.push(cdh);
    offset += lfh.length + dataBytes.length;
    totalEntries += 1;

    if (typeof onProgress === 'function') {
      onProgress((i + 1) / totalCount, normalized);
    }
  }

  let centralSize = 0;
  for (const part of centralParts) centralSize += part.length;

  // End of Central Directory Record (22 bytes)
  const eocd = new Uint8Array(22);
  const eocdView = new DataView(eocd.buffer);
  eocdView.setUint32(0, 0x06054b50, true); // EOCD signature
  eocdView.setUint16(4, 0, true);          // Number of this disk
  eocdView.setUint16(6, 0, true);          // Disk where CD starts
  eocdView.setUint16(8, totalEntries, true);  // Entries on this disk
  eocdView.setUint16(10, totalEntries, true); // Total entries
  eocdView.setUint32(12, centralSize, true);  // Size of central directory
  eocdView.setUint32(16, offset, true);       // Offset of start of CD
  eocdView.setUint16(20, 0, true);            // Comment length

  return new Blob([...localParts, ...centralParts, eocd], { type: 'application/zip' });
}
