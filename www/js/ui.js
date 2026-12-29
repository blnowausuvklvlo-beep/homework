/**
 * DOM rendering, Blob Object URL lifecycle management, toast, confirm dialog,
 * action sheet, and folder tree picker utilities.
 */

import { formatFileSize } from './imageUtils.js';

export const FOLDER_COLORS = [
  '#2563EB', // 蓝
  '#059669', // 绿
  '#D97706', // 橙
  '#DC2626', // 红
  '#7C3AED', // 紫
  '#0891B2'  // 青
];

let activeThumbUrls = [];

export function revokeThumbUrls() {
  for (const url of activeThumbUrls) {
    URL.revokeObjectURL(url);
  }
  activeThumbUrls = [];
}

function makeThumbUrl(blob) {
  const url = URL.createObjectURL(blob);
  activeThumbUrls.push(url);
  return url;
}

export function showToast(message, type = 'info', duration = 2400) {
  const container = document.getElementById('toast-container');
  const el = document.createElement('div');
  el.className = `toast ${type}`;
  el.textContent = message;
  container.appendChild(el);
  setTimeout(() => {
    el.style.opacity = '0';
    el.style.transition = 'opacity 0.2s ease';
    setTimeout(() => el.remove(), 220);
  }, duration);
}

export function confirmDialog({ title = '确认操作', message = '', okText = '确定', cancelText = '取消', danger = false }) {
  return new Promise((resolve) => {
    const modal = document.getElementById('confirm-modal');
    const titleEl = document.getElementById('confirm-title');
    const msgEl = document.getElementById('confirm-message');
    const okBtn = document.getElementById('confirm-ok');
    const cancelBtn = document.getElementById('confirm-cancel');

    titleEl.textContent = title;
    msgEl.textContent = message;
    okBtn.textContent = okText;
    cancelBtn.textContent = cancelText;
    okBtn.className = danger ? 'btn btn-danger' : 'btn btn-primary';

    const cleanup = (val) => {
      modal.classList.add('hidden');
      okBtn.removeEventListener('click', onOk);
      cancelBtn.removeEventListener('click', onCancel);
      resolve(val);
    };
    const onOk = () => cleanup(true);
    const onCancel = () => cleanup(false);

    okBtn.addEventListener('click', onOk);
    cancelBtn.addEventListener('click', onCancel);
    modal.classList.remove('hidden');
  });
}

export function openActionSheet({ title = '操作', actions = [] }) {
  const backdrop = document.getElementById('sheet-backdrop');
  const titleEl = document.getElementById('sheet-title');
  const btnsEl = document.getElementById('sheet-buttons');
  const cancelBtn = document.getElementById('sheet-cancel');

  titleEl.textContent = title;
  btnsEl.innerHTML = '';

  const close = () => {
    backdrop.classList.add('hidden');
    cancelBtn.onclick = null;
    backdrop.onclick = null;
  };

  for (const act of actions) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `sheet-btn ${act.variant || ''}`;
    btn.textContent = act.label;
    btn.addEventListener('click', () => {
      close();
      act.onClick?.();
    });
    btnsEl.appendChild(btn);
  }

  cancelBtn.onclick = close;
  backdrop.onclick = (e) => {
    if (e.target === backdrop) close();
  };
  backdrop.classList.remove('hidden');
}

export function renderBreadcrumbs(container, ancestors, onNavigate) {
  container.innerHTML = '';
  const items = [{ id: '', name: '全部作业' }, ...ancestors];
  items.forEach((item, idx) => {
    if (idx > 0) {
      const sep = document.createElement('span');
      sep.className = 'crumb-sep';
      sep.textContent = '›';
      container.appendChild(sep);
    }
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `crumb-btn ${idx === items.length - 1 ? 'active' : ''}`;
    btn.textContent = item.name;
    btn.addEventListener('click', () => onNavigate(item.id));
    container.appendChild(btn);
  });
  container.scrollLeft = container.scrollWidth;
}

function createFolderIconSvg() {
  return `<svg viewBox="0 0 24 24" width="21" height="21" fill="currentColor"><path d="M10 4H4a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-8l-2-2z"/></svg>`;
}

function bindPressHandlers(el, { onTap, onLongPress }) {
  let timer = null;
  let longPressed = false;
  let startX = 0;
  let startY = 0;

  el.addEventListener('pointerdown', (e) => {
    if (e.button && e.button !== 0) return;
    if (e.target.closest('.folder-more-btn')) return;
    longPressed = false;
    startX = e.clientX;
    startY = e.clientY;
    timer = setTimeout(() => {
      longPressed = true;
      onLongPress?.();
    }, 480);
  });

  const cancelTimer = () => {
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
  };

  el.addEventListener('pointermove', (e) => {
    if (Math.abs(e.clientX - startX) > 10 || Math.abs(e.clientY - startY) > 10) {
      cancelTimer();
    }
  });
  el.addEventListener('pointerup', cancelTimer);
  el.addEventListener('pointercancel', cancelTimer);
  el.addEventListener('contextmenu', (e) => {
    if (onLongPress) e.preventDefault();
  });

  el.addEventListener('click', (e) => {
    if (e.target.closest('.folder-more-btn')) return;
    if (longPressed) {
      longPressed = false;
      return;
    }
    onTap?.();
  });
}

export function renderFoldersGrid({
  container,
  folders,
  statsMap,
  selectionMode,
  selectedFolderIds,
  onOpenFolder,
  onToggleSelect,
  onEnterSelect,
  onOpenMenu
}) {
  container.innerHTML = '';
  for (const folder of folders) {
    const stat = statsMap.get(folder.id) || { directSubfolders: 0, directPhotos: 0, totalPhotos: 0 };
    const isSelected = selectedFolderIds.has(folder.id);

    const card = document.createElement('div');
    card.className = `folder-card ${isSelected ? 'selected' : ''}`;

    const top = document.createElement('div');
    top.className = 'folder-card-top';

    const badge = document.createElement('div');
    badge.className = 'folder-icon-badge';
    badge.style.background = folder.color || '#2563EB';
    badge.innerHTML = createFolderIconSvg();
    top.appendChild(badge);

    if (selectionMode) {
      const check = document.createElement('div');
      check.className = 'select-check';
      check.textContent = isSelected ? '✓' : '';
      card.appendChild(check);
    } else {
      const moreBtn = document.createElement('button');
      moreBtn.type = 'button';
      moreBtn.className = 'folder-more-btn';
      moreBtn.setAttribute('aria-label', '文件夹操作');
      moreBtn.textContent = '⋮';
      moreBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        onOpenMenu(folder);
      });
      top.appendChild(moreBtn);
    }

    const nameEl = document.createElement('div');
    nameEl.className = 'folder-name';
    nameEl.textContent = folder.name;

    const metaEl = document.createElement('div');
    metaEl.className = 'folder-meta';
    const parts = [];
    if (stat.directSubfolders > 0) parts.push(`${stat.directSubfolders} 个子文件夹`);
    parts.push(`${stat.totalPhotos} 张作业`);
    metaEl.textContent = parts.join(' · ');

    card.append(top, nameEl, metaEl);

    bindPressHandlers(card, {
      onTap: () => {
        if (selectionMode) onToggleSelect(folder.id);
        else onOpenFolder(folder.id);
      },
      onLongPress: () => {
        if (!selectionMode) onEnterSelect('folder', folder.id);
      }
    });

    container.appendChild(card);
  }
}

export function renderPhotosGrid({
  container,
  photos,
  selectionMode,
  selectedPhotoIds,
  onOpenViewer,
  onToggleSelect,
  onEnterSelect
}) {
  container.innerHTML = '';
  photos.forEach((photo, index) => {
    const isSelected = selectedPhotoIds.has(photo.id);
    const card = document.createElement('div');
    card.className = `photo-card ${isSelected ? 'selected' : ''}`;

    const wrap = document.createElement('div');
    wrap.className = 'photo-thumb-wrap';

    const img = document.createElement('img');
    img.className = 'photo-thumb';
    img.loading = 'lazy';
    img.alt = photo.name;
    img.src = makeThumbUrl(photo.thumbBlob || photo.blob);
    wrap.appendChild(img);

    if (photo.note) {
      const noteBadge = document.createElement('span');
      noteBadge.className = 'photo-note-badge';
      noteBadge.textContent = '备注';
      wrap.appendChild(noteBadge);
    }

    if (selectionMode) {
      const check = document.createElement('div');
      check.className = 'select-check';
      check.textContent = isSelected ? '✓' : '';
      wrap.appendChild(check);
    }

    const caption = document.createElement('div');
    caption.className = 'photo-caption';
    caption.textContent = photo.name;
    caption.title = `${photo.name} (${formatFileSize(photo.size)})`;

    card.append(wrap, caption);

    bindPressHandlers(card, {
      onTap: () => {
        if (selectionMode) onToggleSelect(photo.id);
        else onOpenViewer(index);
      },
      onLongPress: () => {
        if (!selectionMode) onEnterSelect('photo', photo.id);
      }
    });

    container.appendChild(card);
  });
}

export function renderColorPicker(container, selectedColor, onSelect) {
  container.innerHTML = '';
  for (const color of FOLDER_COLORS) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `color-swatch ${color === selectedColor ? 'active' : ''}`;
    btn.style.background = color;
    btn.setAttribute('aria-label', color);
    btn.addEventListener('click', () => {
      onSelect(color);
      container.querySelectorAll('.color-swatch').forEach((el) => {
        el.classList.toggle('active', el === btn);
      });
    });
    container.appendChild(btn);
  }
}

export function renderFolderTreeList({
  container,
  allFolders,
  disabledIds,
  selectedId,
  onSelect
}) {
  container.innerHTML = '';
  const childrenMap = new Map();
  for (const f of allFolders) {
    const pid = f.parentId || '';
    if (!childrenMap.has(pid)) childrenMap.set(pid, []);
    childrenMap.get(pid).push(f);
  }

  const makeRow = (id, label, depth, color) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `tree-item ${selectedId === id ? 'selected' : ''}`;
    btn.style.paddingLeft = `${12 + depth * 20}px`;
    btn.disabled = disabledIds.has(id);

    const dot = document.createElement('span');
    dot.textContent = id === '' ? '🏠' : '📁';
    if (color && id !== '') dot.style.color = color;

    const text = document.createElement('span');
    text.textContent = label;
    btn.append(dot, text);

    btn.addEventListener('click', () => {
      if (btn.disabled) return;
      onSelect(id);
      container.querySelectorAll('.tree-item').forEach((el) => el.classList.remove('selected'));
      btn.classList.add('selected');
    });
    container.appendChild(btn);
  };

  makeRow('', '全部作业（根目录）', 0, null);

  function walk(parentId, depth) {
    const list = childrenMap.get(parentId) || [];
    for (const f of list) {
      makeRow(f.id, f.name, depth, f.color);
      walk(f.id, depth + 1);
    }
  }
  walk('', 1);
}
