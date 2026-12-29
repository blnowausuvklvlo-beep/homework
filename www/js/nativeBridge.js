/**
 * Native bridge between the web app and Capacitor Android plugins:
 * - Custom WeChatShare plugin (direct WeChat friend sharing, MediaStore Downloads save, runtime CAMERA permission)
 * - Optional @capacitor/camera fallback
 * - Graceful Web API fallbacks (navigator.share & anchor download) when running in a browser
 */

import { blobToBase64Chunks } from './imageUtils.js';
import { sanitizePathSegment } from './zip.js';

function getCapacitor() {
  return typeof window !== 'undefined' ? window.Capacitor : null;
}

function getWeChatPlugin() {
  return getCapacitor()?.Plugins?.WeChatShare || null;
}

function getCameraPlugin() {
  return getCapacitor()?.Plugins?.Camera || null;
}

export function isNativeAndroid() {
  const cap = getCapacitor();
  return Boolean(cap && typeof cap.isNativePlatform === 'function' && cap.isNativePlatform());
}

export async function ensureCameraPermission() {
  const plugin = getWeChatPlugin();
  if (!isNativeAndroid() || !plugin || typeof plugin.requestCameraPermission !== 'function') {
    return true;
  }
  try {
    const res = await plugin.requestCameraPermission();
    return Boolean(res?.granted);
  } catch {
    return false;
  }
}

export async function checkWeChatInstalled() {
  const plugin = getWeChatPlugin();
  if (!isNativeAndroid() || !plugin || typeof plugin.isWeChatInstalled !== 'function') {
    return false;
  }
  try {
    const res = await plugin.isWeChatInstalled();
    return Boolean(res?.installed);
  } catch {
    return false;
  }
}

/**
 * Attempts to open the native system camera via @capacitor/camera.
 * Returns a Blob on success, null if unavailable (caller should fall back to <input capture>),
 * or throws an Error on cancel (message 'USER_CANCELLED').
 */
export async function captureWithNativeCamera() {
  const cam = getCameraPlugin();
  if (!isNativeAndroid() || !cam || typeof cam.getPhoto !== 'function') {
    return null;
  }
  try {
    const result = await cam.getPhoto({
      quality: 90,
      allowEditing: false,
      resultType: 'uri',
      source: 'CAMERA',
      correctOrientation: true
    });
    if (!result?.webPath) return null;
    const response = await fetch(result.webPath);
    return await response.blob();
  } catch (err) {
    const msg = String(err?.message || err || '');
    if (/cancel/i.test(msg)) {
      const cancelErr = new Error('已取消拍照');
      cancelErr.code = 'USER_CANCELLED';
      throw cancelErr;
    }
    return null;
  }
}

function makeSessionId() {
  return `s_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

async function stageFilesNative(plugin, files) {
  const sessionId = makeSessionId();
  const stagedNames = [];
  const usedNames = new Set();

  for (const file of files) {
    const rawName = sanitizePathSegment(file.name || 'file.jpg', 'file.jpg');
    let finalName = rawName;
    if (usedNames.has(finalName)) {
      const dot = rawName.lastIndexOf('.');
      const stem = dot > 0 ? rawName.slice(0, dot) : rawName;
      const ext = dot > 0 ? rawName.slice(dot) : '';
      let n = 2;
      while (usedNames.has(`${stem}_${n}${ext}`)) n += 1;
      finalName = `${stem}_${n}${ext}`;
    }
    usedNames.add(finalName);

    const chunks = await blobToBase64Chunks(file.blob || file);
    for (let i = 0; i < chunks.length; i++) {
      await plugin.stageFile({
        sessionId,
        fileName: finalName,
        data: chunks[i],
        append: i > 0
      });
    }
    stagedNames.push(finalName);
  }
  return { sessionId, fileNames: stagedNames };
}

export function triggerBrowserDownload(blob, fileName) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  a.style.display = 'none';
  document.body.appendChild(a);
  a.click();
  setTimeout(() => {
    a.remove();
    URL.revokeObjectURL(url);
  }, 1500);
}

/**
 * Shares one or more files ({ blob, name, type }) either directly to WeChat friend
 * or via the system share sheet.
 */
async function shareFiles(files, { mimeType = 'image/jpeg', title = '分享作业', target = 'wechat' } = {}) {
  if (!files || files.length === 0) {
    throw new Error('没有可分享的文件');
  }

  const plugin = getWeChatPlugin();
  if (isNativeAndroid() && plugin && typeof plugin.shareStagedFiles === 'function') {
    const { sessionId, fileNames } = await stageFilesNative(plugin, files);
    const res = await plugin.shareStagedFiles({
      sessionId,
      fileNames,
      mimeType,
      title,
      target
    });
    return {
      mode: res?.mode || (target === 'wechat' ? 'wechat' : 'system'),
      fallbackUsed: Boolean(res?.fallbackUsed),
      wechatInstalled: res?.wechatInstalled !== false
    };
  }

  // Web browser fallback: Web Share API Level 2 (supports files on mobile browsers)
  const webFiles = files.map((f) => {
    const blob = f.blob || f;
    return new File([blob], f.name, { type: f.type || mimeType || blob.type });
  });

  if (typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
    const canShareFiles = typeof navigator.canShare === 'function' ? navigator.canShare({ files: webFiles }) : true;
    if (canShareFiles) {
      try {
        await navigator.share({ files: webFiles, title });
        return { mode: 'web-share', fallbackUsed: false };
      } catch (err) {
        if (err && err.name === 'AbortError') {
          return { mode: 'cancelled', cancelled: true };
        }
        // Fall through to download fallback
      }
    }
  }

  // Final browser fallback: trigger downloads
  for (const wf of webFiles) {
    triggerBrowserDownload(wf, wf.name);
  }
  return { mode: 'download', fallbackUsed: true };
}

export function shareFilesToWeChat(files, options = {}) {
  return shareFiles(files, { ...options, target: 'wechat' });
}

export function shareFilesSystem(files, options = {}) {
  return shareFiles(files, { ...options, target: 'system' });
}

/**
 * Saves a single Blob (typically a generated ZIP) to Android Downloads/作业拍拍/
 * via MediaStore (API 29+) or legacy Downloads folder, or triggers browser download.
 */
export async function saveFileToDevice(blob, fileName, mimeType = 'application/zip') {
  const safeName = sanitizePathSegment(fileName, '作业导出.zip');
  const plugin = getWeChatPlugin();

  if (isNativeAndroid() && plugin && typeof plugin.saveStagedFileToDownloads === 'function') {
    const { sessionId, fileNames } = await stageFilesNative(plugin, [{ blob, name: safeName }]);
    try {
      const res = await plugin.saveStagedFileToDownloads({
        sessionId,
        fileName: fileNames[0],
        mimeType
      });
      return { saved: true, path: res?.savedPath || `Download/作业拍拍/${fileNames[0]}` };
    } finally {
      try { await plugin.cleanupStaging?.({ sessionId }); } catch {}
    }
  }

  triggerBrowserDownload(blob, safeName);
  return { saved: true, path: `浏览器下载/${safeName}` };
}

/**
 * Registers an Android hardware back button listener if Capacitor App plugin is present.
 */
export function onNativeBackButton(handler) {
  const appPlugin = getCapacitor()?.Plugins?.App;
  if (!isNativeAndroid() || !appPlugin || typeof appPlugin.addListener !== 'function') {
    return () => {};
  }
  const listenerPromise = appPlugin.addListener('backButton', handler);
  return () => {
    Promise.resolve(listenerPromise).then((h) => h?.remove?.()).catch(() => {});
  };
}
