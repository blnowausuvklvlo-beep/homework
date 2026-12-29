/**
 * Main application coordinator for 作业拍拍.
 * Manages folder navigation, CRUD, multi-select batch operations, photo viewer,
 * ZIP export (preserving nested folders + optional 备注说明.txt), and WeChat sharing.
 */

import {
  addPhoto,
  collectDescendantFolderIds,
  collectSubtreeForExport,
  createFolder,
  deleteFolderRecursive,
  deletePhotos,
  getAllFolders,
  getAncestors,
  getFolder,
  getFoldersByParent,
  getFolderStatsMap,
  getPhotosByFolder,
  initDB,
  moveFolder,
  movePhotos,
  updateFolder,
  updatePhoto
} from './db.js';
import {
  ensureExtension,
  formatFileSize,
  formatTimestamp,
  generatePhotoName,
  processImageSource,
  rotateImageBlob
} from './imageUtils.js';
import { buildZip, sanitizePathSegment } from './zip.js';
import {
  onNativeBackButton,
  saveFileToDevice,
  shareFilesSystem,
  shareFilesToWeChat
} from './nativeBridge.js';
import { CameraController } from './camera.js';
import {
  confirmDialog,
  FOLDER_COLORS,
  openActionSheet,
  renderBreadcrumbs,
  renderColorPicker,
  renderFoldersGrid,
  renderFolderTreeList,
  renderPhotosGrid,
  revokeThumbUrls,
  showToast
} from './ui.js';

const WECHAT_DIRECT_IMAGE_LIMIT = 9;

const state = {
  currentFolderId: '',
  currentFolderName: '全部作业',
  ancestors: [],
  folders: [],
  photos: [],
  statsMap: new Map(),
  searchQuery: '',
  selectionMode: false,
  selectedFolderIds: new Set(),
  selectedPhotoIds: new Set(),
  viewerIndex: -1,
  viewerUrl: null,
  folderModalMode: 'create', // 'create' | 'rename'
  folderModalTargetId: null,
  folderModalColor: FOLDER_COLORS[0],
  editingPhotoId: null,
  moveContext: null, // { folderIds: [], photoIds: [], targetId: '' }
  zipContext: null   // { subtree, blob, fileName }
};

const els = {
  headerTitle: document.getElementById('header-title'),
  btnBack: document.getElementById('btn-back'),
  btnToggleSelect: document.getElementById('btn-toggle-select'),
  btnHeaderExport: document.getElementById('btn-header-export'),
  breadcrumbBar: document.getElementById('breadcrumb-bar'),
  statsSearchBar: document.getElementById('stats-search-bar'),
  folderStats: document.getElementById('folder-stats'),
  searchInput: document.getElementById('search-input'),
  foldersSection: document.getElementById('folders-section'),
  foldersGrid: document.getElementById('folders-grid'),
  photosSection: document.getElementById('photos-section'),
  photosGrid: document.getElementById('photos-grid'),
  emptyState: document.getElementById('empty-state'),
  emptyTitle: document.getElementById('empty-title'),
  emptyDesc: document.getElementById('empty-desc'),
  emptyBtnCamera: document.getElementById('empty-btn-camera'),
  emptyBtnFolder: document.getElementById('empty-btn-folder'),
  emptyBtnImport: document.getElementById('empty-btn-import'),
  searchEmpty: document.getElementById('search-empty'),
  btnClearSearch: document.getElementById('btn-clear-search'),
  normalDock: document.getElementById('normal-dock'),
  dockNewFolder: document.getElementById('dock-new-folder'),
  dockImport: document.getElementById('dock-import'),
  dockCamera: document.getElementById('dock-camera'),
  dockExport: document.getElementById('dock-export'),
  dockSelect: document.getElementById('dock-select'),
  batchBar: document.getElementById('batch-bar'),
  batchCount: document.getElementById('batch-count'),
  batchSelectAll: document.getElementById('batch-select-all'),
  batchWechat: document.getElementById('batch-wechat'),
  batchZip: document.getElementById('batch-zip'),
  batchMove: document.getElementById('batch-move'),
  batchDelete: document.getElementById('batch-delete'),
  importInput: document.getElementById('input-import-gallery'),

  // Folder modal
  folderModal: document.getElementById('folder-modal'),
  folderModalTitle: document.getElementById('folder-modal-title'),
  folderNameInput: document.getElementById('folder-name-input'),
  folderColorPicker: document.getElementById('folder-color-picker'),
  folderModalClose: document.getElementById('folder-modal-close'),
  folderModalCancel: document.getElementById('folder-modal-cancel'),
  folderModalSubmit: document.getElementById('folder-modal-submit'),

  // Photo viewer
  viewerModal: document.getElementById('viewer-modal'),
  viewerClose: document.getElementById('viewer-close'),
  viewerTitle: document.getElementById('viewer-title'),
  viewerMeta: document.getElementById('viewer-meta'),
  viewerCounter: document.getElementById('viewer-counter'),
  viewerStage: document.getElementById('viewer-stage'),
  viewerImg: document.getElementById('viewer-img'),
  viewerPrev: document.getElementById('viewer-prev'),
  viewerNext: document.getElementById('viewer-next'),
  viewerNoteBar: document.getElementById('viewer-note-bar'),
  viewerRotate: document.getElementById('viewer-rotate'),
  viewerEdit: document.getElementById('viewer-edit'),
  viewerWechat: document.getElementById('viewer-wechat'),
  viewerShare: document.getElementById('viewer-share'),
  viewerMove: document.getElementById('viewer-move'),
  viewerDelete: document.getElementById('viewer-delete'),

  // Photo edit modal
  photoEditModal: document.getElementById('photo-edit-modal'),
  photoEditName: document.getElementById('photo-edit-name'),
  photoEditNote: document.getElementById('photo-edit-note'),
  photoEditClose: document.getElementById('photo-edit-close'),
  photoEditCancel: document.getElementById('photo-edit-cancel'),
  photoEditSave: document.getElementById('photo-edit-save'),

  // Move modal
  moveModal: document.getElementById('move-modal'),
  moveModalTitle: document.getElementById('move-modal-title'),
  moveTreeList: document.getElementById('move-tree-list'),
  moveModalClose: document.getElementById('move-modal-close'),
  moveModalCancel: document.getElementById('move-modal-cancel'),
  moveModalConfirm: document.getElementById('move-modal-confirm'),

  // ZIP modal
  zipModal: document.getElementById('zip-modal'),
  zipSummary: document.getElementById('zip-summary'),
  zipConfigArea: document.getElementById('zip-config-area'),
  zipFilenameInput: document.getElementById('zip-filename-input'),
  zipNotesOption: document.getElementById('zip-notes-option'),
  zipIncludeNotes: document.getElementById('zip-include-notes'),
  zipProgressArea: document.getElementById('zip-progress-area'),
  zipProgressBar: document.getElementById('zip-progress-bar'),
  zipProgressText: document.getElementById('zip-progress-text'),
  zipReadyArea: document.getElementById('zip-ready-area'),
  zipReadySize: document.getElementById('zip-ready-size'),
  zipActionWechat: document.getElementById('zip-action-wechat'),
  zipActionSave: document.getElementById('zip-action-save'),
  zipActionShare: document.getElementById('zip-action-share'),
  zipModalFooter: document.getElementById('zip-modal-footer'),
  zipModalClose: document.getElementById('zip-modal-close'),
  zipModalCancel: document.getElementById('zip-modal-cancel'),
  zipModalStart: document.getElementById('zip-modal-start')
};

const camera = new CameraController({
  onSavePhoto: async ({ folderId, processed, rawFile, name, note }) => {
    const imgData = processed || (await processImageSource(rawFile));
    const saved = await addPhoto({
      folderId,
      name,
      note,
      mimeType: imgData.mimeType,
      width: imgData.width,
      height: imgData.height,
      size: imgData.size,
      blob: imgData.blob,
      thumbBlob: imgData.thumbBlob
    });
    if (folderId === state.currentFolderId) {
      await refreshView();
    }
    return saved;
  },
  onToast: showToast,
  onOpenGalleryFallback: () => els.importInput.click()
});

camera.onDeletePhoto = async (photoId) => {
  await deletePhotos([photoId]);
  await refreshView();
};

function filteredFolders() {
  const q = state.searchQuery.trim().toLowerCase();
  if (!q) return state.folders;
  return state.folders.filter((f) => f.name.toLowerCase().includes(q));
}

function filteredPhotos() {
  const q = state.searchQuery.trim().toLowerCase();
  if (!q) return state.photos;
  return state.photos.filter(
    (p) => p.name.toLowerCase().includes(q) || (p.note && p.note.toLowerCase().includes(q))
  );
}

async function navigateToFolder(folderId = '') {
  exitSelectionMode(false);
  state.currentFolderId = folderId || '';
  state.searchQuery = '';
  els.searchInput.value = '';
  await refreshView();
}

async function refreshView() {
  const [currentFolder, ancestors, folders, photos, statsMap] = await Promise.all([
    state.currentFolderId ? getFolder(state.currentFolderId) : Promise.resolve(null),
    getAncestors(state.currentFolderId),
    getFoldersByParent(state.currentFolderId),
    getPhotosByFolder(state.currentFolderId),
    getFolderStatsMap()
  ]);

  // If current folder was deleted externally, jump back to root
  if (state.currentFolderId && !currentFolder) {
    state.currentFolderId = '';
    return refreshView();
  }

  state.currentFolderName = currentFolder ? currentFolder.name : '全部作业';
  state.ancestors = ancestors;
  state.folders = folders;
  state.photos = photos;
  state.statsMap = statsMap;

  // Prune stale selections
  const validFolderIds = new Set(folders.map((f) => f.id));
  const validPhotoIds = new Set(photos.map((p) => p.id));
  for (const id of state.selectedFolderIds) if (!validFolderIds.has(id)) state.selectedFolderIds.delete(id);
  for (const id of state.selectedPhotoIds) if (!validPhotoIds.has(id)) state.selectedPhotoIds.delete(id);

  renderView();
}

function renderView() {
  revokeThumbUrls();

  els.headerTitle.textContent = state.currentFolderName;
  els.btnBack.classList.toggle('hidden', !state.currentFolderId);
  els.btnToggleSelect.textContent = state.selectionMode ? '完成' : '多选';

  renderBreadcrumbs(els.breadcrumbBar, state.ancestors, (id) => navigateToFolder(id));

  const totalEmpty = state.folders.length === 0 && state.photos.length === 0;
  const fList = filteredFolders();
  const pList = filteredPhotos();
  const searchNoMatch = !totalEmpty && fList.length === 0 && pList.length === 0;

  els.statsSearchBar.classList.toggle('hidden', totalEmpty);
  if (!totalEmpty) {
    const curStat = state.statsMap.get(state.currentFolderId) || { directSubfolders: 0, totalPhotos: 0, totalSize: 0 };
    els.folderStats.textContent = `${state.folders.length} 个文件夹 · 含子项共 ${curStat.totalPhotos} 张（${formatFileSize(curStat.totalSize)}）`;
  }

  els.emptyState.classList.toggle('hidden', !totalEmpty);
  if (totalEmpty) {
    els.emptyTitle.textContent = state.currentFolderId
      ? `「${state.currentFolderName}」还是空的`
      : '开始整理你的作业吧';
    els.emptyDesc.textContent = state.currentFolderId
      ? '直接点击拍作业存入这个文件夹，也可以继续在里面新建子文件夹'
      : '先新建科目/周次文件夹（支持多层嵌套），然后在里面直接拍照存入';
  }

  els.searchEmpty.classList.toggle('hidden', !searchNoMatch);
  els.foldersSection.classList.toggle('hidden', fList.length === 0);
  els.photosSection.classList.toggle('hidden', pList.length === 0);

  if (fList.length > 0) {
    renderFoldersGrid({
      container: els.foldersGrid,
      folders: fList,
      statsMap: state.statsMap,
      selectionMode: state.selectionMode,
      selectedFolderIds: state.selectedFolderIds,
      onOpenFolder: (id) => navigateToFolder(id),
      onToggleSelect: (id) => toggleSelect('folder', id),
      onEnterSelect: (type, id) => enterSelectionMode(type, id),
      onOpenMenu: (folder) => showFolderMenu(folder)
    });
  }

  if (pList.length > 0) {
    renderPhotosGrid({
      container: els.photosGrid,
      photos: pList,
      selectionMode: state.selectionMode,
      selectedPhotoIds: state.selectedPhotoIds,
      onOpenViewer: (index) => openViewer(pList[index]?.id),
      onToggleSelect: (id) => toggleSelect('photo', id),
      onEnterSelect: (type, id) => enterSelectionMode(type, id)
    });
  }

  updateBatchBar();
}

function enterSelectionMode(initialType = null, initialId = null) {
  state.selectionMode = true;
  if (initialType === 'folder' && initialId) state.selectedFolderIds.add(initialId);
  if (initialType === 'photo' && initialId) state.selectedPhotoIds.add(initialId);
  renderView();
}

function exitSelectionMode(rerender = true) {
  state.selectionMode = false;
  state.selectedFolderIds.clear();
  state.selectedPhotoIds.clear();
  if (rerender) renderView();
}

function toggleSelect(type, id) {
  const set = type === 'folder' ? state.selectedFolderIds : state.selectedPhotoIds;
  if (set.has(id)) set.delete(id);
  else set.add(id);
  renderView();
}

function updateBatchBar() {
  els.normalDock.classList.toggle('hidden', state.selectionMode);
  els.batchBar.classList.toggle('hidden', !state.selectionMode);
  if (!state.selectionMode) return;

  const count = state.selectedFolderIds.size + state.selectedPhotoIds.size;
  const fList = filteredFolders();
  const pList = filteredPhotos();
  const totalVisible = fList.length + pList.length;

  els.batchCount.textContent = `已选 ${count} 项`;
  els.batchSelectAll.textContent = count > 0 && count >= totalVisible ? '取消全选' : '全选';
  const disabled = count === 0;
  els.batchWechat.disabled = disabled;
  els.batchZip.disabled = disabled;
  els.batchMove.disabled = disabled;
  els.batchDelete.disabled = disabled;
}

function toggleSelectAll() {
  const fList = filteredFolders();
  const pList = filteredPhotos();
  const total = fList.length + pList.length;
  const selected = state.selectedFolderIds.size + state.selectedPhotoIds.size;
  if (selected >= total && total > 0) {
    state.selectedFolderIds.clear();
    state.selectedPhotoIds.clear();
  } else {
    fList.forEach((f) => state.selectedFolderIds.add(f.id));
    pList.forEach((p) => state.selectedPhotoIds.add(p.id));
  }
  renderView();
}

/* ---------------- Folder Create / Rename / Menu ---------------- */

function openFolderModal({ mode = 'create', folder = null } = {}) {
  state.folderModalMode = mode;
  state.folderModalTargetId = folder?.id || null;
  state.folderModalColor = folder?.color || FOLDER_COLORS[Math.floor(Math.random() * FOLDER_COLORS.length)];

  els.folderModalTitle.textContent = mode === 'create' ? '新建文件夹' : '重命名文件夹';
  els.folderNameInput.value = folder?.name || '';
  renderColorPicker(els.folderColorPicker, state.folderModalColor, (c) => {
    state.folderModalColor = c;
  });
  els.folderModal.classList.remove('hidden');
  setTimeout(() => els.folderNameInput.focus(), 60);
}

function closeFolderModal() {
  els.folderModal.classList.add('hidden');
}

async function submitFolderModal() {
  const name = els.folderNameInput.value.trim();
  if (!name) {
    showToast('请输入文件夹名称', 'error');
    return;
  }
  try {
    if (state.folderModalMode === 'create') {
      await createFolder({ name, parentId: state.currentFolderId, color: state.folderModalColor });
      showToast(`已创建「${name}」`, 'success');
    } else if (state.folderModalTargetId) {
      await updateFolder(state.folderModalTargetId, { name, color: state.folderModalColor });
      showToast('文件夹已更新', 'success');
    }
    closeFolderModal();
    await refreshView();
  } catch (err) {
    showToast(err?.message || '操作失败', 'error');
  }
}

function showFolderMenu(folder) {
  openActionSheet({
    title: `📁 ${folder.name}`,
    actions: [
      { label: '打开文件夹', onClick: () => navigateToFolder(folder.id) },
      { label: '在此文件夹内拍作业', onClick: () => camera.open({ folderId: folder.id, folderName: folder.name }) },
      { label: '重命名 / 改颜色', onClick: () => openFolderModal({ mode: 'rename', folder }) },
      { label: '移动到...', onClick: () => openMoveModal({ folderIds: [folder.id], photoIds: [] }) },
      { label: '导出此文件夹为 ZIP', onClick: () => openZipModal({ folderIds: [folder.id], photoIds: [], suggestedName: folder.name }) },
      {
        label: '分享内含照片到微信',
        variant: 'wechat',
        onClick: () => shareSelectionToWeChat({ folderIds: [folder.id], photoIds: [], label: folder.name })
      },
      {
        label: '删除文件夹（含子内容）',
        variant: 'danger',
        onClick: async () => {
          const ok = await confirmDialog({
            title: '删除文件夹',
            message: `确定删除「${folder.name}」以及里面的所有子文件夹和作业照片吗？此操作无法撤销。`,
            okText: '删除',
            danger: true
          });
          if (!ok) return;
          const res = await deleteFolderRecursive(folder.id);
          showToast(`已删除 ${res.deletedFolders} 个文件夹、${res.deletedPhotos} 张照片`, 'success');
          await refreshView();
        }
      }
    ]
  });
}

/* ---------------- Gallery Import ---------------- */

async function handleGalleryImport(files) {
  if (!files || files.length === 0) return;
  let successCount = 0;
  for (let i = 0; i < files.length; i++) {
    const file = files[i];
    if (!file.type.startsWith('image/')) continue;
    try {
      const processed = await processImageSource(file);
      const rawBase = file.name.replace(/\.[^.]+$/, '').trim() || generatePhotoName(i + 1);
      await addPhoto({
        folderId: state.currentFolderId,
        name: rawBase,
        note: '',
        mimeType: processed.mimeType,
        width: processed.width,
        height: processed.height,
        size: processed.size,
        blob: processed.blob,
        thumbBlob: processed.thumbBlob
      });
      successCount += 1;
    } catch {
      // Skip unreadable files
    }
  }
  await refreshView();
  if (successCount > 0) {
    showToast(`已导入 ${successCount} 张照片到「${state.currentFolderName}」`, 'success');
  } else {
    showToast('未能导入所选图片', 'error');
  }
}

/* ---------------- Move Modal ---------------- */

async function openMoveModal({ folderIds = [], photoIds = [] }) {
  if (folderIds.length === 0 && photoIds.length === 0) return;
  const allFolders = await getAllFolders();
  const disabledIds = new Set();
  for (const fid of folderIds) {
    disabledIds.add(fid);
    const desc = collectDescendantFolderIds(allFolders, fid);
    for (const d of desc) disabledIds.add(d);
  }

  state.moveContext = {
    folderIds,
    photoIds,
    targetId: state.currentFolderId && !disabledIds.has(state.currentFolderId) ? state.currentFolderId : ''
  };

  els.moveModalTitle.textContent = `移动 ${folderIds.length + photoIds.length} 项到...`;
  renderFolderTreeList({
    container: els.moveTreeList,
    allFolders,
    disabledIds,
    selectedId: state.moveContext.targetId,
    onSelect: (id) => {
      if (state.moveContext) state.moveContext.targetId = id;
    }
  });
  els.moveModal.classList.remove('hidden');
}

function closeMoveModal() {
  state.moveContext = null;
  els.moveModal.classList.add('hidden');
}

async function confirmMoveModal() {
  if (!state.moveContext) return;
  const { folderIds, photoIds, targetId } = state.moveContext;
  try {
    for (const fid of folderIds) {
      await moveFolder(fid, targetId);
    }
    if (photoIds.length > 0) {
      await movePhotos(photoIds, targetId);
    }
    closeMoveModal();
    exitSelectionMode(false);
    await refreshView();
    showToast('移动成功', 'success');
  } catch (err) {
    showToast(err?.message || '移动失败', 'error');
  }
}

/* ---------------- Batch Delete ---------------- */

async function handleBatchDelete() {
  const fIds = Array.from(state.selectedFolderIds);
  const pIds = Array.from(state.selectedPhotoIds);
  if (fIds.length === 0 && pIds.length === 0) return;

  const ok = await confirmDialog({
    title: '批量删除',
    message: `确定删除所选的 ${fIds.length > 0 ? `${fIds.length} 个文件夹（含子内容）` : ''}${fIds.length > 0 && pIds.length > 0 ? ' 和 ' : ''}${pIds.length > 0 ? `${pIds.length} 张照片` : ''} 吗？`,
    okText: '删除',
    danger: true
  });
  if (!ok) return;

  for (const fid of fIds) await deleteFolderRecursive(fid);
  if (pIds.length > 0) await deletePhotos(pIds);

  exitSelectionMode(false);
  await refreshView();
  showToast('已删除所选内容', 'success');
}

/* ---------------- Full-Screen Photo Viewer ---------------- */

function openViewer(photoId) {
  const idx = state.photos.findIndex((p) => p.id === photoId);
  if (idx < 0) return;
  state.viewerIndex = idx;
  els.viewerModal.classList.remove('hidden');
  renderViewerCurrent();
}

function closeViewer() {
  if (state.viewerUrl) {
    URL.revokeObjectURL(state.viewerUrl);
    state.viewerUrl = null;
  }
  state.viewerIndex = -1;
  els.viewerImg.classList.remove('zoomed');
  els.viewerImg.removeAttribute('src');
  els.viewerModal.classList.add('hidden');
}

function renderViewerCurrent() {
  const photo = state.photos[state.viewerIndex];
  if (!photo) {
    closeViewer();
    return;
  }
  if (state.viewerUrl) URL.revokeObjectURL(state.viewerUrl);
  state.viewerUrl = URL.createObjectURL(photo.blob);
  els.viewerImg.src = state.viewerUrl;
  els.viewerImg.classList.remove('zoomed');
  els.viewerTitle.textContent = photo.name;
  els.viewerMeta.textContent = `${formatTimestamp(photo.createdAt)} · ${formatFileSize(photo.size)}`;
  els.viewerCounter.textContent = `${state.viewerIndex + 1} / ${state.photos.length}`;

  els.viewerPrev.classList.toggle('hidden', state.viewerIndex <= 0);
  els.viewerNext.classList.toggle('hidden', state.viewerIndex >= state.photos.length - 1);

  if (photo.note) {
    els.viewerNoteBar.textContent = `备注：${photo.note}`;
    els.viewerNoteBar.classList.remove('hidden');
  } else {
    els.viewerNoteBar.classList.add('hidden');
  }
}

function currentViewerPhoto() {
  return state.photos[state.viewerIndex] || null;
}

async function rotateCurrentViewerPhoto() {
  const photo = currentViewerPhoto();
  if (!photo) return;
  try {
    const rotated = await rotateImageBlob(photo.blob, 90);
    await updatePhoto(photo.id, {
      blob: rotated.blob,
      thumbBlob: rotated.thumbBlob,
      width: rotated.width,
      height: rotated.height,
      size: rotated.size
    });
    await refreshView();
    renderViewerCurrent();
    showToast('已旋转并保存', 'success');
  } catch {
    showToast('旋转失败', 'error');
  }
}

function openPhotoEditModal(photo) {
  state.editingPhotoId = photo.id;
  els.photoEditName.value = photo.name;
  els.photoEditNote.value = photo.note || '';
  els.photoEditModal.classList.remove('hidden');
  setTimeout(() => els.photoEditName.focus(), 60);
}

function closePhotoEditModal() {
  state.editingPhotoId = null;
  els.photoEditModal.classList.add('hidden');
}

async function savePhotoEditModal() {
  if (!state.editingPhotoId) return;
  const name = els.photoEditName.value.trim();
  const note = els.photoEditNote.value.trim();
  if (!name) {
    showToast('名称不能为空', 'error');
    return;
  }
  await updatePhoto(state.editingPhotoId, { name, note });
  closePhotoEditModal();
  await refreshView();
  if (state.viewerIndex >= 0) renderViewerCurrent();
  showToast('已保存修改', 'success');
}

/* ---------------- WeChat & System Share ---------------- */

function notifyShareResult(result, label = '分享') {
  if (!result || result.cancelled) return;
  if (result.mode === 'download') {
    showToast(`浏览器不支持直连微信，已为您下载${label}`, 'info', 3400);
  } else if (result.fallbackUsed && result.wechatInstalled === false) {
    showToast('未检测到微信，已打开系统分享面板', 'info', 3000);
  } else if (result.fallbackUsed) {
    showToast('已打开系统分享面板，请选择微信好友', 'info', 2800);
  }
}

async function sharePhotosDirectly(photos, target = 'wechat') {
  if (!photos || photos.length === 0) return;

  if (target === 'wechat' && photos.length > WECHAT_DIRECT_IMAGE_LIMIT) {
    const packAsZip = await confirmDialog({
      title: '微信单次最多发送 9 张图片',
      message: `你选择了 ${photos.length} 张作业照片，微信直接分享单次最多支持 ${WECHAT_DIRECT_IMAGE_LIMIT} 张。\n\n是否改为打包成 1 个 ZIP 压缩包后直接发送给微信好友？`,
      okText: '打包成 ZIP 分享',
      cancelText: '取消'
    });
    if (packAsZip) {
      await openZipModal({
        folderIds: Array.from(state.selectedFolderIds),
        photoIds: Array.from(state.selectedPhotoIds),
        suggestedName: state.currentFolderName
      });
    }
    return;
  }

  try {
    const files = photos.map((p) => ({
      blob: p.blob,
      name: sanitizePathSegment(ensureExtension(p.name, p.mimeType), 'homework.jpg'),
      type: p.mimeType || 'image/jpeg'
    }));
    const fn = target === 'wechat' ? shareFilesToWeChat : shareFilesSystem;
    const res = await fn(files, { mimeType: 'image/jpeg', title: '分享作业照片' });
    notifyShareResult(res, '图片');
  } catch (err) {
    showToast(err?.message || '分享失败', 'error');
  }
}

async function shareSelectionToWeChat({ folderIds = [], photoIds = [], label = state.currentFolderName } = {}) {
  const subtree = await collectSubtreeForExport({
    folderIds,
    photoIds,
    baseFolderId: state.currentFolderId
  });
  if (subtree.files.length === 0) {
    showToast('所选内容中没有作业照片', 'error');
    return;
  }
  if (subtree.files.length > WECHAT_DIRECT_IMAGE_LIMIT) {
    const packAsZip = await confirmDialog({
      title: '微信单次最多发送 9 张图片',
      message: `「${label}」内共有 ${subtree.files.length} 张照片，建议打包成 ZIP 后发给微信好友（还能完整保留嵌套文件夹目录）。`,
      okText: '打包成 ZIP 分享',
      cancelText: '取消'
    });
    if (packAsZip) {
      await openZipModal({ folderIds, photoIds, suggestedName: label });
    }
    return;
  }
  await sharePhotosDirectly(subtree.files, 'wechat');
}

/* ---------------- ZIP Export Flow ---------------- */

function defaultZipStem(baseName) {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  const dateTag = `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}`;
  return sanitizePathSegment(`${baseName || '作业导出'}_${dateTag}`, `作业导出_${dateTag}`);
}

async function openZipModal({ folderIds = [], photoIds = [], suggestedName = null } = {}) {
  const subtree = await collectSubtreeForExport({
    folderIds,
    photoIds,
    baseFolderId: state.currentFolderId
  });

  if (subtree.photoCount === 0 && subtree.folderCount === 0) {
    showToast('当前没有可导出的文件夹或作业照片', 'error');
    return;
  }

  state.zipContext = { subtree, blob: null, fileName: '' };

  const baseTitle = suggestedName || (state.currentFolderId ? state.currentFolderName : '全部作业');
  els.zipFilenameInput.value = defaultZipStem(baseTitle);
  els.zipSummary.innerHTML =
    `将导出 <strong>${subtree.folderCount}</strong> 个文件夹、<strong>${subtree.photoCount}</strong> 张作业照片（原始大小约 ${formatFileSize(subtree.totalSize)}），并完整保留嵌套目录结构。`;
  els.zipNotesOption.classList.toggle('hidden', subtree.notesCount === 0);
  els.zipIncludeNotes.checked = true;

  els.zipConfigArea.classList.remove('hidden');
  els.zipProgressArea.classList.add('hidden');
  els.zipReadyArea.classList.add('hidden');
  els.zipModalFooter.classList.remove('hidden');
  els.zipProgressBar.style.width = '0%';
  els.zipModalStart.disabled = false;

  els.zipModal.classList.remove('hidden');
}

function closeZipModal() {
  state.zipContext = null;
  els.zipModal.classList.add('hidden');
}

async function startZipBuild() {
  if (!state.zipContext) return;
  const { subtree } = state.zipContext;
  const stem = sanitizePathSegment(els.zipFilenameInput.value.replace(/\.zip$/i, ''), '作业导出');
  const fileName = `${stem}.zip`;
  state.zipContext.fileName = fileName;

  els.zipConfigArea.classList.add('hidden');
  els.zipProgressArea.classList.remove('hidden');
  els.zipModalStart.disabled = true;
  els.zipProgressText.textContent = '正在准备文件...';

  try {
    const entries = [];
    for (const dirPath of subtree.emptyDirs) {
      entries.push({ path: dirPath, isDir: true });
    }
    for (const f of subtree.files) {
      const safeFile = ensureExtension(sanitizePathSegment(f.name, '作业'), f.mimeType);
      const zipPath = f.folderPath ? `${f.folderPath}/${safeFile}` : safeFile;
      entries.push({
        path: zipPath,
        data: f.blob,
        isDir: false,
        mtime: new Date(f.createdAt || Date.now())
      });
    }

    if (els.zipIncludeNotes.checked && subtree.notesCount > 0) {
      const lines = ['作业拍拍 - 备注说明清单', '========================', ''];
      for (const f of subtree.files) {
        if (!f.note) continue;
        const label = f.folderPath ? `${f.folderPath}/${f.name}` : f.name;
        lines.push(`• ${label}`);
        lines.push(`  备注：${f.note}`);
        lines.push('');
      }
      entries.push({
        path: '备注说明.txt',
        data: lines.join('\r\n'),
        isDir: false,
        mtime: new Date()
      });
    }

    const zipBlob = await buildZip(entries, (ratio) => {
      const pct = Math.round(ratio * 100);
      els.zipProgressBar.style.width = `${pct}%`;
      els.zipProgressText.textContent = `正在打包... ${pct}%`;
    });

    state.zipContext.blob = zipBlob;
    els.zipProgressArea.classList.add('hidden');
    els.zipReadyArea.classList.remove('hidden');
    els.zipModalFooter.classList.add('hidden');
    els.zipReadySize.textContent = `共 ${formatFileSize(zipBlob.size)}`;
  } catch (err) {
    els.zipConfigArea.classList.remove('hidden');
    els.zipProgressArea.classList.add('hidden');
    els.zipModalStart.disabled = false;
    showToast(err?.message || '打包失败', 'error');
  }
}

/* ---------------- Event Binding ---------------- */

function bindEvents() {
  els.btnBack.addEventListener('click', () => {
    const parent = state.ancestors.length >= 2 ? state.ancestors[state.ancestors.length - 2].id : '';
    navigateToFolder(parent);
  });

  els.btnToggleSelect.addEventListener('click', () => {
    if (state.selectionMode) exitSelectionMode();
    else enterSelectionMode();
  });

  els.btnHeaderExport.addEventListener('click', () => openZipModal());
  els.dockExport.addEventListener('click', () => openZipModal());
  els.dockSelect.addEventListener('click', () => {
    if (state.selectionMode) exitSelectionMode();
    else enterSelectionMode();
  });

  const openNewFolder = () => openFolderModal({ mode: 'create' });
  els.dockNewFolder.addEventListener('click', openNewFolder);
  els.emptyBtnFolder.addEventListener('click', openNewFolder);

  const openCamera = () => camera.open({ folderId: state.currentFolderId, folderName: state.currentFolderName });
  els.dockCamera.addEventListener('click', openCamera);
  els.emptyBtnCamera.addEventListener('click', openCamera);

  const openImport = () => els.importInput.click();
  els.dockImport.addEventListener('click', openImport);
  els.emptyBtnImport.addEventListener('click', openImport);

  els.importInput.addEventListener('change', async (e) => {
    const files = Array.from(e.target.files || []);
    e.target.value = '';
    await handleGalleryImport(files);
  });

  els.searchInput.addEventListener('input', (e) => {
    state.searchQuery = e.target.value;
    renderView();
  });
  els.btnClearSearch.addEventListener('click', () => {
    state.searchQuery = '';
    els.searchInput.value = '';
    renderView();
  });

  // Batch actions
  els.batchSelectAll.addEventListener('click', toggleSelectAll);
  els.batchWechat.addEventListener('click', () =>
    shareSelectionToWeChat({
      folderIds: Array.from(state.selectedFolderIds),
      photoIds: Array.from(state.selectedPhotoIds)
    })
  );
  els.batchZip.addEventListener('click', () =>
    openZipModal({
      folderIds: Array.from(state.selectedFolderIds),
      photoIds: Array.from(state.selectedPhotoIds)
    })
  );
  els.batchMove.addEventListener('click', () =>
    openMoveModal({
      folderIds: Array.from(state.selectedFolderIds),
      photoIds: Array.from(state.selectedPhotoIds)
    })
  );
  els.batchDelete.addEventListener('click', handleBatchDelete);

  // Folder modal
  els.folderModalClose.addEventListener('click', closeFolderModal);
  els.folderModalCancel.addEventListener('click', closeFolderModal);
  els.folderModalSubmit.addEventListener('click', submitFolderModal);
  els.folderNameInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') submitFolderModal();
  });

  // Viewer modal
  els.viewerClose.addEventListener('click', closeViewer);
  els.viewerPrev.addEventListener('click', () => {
    if (state.viewerIndex > 0) {
      state.viewerIndex -= 1;
      renderViewerCurrent();
    }
  });
  els.viewerNext.addEventListener('click', () => {
    if (state.viewerIndex < state.photos.length - 1) {
      state.viewerIndex += 1;
      renderViewerCurrent();
    }
  });
  els.viewerImg.addEventListener('click', () => els.viewerImg.classList.toggle('zoomed'));
  els.viewerRotate.addEventListener('click', rotateCurrentViewerPhoto);
  els.viewerEdit.addEventListener('click', () => {
    const p = currentViewerPhoto();
    if (p) openPhotoEditModal(p);
  });
  els.viewerWechat.addEventListener('click', () => {
    const p = currentViewerPhoto();
    if (p) sharePhotosDirectly([p], 'wechat');
  });
  els.viewerShare.addEventListener('click', () => {
    const p = currentViewerPhoto();
    if (p) sharePhotosDirectly([p], 'system');
  });
  els.viewerMove.addEventListener('click', () => {
    const p = currentViewerPhoto();
    if (p) {
      closeViewer();
      openMoveModal({ folderIds: [], photoIds: [p.id] });
    }
  });
  els.viewerDelete.addEventListener('click', async () => {
    const p = currentViewerPhoto();
    if (!p) return;
    const ok = await confirmDialog({
      title: '删除照片',
      message: `确定删除「${p.name}」吗？`,
      okText: '删除',
      danger: true
    });
    if (!ok) return;
    await deletePhotos([p.id]);
    await refreshView();
    if (state.photos.length === 0) closeViewer();
    else {
      state.viewerIndex = Math.min(state.viewerIndex, state.photos.length - 1);
      renderViewerCurrent();
    }
    showToast('已删除', 'success');
  });

  // Viewer touch swipe left/right
  let touchStartX = 0;
  els.viewerStage.addEventListener('touchstart', (e) => {
    touchStartX = e.changedTouches[0]?.clientX || 0;
  }, { passive: true });
  els.viewerStage.addEventListener('touchend', (e) => {
    if (els.viewerImg.classList.contains('zoomed')) return;
    const dx = (e.changedTouches[0]?.clientX || 0) - touchStartX;
    if (dx > 60 && state.viewerIndex > 0) {
      state.viewerIndex -= 1;
      renderViewerCurrent();
    } else if (dx < -60 && state.viewerIndex < state.photos.length - 1) {
      state.viewerIndex += 1;
      renderViewerCurrent();
    }
  }, { passive: true });

  // Photo edit modal
  els.photoEditClose.addEventListener('click', closePhotoEditModal);
  els.photoEditCancel.addEventListener('click', closePhotoEditModal);
  els.photoEditSave.addEventListener('click', savePhotoEditModal);

  // Move modal
  els.moveModalClose.addEventListener('click', closeMoveModal);
  els.moveModalCancel.addEventListener('click', closeMoveModal);
  els.moveModalConfirm.addEventListener('click', confirmMoveModal);

  // ZIP modal
  els.zipModalClose.addEventListener('click', closeZipModal);
  els.zipModalCancel.addEventListener('click', closeZipModal);
  els.zipModalStart.addEventListener('click', startZipBuild);

  els.zipActionWechat.addEventListener('click', async () => {
    if (!state.zipContext?.blob) return;
    try {
      const res = await shareFilesToWeChat(
        [{ blob: state.zipContext.blob, name: state.zipContext.fileName, type: 'application/zip' }],
        { mimeType: 'application/zip', title: state.zipContext.fileName }
      );
      notifyShareResult(res, ' ZIP 压缩包');
    } catch (err) {
      showToast(err?.message || '发送失败', 'error');
    }
  });

  els.zipActionSave.addEventListener('click', async () => {
    if (!state.zipContext?.blob) return;
    try {
      const res = await saveFileToDevice(state.zipContext.blob, state.zipContext.fileName, 'application/zip');
      showToast(`已保存至：${res.path}`, 'success', 3200);
    } catch (err) {
      showToast(err?.message || '保存失败', 'error');
    }
  });

  els.zipActionShare.addEventListener('click', async () => {
    if (!state.zipContext?.blob) return;
    try {
      const res = await shareFilesSystem(
        [{ blob: state.zipContext.blob, name: state.zipContext.fileName, type: 'application/zip' }],
        { mimeType: 'application/zip', title: state.zipContext.fileName }
      );
      notifyShareResult(res, ' ZIP 压缩包');
    } catch (err) {
      showToast(err?.message || '分享失败', 'error');
    }
  });

  // Android hardware back button handling
  onNativeBackButton(() => {
    if (camera.isReviewOpen()) {
      camera.dismissReview();
    } else if (camera.isOpen) {
      camera.close();
    } else if (!els.photoEditModal.classList.contains('hidden')) {
      closePhotoEditModal();
    } else if (!els.viewerModal.classList.contains('hidden')) {
      closeViewer();
    } else if (!els.zipModal.classList.contains('hidden')) {
      closeZipModal();
    } else if (!els.moveModal.classList.contains('hidden')) {
      closeMoveModal();
    } else if (!els.folderModal.classList.contains('hidden')) {
      closeFolderModal();
    } else if (state.selectionMode) {
      exitSelectionMode();
    } else if (state.currentFolderId) {
      const parent = state.ancestors.length >= 2 ? state.ancestors[state.ancestors.length - 2].id : '';
      navigateToFolder(parent);
    }
  });
}

async function registerServiceWorkerIfWeb() {
  const isNative = Boolean(window.Capacitor?.isNativePlatform?.());
  if (!isNative && 'serviceWorker' in navigator && /^https?:/.test(location.protocol)) {
    try {
      await navigator.serviceWorker.register('./sw.js');
    } catch {
      // Optional enhancement
    }
  }
}

async function bootstrap() {
  bindEvents();
  try {
    await initDB();
    await refreshView();
  } catch (err) {
    showToast(`本地存储初始化失败：${err?.message || err}`, 'error', 4000);
  }
  registerServiceWorkerIfWeb();
}

bootstrap();
