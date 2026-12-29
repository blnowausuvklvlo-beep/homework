/**
 * Zero-dependency IndexedDB storage layer for 作业拍拍.
 * NOTE: Root parentId / folderId always uses "" (empty string) instead of null,
 * because IndexedDB index key ranges (IDBKeyRange.only("")) work reliably
 * across all Android WebView versions and browsers.
 */

const DB_NAME = 'HomeworkCamDB';
const DB_VERSION = 1;
const STORE_FOLDERS = 'folders';
const STORE_PHOTOS = 'photos';

let dbPromise = null;

function generateId(prefix = 'id') {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `${prefix}_${crypto.randomUUID()}`;
  }
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
}

function reqToPromise(req) {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('IndexedDB request failed'));
  });
}

function txDone(tx) {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error || new Error('IndexedDB transaction failed'));
    tx.onabort = () => reject(tx.error || new Error('IndexedDB transaction aborted'));
  });
}

export function initDB() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = (event) => {
      const db = event.target.result;
      if (!db.objectStoreNames.contains(STORE_FOLDERS)) {
        const folderStore = db.createObjectStore(STORE_FOLDERS, { keyPath: 'id' });
        folderStore.createIndex('by_parent', 'parentId', { unique: false });
      }
      if (!db.objectStoreNames.contains(STORE_PHOTOS)) {
        const photoStore = db.createObjectStore(STORE_PHOTOS, { keyPath: 'id' });
        photoStore.createIndex('by_folder', 'folderId', { unique: false });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('无法打开本地数据库'));
  });
  return dbPromise;
}

export async function getAllFolders() {
  const db = await initDB();
  const tx = db.transaction(STORE_FOLDERS, 'readonly');
  const items = await reqToPromise(tx.objectStore(STORE_FOLDERS).getAll());
  return items.sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'));
}

export async function getFoldersByParent(parentId = '') {
  const normalized = parentId || '';
  const db = await initDB();
  const tx = db.transaction(STORE_FOLDERS, 'readonly');
  const idx = tx.objectStore(STORE_FOLDERS).index('by_parent');
  const items = await reqToPromise(idx.getAll(IDBKeyRange.only(normalized)));
  return items.sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'));
}

export async function getFolder(id) {
  if (!id) return null;
  const db = await initDB();
  const tx = db.transaction(STORE_FOLDERS, 'readonly');
  return (await reqToPromise(tx.objectStore(STORE_FOLDERS).get(id))) || null;
}

export async function createFolder({ name, parentId = '', color = '#2563EB' }) {
  const cleanName = String(name || '').trim();
  if (!cleanName) throw new Error('文件夹名称不能为空');
  const now = Date.now();
  const folder = {
    id: generateId('fld'),
    parentId: parentId || '',
    name: cleanName,
    color: color || '#2563EB',
    createdAt: now,
    updatedAt: now
  };
  const db = await initDB();
  const tx = db.transaction(STORE_FOLDERS, 'readwrite');
  tx.objectStore(STORE_FOLDERS).add(folder);
  await txDone(tx);
  return folder;
}

export async function updateFolder(id, patch) {
  const db = await initDB();
  const tx = db.transaction(STORE_FOLDERS, 'readwrite');
  const store = tx.objectStore(STORE_FOLDERS);
  const existing = await reqToPromise(store.get(id));
  if (!existing) throw new Error('文件夹不存在');
  const updated = {
    ...existing,
    ...patch,
    id: existing.id,
    name: patch.name !== undefined ? String(patch.name).trim() : existing.name,
    updatedAt: Date.now()
  };
  if (!updated.name) throw new Error('文件夹名称不能为空');
  store.put(updated);
  await txDone(tx);
  return updated;
}

export function collectDescendantFolderIds(allFolders, rootId) {
  const childrenMap = new Map();
  for (const f of allFolders) {
    const pid = f.parentId || '';
    if (!childrenMap.has(pid)) childrenMap.set(pid, []);
    childrenMap.get(pid).push(f.id);
  }
  const result = new Set();
  const stack = [...(childrenMap.get(rootId) || [])];
  while (stack.length) {
    const cur = stack.pop();
    if (result.has(cur)) continue;
    result.add(cur);
    const next = childrenMap.get(cur);
    if (next) stack.push(...next);
  }
  return result;
}

export async function moveFolder(id, newParentId = '') {
  const targetParent = newParentId || '';
  if (id === targetParent) throw new Error('不能将文件夹移动到自身内部');
  const allFolders = await getAllFolders();
  const descendants = collectDescendantFolderIds(allFolders, id);
  if (descendants.has(targetParent)) {
    throw new Error('不能将文件夹移动到自己的子文件夹中');
  }
  return updateFolder(id, { parentId: targetParent });
}

export async function deleteFolderRecursive(id) {
  const allFolders = await getAllFolders();
  const descendants = collectDescendantFolderIds(allFolders, id);
  const folderIdsToDelete = [id, ...descendants];

  const db = await initDB();
  const tx = db.transaction([STORE_FOLDERS, STORE_PHOTOS], 'readwrite');
  const folderStore = tx.objectStore(STORE_FOLDERS);
  const photoStore = tx.objectStore(STORE_PHOTOS);
  const photoIdx = photoStore.index('by_folder');

  let deletedPhotos = 0;
  for (const fid of folderIdsToDelete) {
    const keys = await reqToPromise(photoIdx.getAllKeys(IDBKeyRange.only(fid)));
    for (const pk of keys) {
      photoStore.delete(pk);
      deletedPhotos += 1;
    }
    folderStore.delete(fid);
  }
  await txDone(tx);
  return { deletedFolders: folderIdsToDelete.length, deletedPhotos };
}

export async function getPhotosByFolder(folderId = '') {
  const normalized = folderId || '';
  const db = await initDB();
  const tx = db.transaction(STORE_PHOTOS, 'readonly');
  const idx = tx.objectStore(STORE_PHOTOS).index('by_folder');
  const items = await reqToPromise(idx.getAll(IDBKeyRange.only(normalized)));
  return items.sort((a, b) => b.createdAt - a.createdAt);
}

export async function getAllPhotos() {
  const db = await initDB();
  const tx = db.transaction(STORE_PHOTOS, 'readonly');
  return reqToPromise(tx.objectStore(STORE_PHOTOS).getAll());
}

export async function getPhoto(id) {
  if (!id) return null;
  const db = await initDB();
  const tx = db.transaction(STORE_PHOTOS, 'readonly');
  return (await reqToPromise(tx.objectStore(STORE_PHOTOS).get(id))) || null;
}

export async function addPhoto({ folderId = '', name, note = '', mimeType = 'image/jpeg', width = 0, height = 0, size = 0, blob, thumbBlob }) {
  const now = Date.now();
  const photo = {
    id: generateId('pho'),
    folderId: folderId || '',
    name: String(name || '').trim() || `作业_${now}`,
    note: String(note || '').trim(),
    mimeType: mimeType || blob?.type || 'image/jpeg',
    width,
    height,
    size: size || blob?.size || 0,
    blob,
    thumbBlob: thumbBlob || blob,
    createdAt: now,
    updatedAt: now
  };
  const db = await initDB();
  const tx = db.transaction(STORE_PHOTOS, 'readwrite');
  tx.objectStore(STORE_PHOTOS).add(photo);
  await txDone(tx);
  return photo;
}

export async function updatePhoto(id, patch) {
  const db = await initDB();
  const tx = db.transaction(STORE_PHOTOS, 'readwrite');
  const store = tx.objectStore(STORE_PHOTOS);
  const existing = await reqToPromise(store.get(id));
  if (!existing) throw new Error('照片不存在');
  const updated = {
    ...existing,
    ...patch,
    id: existing.id,
    name: patch.name !== undefined ? String(patch.name).trim() || existing.name : existing.name,
    note: patch.note !== undefined ? String(patch.note).trim() : existing.note,
    updatedAt: Date.now()
  };
  store.put(updated);
  await txDone(tx);
  return updated;
}

export async function movePhotos(photoIds, targetFolderId = '') {
  const normalized = targetFolderId || '';
  const db = await initDB();
  const tx = db.transaction(STORE_PHOTOS, 'readwrite');
  const store = tx.objectStore(STORE_PHOTOS);
  const now = Date.now();
  for (const id of photoIds) {
    const existing = await reqToPromise(store.get(id));
    if (existing) {
      existing.folderId = normalized;
      existing.updatedAt = now;
      store.put(existing);
    }
  }
  await txDone(tx);
}

export async function deletePhotos(photoIds) {
  const db = await initDB();
  const tx = db.transaction(STORE_PHOTOS, 'readwrite');
  const store = tx.objectStore(STORE_PHOTOS);
  for (const id of photoIds) {
    store.delete(id);
  }
  await txDone(tx);
  return photoIds.length;
}

export async function getAncestors(folderId = '') {
  if (!folderId) return [];
  const allFolders = await getAllFolders();
  const map = new Map(allFolders.map((f) => [f.id, f]));
  const chain = [];
  const seen = new Set();
  let cur = map.get(folderId);
  while (cur && !seen.has(cur.id)) {
    seen.add(cur.id);
    chain.unshift(cur);
    cur = cur.parentId ? map.get(cur.parentId) : null;
  }
  return chain;
}

/**
 * Computes direct subfolder count, direct photo count, and recursive total photo count
 * for every folder (plus root "").
 */
export async function getFolderStatsMap() {
  const [folders, photos] = await Promise.all([getAllFolders(), getAllPhotos()]);
  const childrenMap = new Map();
  const directPhotoCount = new Map();
  const directPhotoSize = new Map();

  for (const f of folders) {
    const pid = f.parentId || '';
    if (!childrenMap.has(pid)) childrenMap.set(pid, []);
    childrenMap.get(pid).push(f.id);
  }
  for (const p of photos) {
    const fid = p.folderId || '';
    directPhotoCount.set(fid, (directPhotoCount.get(fid) || 0) + 1);
    directPhotoSize.set(fid, (directPhotoSize.get(fid) || 0) + (p.size || 0));
  }

  const stats = new Map();
  const memo = new Map();

  function computeRecursive(fid) {
    if (memo.has(fid)) return memo.get(fid);
    const childIds = childrenMap.get(fid) || [];
    let totalPhotos = directPhotoCount.get(fid) || 0;
    let totalSize = directPhotoSize.get(fid) || 0;
    for (const cid of childIds) {
      const sub = computeRecursive(cid);
      totalPhotos += sub.totalPhotos;
      totalSize += sub.totalSize;
    }
    const res = {
      directSubfolders: childIds.length,
      directPhotos: directPhotoCount.get(fid) || 0,
      totalPhotos,
      totalSize
    };
    memo.set(fid, res);
    stats.set(fid, res);
    return res;
  }

  computeRecursive('');
  for (const f of folders) computeRecursive(f.id);
  return stats;
}

/**
 * Collects files and empty folders for ZIP export preserving nested directory structure.
 * If both folderIds and photoIds are empty, exports the subtree under baseFolderId.
 */
export async function collectSubtreeForExport({ folderIds = [], photoIds = [], baseFolderId = '' } = {}) {
  const [allFolders, allPhotos] = await Promise.all([getAllFolders(), getAllPhotos()]);
  const folderMap = new Map(allFolders.map((f) => [f.id, f]));
  const childrenMap = new Map();
  const photosByFolder = new Map();

  for (const f of allFolders) {
    const pid = f.parentId || '';
    if (!childrenMap.has(pid)) childrenMap.set(pid, []);
    childrenMap.get(pid).push(f);
  }
  for (const list of childrenMap.values()) {
    list.sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'));
  }
  for (const p of allPhotos) {
    const fid = p.folderId || '';
    if (!photosByFolder.has(fid)) photosByFolder.set(fid, []);
    photosByFolder.get(fid).push(p);
  }
  for (const list of photosByFolder.values()) {
    list.sort((a, b) => a.createdAt - b.createdAt);
  }

  const files = [];
  const emptyDirs = [];
  const includedFolderIds = new Set();
  const includedPhotoIds = new Set();

  function walkFolder(folder, prefixPath) {
    if (includedFolderIds.has(folder.id)) return;
    includedFolderIds.add(folder.id);
    const currentPath = prefixPath ? `${prefixPath}/${folder.name}` : folder.name;
    const subFolders = childrenMap.get(folder.id) || [];
    const folderPhotos = photosByFolder.get(folder.id) || [];

    if (subFolders.length === 0 && folderPhotos.length === 0) {
      emptyDirs.push(currentPath);
      return;
    }

    for (const p of folderPhotos) {
      if (includedPhotoIds.has(p.id)) continue;
      includedPhotoIds.add(p.id);
      files.push({
        id: p.id,
        name: p.name,
        note: p.note || '',
        mimeType: p.mimeType || 'image/jpeg',
        blob: p.blob,
        size: p.size || p.blob?.size || 0,
        createdAt: p.createdAt,
        folderPath: currentPath
      });
    }
    for (const sub of subFolders) {
      walkFolder(sub, currentPath);
    }
  }

  const explicitSelection = folderIds.length > 0 || photoIds.length > 0;
  if (!explicitSelection) {
    // Export entire subtree under baseFolderId
    if (baseFolderId && folderMap.has(baseFolderId)) {
      walkFolder(folderMap.get(baseFolderId), '');
    } else {
      const rootPhotos = photosByFolder.get('') || [];
      for (const p of rootPhotos) {
        includedPhotoIds.add(p.id);
        files.push({
          id: p.id,
          name: p.name,
          note: p.note || '',
          mimeType: p.mimeType || 'image/jpeg',
          blob: p.blob,
          size: p.size || p.blob?.size || 0,
          createdAt: p.createdAt,
          folderPath: ''
        });
      }
      const rootFolders = childrenMap.get('') || [];
      for (const rf of rootFolders) {
        walkFolder(rf, '');
      }
    }
  } else {
    for (const fid of folderIds) {
      const folder = folderMap.get(fid);
      if (folder) walkFolder(folder, '');
    }
    const photoMap = new Map(allPhotos.map((p) => [p.id, p]));
    for (const pid of photoIds) {
      if (includedPhotoIds.has(pid)) continue;
      const p = photoMap.get(pid);
      if (!p) continue;
      includedPhotoIds.add(p.id);
      files.push({
        id: p.id,
        name: p.name,
        note: p.note || '',
        mimeType: p.mimeType || 'image/jpeg',
        blob: p.blob,
        size: p.size || p.blob?.size || 0,
        createdAt: p.createdAt,
        folderPath: ''
      });
    }
  }

  const totalSize = files.reduce((sum, f) => sum + (f.size || 0), 0);
  const notesCount = files.filter((f) => f.note && f.note.trim().length > 0).length;

  return {
    files,
    emptyDirs,
    folderCount: includedFolderIds.size,
    photoCount: files.length,
    notesCount,
    totalSize
  };
}
