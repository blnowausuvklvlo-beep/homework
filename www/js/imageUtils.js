/**
 * Image processing utilities: resize, JPEG encode, thumbnail generation,
 * lossless-orientation pixel rotation, safe chunked Base64 encoding, and formatting.
 */

const FULL_MAX_EDGE = 2048;
const FULL_QUALITY = 0.88;
const THUMB_MAX_EDGE = 360;
const THUMB_QUALITY = 0.75;

function canvasToBlob(canvas, type = 'image/jpeg', quality = FULL_QUALITY) {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => (blob ? resolve(blob) : reject(new Error('图片编码失败'))),
      type,
      quality
    );
  });
}

function loadImageElement(srcUrl) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('无法解码图片文件'));
    img.src = srcUrl;
  });
}

async function decodeToDrawable(source) {
  if (source instanceof HTMLCanvasElement) {
    return { drawable: source, width: source.width, height: source.height, cleanup: () => {} };
  }
  if (source instanceof Blob) {
    if (typeof createImageBitmap === 'function') {
      try {
        const bitmap = await createImageBitmap(source, { imageOrientation: 'from-image' });
        return {
          drawable: bitmap,
          width: bitmap.width,
          height: bitmap.height,
          cleanup: () => { try { bitmap.close(); } catch {} }
        };
      } catch {
        // Fallback to <img> element below
      }
    }
    const url = URL.createObjectURL(source);
    try {
      const img = await loadImageElement(url);
      return {
        drawable: img,
        width: img.naturalWidth || img.width,
        height: img.naturalHeight || img.height,
        cleanup: () => URL.revokeObjectURL(url)
      };
    } catch (err) {
      URL.revokeObjectURL(url);
      throw err;
    }
  }
  throw new TypeError('不支持的图片输入类型');
}

function calcFitSize(w, h, maxEdge) {
  const longest = Math.max(w, h);
  if (longest <= maxEdge) return { width: w, height: h };
  const scale = maxEdge / longest;
  return {
    width: Math.max(1, Math.round(w * scale)),
    height: Math.max(1, Math.round(h * scale))
  };
}

/**
 * Decodes a File, Blob, or Canvas, caps longest edge at maxEdge (default 2048px),
 * and produces both full JPEG blob and thumbnail JPEG blob.
 */
export async function processImageSource(source, { maxEdge = FULL_MAX_EDGE, quality = FULL_QUALITY } = {}) {
  const { drawable, width, height, cleanup } = await decodeToDrawable(source);
  try {
    const fullDim = calcFitSize(width, height, maxEdge);
    const fullCanvas = document.createElement('canvas');
    fullCanvas.width = fullDim.width;
    fullCanvas.height = fullDim.height;
    const fctx = fullCanvas.getContext('2d');
    fctx.fillStyle = '#FFFFFF';
    fctx.fillRect(0, 0, fullDim.width, fullDim.height);
    fctx.drawImage(drawable, 0, 0, fullDim.width, fullDim.height);
    const blob = await canvasToBlob(fullCanvas, 'image/jpeg', quality);

    const thumbDim = calcFitSize(fullDim.width, fullDim.height, THUMB_MAX_EDGE);
    const thumbCanvas = document.createElement('canvas');
    thumbCanvas.width = thumbDim.width;
    thumbCanvas.height = thumbDim.height;
    const tctx = thumbCanvas.getContext('2d');
    tctx.drawImage(fullCanvas, 0, 0, thumbDim.width, thumbDim.height);
    const thumbBlob = await canvasToBlob(thumbCanvas, 'image/jpeg', THUMB_QUALITY);

    return {
      blob,
      thumbBlob,
      mimeType: 'image/jpeg',
      width: fullDim.width,
      height: fullDim.height,
      size: blob.size
    };
  } finally {
    cleanup();
  }
}

/**
 * Rotates an image Blob by multiples of 90 degrees physically in pixel space,
 * ensuring WeChat and ZIP viewers display upright orientation regardless of EXIF.
 */
export async function rotateImageBlob(blob, degrees = 90) {
  const normalized = ((degrees % 360) + 360) % 360;
  if (normalized === 0) return processImageSource(blob);

  const { drawable, width, height, cleanup } = await decodeToDrawable(blob);
  try {
    const swap = normalized === 90 || normalized === 270;
    const canvas = document.createElement('canvas');
    canvas.width = swap ? height : width;
    canvas.height = swap ? width : height;
    const ctx = canvas.getContext('2d');
    ctx.translate(canvas.width / 2, canvas.height / 2);
    ctx.rotate((normalized * Math.PI) / 180);
    ctx.drawImage(drawable, -width / 2, -height / 2, width, height);
    return await processImageSource(canvas);
  } finally {
    cleanup();
  }
}

/**
 * Captures the current frame of an active <video> element at native video resolution.
 */
export async function captureVideoFrame(videoEl) {
  const w = videoEl.videoWidth;
  const h = videoEl.videoHeight;
  if (!w || !h) throw new Error('相机画面尚未准备好');
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  ctx.drawImage(videoEl, 0, 0, w, h);
  return processImageSource(canvas);
}

/**
 * Safely encodes a Uint8Array chunk to Base64 without spread-operator stack overflows.
 */
function uint8ToBase64(bytes) {
  let binary = '';
  const step = 0x4000; // 16KB inner loop slice
  for (let i = 0; i < bytes.length; i += step) {
    const slice = bytes.subarray(i, Math.min(i + step, bytes.length));
    for (let j = 0; j < slice.length; j++) {
      binary += String.fromCharCode(slice[j]);
    }
  }
  return btoa(binary);
}

/**
 * Converts a Blob into an array of Base64 chunks (default 256KB raw = multiple of 3 for clean concatenation,
 * though Android plugin writes each decoded chunk independently).
 */
export async function blobToBase64Chunks(blob, chunkSize = 262144) {
  const buffer = await blob.arrayBuffer();
  const bytes = new Uint8Array(buffer);
  if (bytes.length === 0) return [''];
  const chunks = [];
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    const slice = bytes.subarray(offset, Math.min(offset + chunkSize, bytes.length));
    chunks.push(uint8ToBase64(slice));
  }
  return chunks;
}

export function formatFileSize(bytes) {
  if (!bytes || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function formatTimestamp(ts) {
  const d = new Date(ts);
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function generatePhotoName(seq = 1) {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  return `作业_${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}_${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}_${pad(seq)}`;
}

export function ensureExtension(name, mimeType = 'image/jpeg') {
  const clean = String(name || '作业').trim();
  if (/\.(jpe?g|png|webp|gif|bmp)$/i.test(clean)) return clean;
  if (mimeType === 'image/png') return `${clean}.png`;
  if (mimeType === 'image/webp') return `${clean}.webp`;
  return `${clean}.jpg`;
}
