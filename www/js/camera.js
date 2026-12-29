/**
 * Full-screen camera controller supporting:
 * - Single-shot mode with instant review sheet (rotate / rename / note / retake / save / save & continue)
 * - Burst (连拍) mode with bottom thumbnail strip & undo last shot
 * - 3x3 alignment grid, torch toggle (when supported), front/rear camera switching
 * - Guaranteed MediaStream track cleanup
 * - 1-tap fallback to native system camera (@capacitor/camera or <input capture>) and gallery picker
 */

import { captureVideoFrame, generatePhotoName, rotateImageBlob } from './imageUtils.js';
import { captureWithNativeCamera, ensureCameraPermission } from './nativeBridge.js';

export class CameraController {
  constructor({ onSavePhoto, onToast, onOpenGalleryFallback }) {
    this.onSavePhoto = onSavePhoto;
    this.onToast = onToast;
    this.onOpenGalleryFallback = onOpenGalleryFallback;

    this.stream = null;
    this.videoTrack = null;
    this.facingMode = 'environment';
    this.mode = 'single'; // 'single' | 'burst'
    this.gridVisible = true;
    this.torchOn = false;
    this.targetFolderId = '';
    this.targetFolderName = '全部作业';
    this.sessionCount = 0;
    this.burstItems = []; // { id, url }
    this.pendingShot = null; // { blob, thumbBlob, width, height, size, url }
    this.busy = false;
    this.isOpen = false;

    this.els = {
      overlay: document.getElementById('camera-overlay'),
      video: document.getElementById('camera-video'),
      grid: document.getElementById('camera-grid'),
      flash: document.getElementById('camera-flash'),
      errorBox: document.getElementById('camera-error'),
      errorMsg: document.getElementById('camera-error-msg'),
      targetFolder: document.getElementById('cam-target-folder'),
      btnClose: document.getElementById('cam-btn-close'),
      btnTorch: document.getElementById('cam-btn-torch'),
      btnGrid: document.getElementById('cam-btn-grid'),
      btnSwitch: document.getElementById('cam-btn-switch'),
      btnShutter: document.getElementById('cam-btn-shutter'),
      btnDone: document.getElementById('cam-btn-done'),
      btnNativeMini: document.getElementById('cam-btn-native-mini'),
      btnNativeFallback: document.getElementById('cam-btn-native-fallback'),
      btnGalleryFallback: document.getElementById('cam-btn-gallery-fallback'),
      modeSingle: document.getElementById('cam-mode-single'),
      modeBurst: document.getElementById('cam-mode-burst'),
      burstStrip: document.getElementById('cam-burst-strip'),
      burstThumbs: document.getElementById('cam-burst-thumbs'),
      burstUndo: document.getElementById('cam-burst-undo'),
      sessionBadge: document.getElementById('cam-session-count'),
      fallbackInput: document.getElementById('input-fallback-camera'),

      // Review modal
      reviewModal: document.getElementById('review-modal'),
      reviewImg: document.getElementById('review-preview-img'),
      reviewName: document.getElementById('review-name-input'),
      reviewNote: document.getElementById('review-note-input'),
      reviewClose: document.getElementById('review-close'),
      reviewRotateLeft: document.getElementById('review-rotate-left'),
      reviewRotateRight: document.getElementById('review-rotate-right'),
      reviewRetake: document.getElementById('review-btn-retake'),
      reviewSaveMore: document.getElementById('review-btn-save-more'),
      reviewSave: document.getElementById('review-btn-save')
    };

    this._bindEvents();
  }

  _bindEvents() {
    this.els.btnClose.addEventListener('click', () => this.close());
    this.els.btnDone.addEventListener('click', () => this.close());
    this.els.btnGrid.addEventListener('click', () => this.toggleGrid());
    this.els.btnTorch.addEventListener('click', () => this.toggleTorch());
    this.els.btnSwitch.addEventListener('click', () => this.switchCamera());
    this.els.btnShutter.addEventListener('click', () => this.capture());
    this.els.modeSingle.addEventListener('click', () => this.setMode('single'));
    this.els.modeBurst.addEventListener('click', () => this.setMode('burst'));
    this.els.burstUndo.addEventListener('click', () => this.undoLastBurstShot());

    this.els.btnNativeMini.addEventListener('click', () => this.openNativeCameraFallback());
    this.els.btnNativeFallback.addEventListener('click', () => this.openNativeCameraFallback());
    this.els.btnGalleryFallback.addEventListener('click', () => {
      this.close();
      this.onOpenGalleryFallback?.();
    });

    this.els.fallbackInput.addEventListener('change', async (e) => {
      const files = Array.from(e.target.files || []);
      e.target.value = '';
      if (files.length === 0) return;
      for (const file of files) {
        await this.onSavePhoto({
          folderId: this.targetFolderId,
          rawFile: file,
          name: generatePhotoName(this.sessionCount + 1),
          note: ''
        });
        this.sessionCount += 1;
      }
      this._updateSessionBadge();
      this.onToast(`已存入「${this.targetFolderName}」`, 'success');
    });

    // Review sheet buttons
    this.els.reviewClose.addEventListener('click', () => this._discardPendingShot(true));
    this.els.reviewRetake.addEventListener('click', () => this._discardPendingShot(true));
    this.els.reviewRotateLeft.addEventListener('click', () => this._rotatePending(-90));
    this.els.reviewRotateRight.addEventListener('click', () => this._rotatePending(90));
    this.els.reviewSave.addEventListener('click', () => this._confirmPendingShot(false));
    this.els.reviewSaveMore.addEventListener('click', () => this._confirmPendingShot(true));
  }

  async open({ folderId = '', folderName = '全部作业' } = {}) {
    this.targetFolderId = folderId || '';
    this.targetFolderName = folderName || '全部作业';
    this.sessionCount = 0;
    this._clearBurstStrip();
    this._updateSessionBadge();

    this.els.targetFolder.textContent = this.targetFolderName;
    this.els.overlay.classList.remove('hidden');
    this.isOpen = true;
    await this._startStream();
  }

  close() {
    this._stopStream();
    this._discardPendingShot(false);
    this._clearBurstStrip();
    this.els.overlay.classList.add('hidden');
    this.isOpen = false;
  }

  isReviewOpen() {
    return !this.els.reviewModal.classList.contains('hidden');
  }

  dismissReview() {
    this._discardPendingShot(true);
  }

  setMode(mode) {
    this.mode = mode;
    this.els.modeSingle.classList.toggle('active', mode === 'single');
    this.els.modeBurst.classList.toggle('active', mode === 'burst');
    this.els.burstStrip.classList.toggle('hidden', mode !== 'burst' || this.burstItems.length === 0);
  }

  toggleGrid() {
    this.gridVisible = !this.gridVisible;
    this.els.grid.classList.toggle('hidden', !this.gridVisible);
    this.els.btnGrid.classList.toggle('active', this.gridVisible);
  }

  async toggleTorch() {
    if (!this.videoTrack) return;
    try {
      const next = !this.torchOn;
      await this.videoTrack.applyConstraints({ advanced: [{ torch: next }] });
      this.torchOn = next;
      this.els.btnTorch.classList.toggle('active', next);
    } catch {
      this.onToast('当前设备不支持闪光灯控制', 'error');
    }
  }

  async switchCamera() {
    this.facingMode = this.facingMode === 'environment' ? 'user' : 'environment';
    await this._startStream();
  }

  _stopStream() {
    if (this.stream) {
      for (const track of this.stream.getTracks()) {
        try { track.stop(); } catch {}
      }
      this.stream = null;
    }
    this.videoTrack = null;
    this.torchOn = false;
    this.els.btnTorch.classList.add('hidden');
    this.els.btnTorch.classList.remove('active');
    this.els.video.srcObject = null;
  }

  async _startStream() {
    this._stopStream();
    this.els.errorBox.classList.add('hidden');

    const granted = await ensureCameraPermission();
    if (!granted) {
      this._showCameraError('未获得相机权限，请在系统设置中允许访问相机，或使用下方方式拍照/导入。');
      return;
    }

    if (!navigator.mediaDevices || typeof navigator.mediaDevices.getUserMedia !== 'function') {
      this._showCameraError('当前浏览器不支持实时取景相机，请点击下方使用系统相机拍照或从相册选择。');
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: {
          facingMode: { ideal: this.facingMode },
          width: { ideal: 1920 },
          height: { ideal: 1080 }
        },
        audio: false
      });

      // If user closed overlay while awaiting permission
      if (!this.isOpen) {
        stream.getTracks().forEach((t) => t.stop());
        return;
      }

      this.stream = stream;
      this.videoTrack = stream.getVideoTracks()[0] || null;
      this.els.video.srcObject = stream;
      await this.els.video.play().catch(() => {});

      // Detect hardware torch capability
      try {
        const caps = this.videoTrack?.getCapabilities?.();
        if (caps && caps.torch) {
          this.els.btnTorch.classList.remove('hidden');
        }
      } catch {}
    } catch (err) {
      const msg = err?.name === 'NotAllowedError'
        ? '相机权限被拒绝，请在权限设置中允许后重试，或直接调用系统相机。'
        : '无法打开实时相机（可能没有可用摄像头或正在被占用），可以使用系统相机或从相册导入。';
      this._showCameraError(msg);
    }
  }

  _showCameraError(message) {
    this.els.errorMsg.textContent = message;
    this.els.errorBox.classList.remove('hidden');
  }

  _triggerFlash() {
    this.els.flash.classList.add('flash');
    setTimeout(() => this.els.flash.classList.remove('flash'), 120);
  }

  async capture() {
    if (this.busy) return;
    if (!this.stream || !this.els.video.videoWidth) {
      this.onToast('实时画面不可用，正在打开系统相机...');
      await this.openNativeCameraFallback();
      return;
    }

    this.busy = true;
    try {
      this._triggerFlash();
      const captured = await captureVideoFrame(this.els.video);

      if (this.mode === 'burst') {
        const name = generatePhotoName(this.sessionCount + 1);
        const saved = await this.onSavePhoto({
          folderId: this.targetFolderId,
          processed: captured,
          name,
          note: ''
        });
        this.sessionCount += 1;
        this._updateSessionBadge();
        this._addBurstThumb(saved.id, captured.thumbBlob);
        this.onToast(`连拍已保存 第 ${this.sessionCount} 张`, 'success');
      } else {
        this._showReviewSheet(captured);
      }
    } catch (err) {
      this.onToast(err?.message || '拍照失败，请重试', 'error');
    } finally {
      this.busy = false;
    }
  }

  _showReviewSheet(captured) {
    this._discardPendingShot(false);
    const url = URL.createObjectURL(captured.blob);
    this.pendingShot = { ...captured, url };
    this.els.reviewImg.src = url;
    this.els.reviewName.value = generatePhotoName(this.sessionCount + 1);
    this.els.reviewNote.value = '';
    this.els.reviewModal.classList.remove('hidden');
  }

  _discardPendingShot(keepCamera) {
    if (this.pendingShot?.url) {
      URL.revokeObjectURL(this.pendingShot.url);
    }
    this.pendingShot = null;
    this.els.reviewModal.classList.add('hidden');
    if (!keepCamera) {
      this.els.reviewImg.removeAttribute('src');
    }
  }

  async _rotatePending(degrees) {
    if (!this.pendingShot || this.busy) return;
    this.busy = true;
    try {
      const rotated = await rotateImageBlob(this.pendingShot.blob, degrees);
      if (this.pendingShot.url) URL.revokeObjectURL(this.pendingShot.url);
      const url = URL.createObjectURL(rotated.blob);
      this.pendingShot = { ...rotated, url };
      this.els.reviewImg.src = url;
    } catch {
      this.onToast('旋转失败', 'error');
    } finally {
      this.busy = false;
    }
  }

  async _confirmPendingShot(keepCamera) {
    if (!this.pendingShot || this.busy) return;
    this.busy = true;
    try {
      const shot = this.pendingShot;
      const name = this.els.reviewName.value.trim() || generatePhotoName(this.sessionCount + 1);
      const note = this.els.reviewNote.value.trim();
      await this.onSavePhoto({
        folderId: this.targetFolderId,
        processed: shot,
        name,
        note
      });
      this.sessionCount += 1;
      this._updateSessionBadge();
      this._discardPendingShot(keepCamera);
      this.onToast(`已存入「${this.targetFolderName}」`, 'success');
      if (!keepCamera) {
        this.close();
      }
    } catch (err) {
      this.onToast(err?.message || '保存失败', 'error');
    } finally {
      this.busy = false;
    }
  }

  _addBurstThumb(photoId, thumbBlob) {
    const url = URL.createObjectURL(thumbBlob);
    this.burstItems.push({ id: photoId, url });
    this._renderBurstStrip();
  }

  _renderBurstStrip() {
    this.els.burstThumbs.innerHTML = '';
    this.burstItems.forEach((item, idx) => {
      const wrap = document.createElement('div');
      wrap.className = 'cam-burst-thumb-item';
      const img = document.createElement('img');
      img.src = item.url;
      img.alt = `连拍 ${idx + 1}`;
      const badge = document.createElement('span');
      badge.className = 'cam-burst-thumb-idx';
      badge.textContent = String(idx + 1);
      wrap.append(img, badge);
      this.els.burstThumbs.appendChild(wrap);
    });
    this.els.burstThumbs.scrollLeft = this.els.burstThumbs.scrollWidth;
    this.els.burstStrip.classList.toggle('hidden', this.burstItems.length === 0);
  }

  _clearBurstStrip() {
    for (const item of this.burstItems) {
      URL.revokeObjectURL(item.url);
    }
    this.burstItems = [];
    this.els.burstThumbs.innerHTML = '';
    this.els.burstStrip.classList.add('hidden');
  }

  async undoLastBurstShot() {
    const last = this.burstItems.pop();
    if (!last) return;
    URL.revokeObjectURL(last.url);
    if (typeof this.onDeletePhoto === 'function') {
      await this.onDeletePhoto(last.id);
    }
    this.sessionCount = Math.max(0, this.sessionCount - 1);
    this._updateSessionBadge();
    this._renderBurstStrip();
    this.onToast('已撤销上一张');
  }

  _updateSessionBadge() {
    if (this.sessionCount > 0) {
      this.els.sessionBadge.textContent = String(this.sessionCount);
      this.els.sessionBadge.classList.remove('hidden');
    } else {
      this.els.sessionBadge.classList.add('hidden');
    }
  }

  async openNativeCameraFallback() {
    try {
      const blob = await captureWithNativeCamera();
      if (blob) {
        const saved = await this.onSavePhoto({
          folderId: this.targetFolderId,
          rawFile: blob,
          name: generatePhotoName(this.sessionCount + 1),
          note: ''
        });
        this.sessionCount += 1;
        this._updateSessionBadge();
        this.onToast(`已存入「${this.targetFolderName}」`, 'success');
        if (this.mode === 'burst' && saved?.thumbBlob) {
          this._addBurstThumb(saved.id, saved.thumbBlob);
        }
        return;
      }
    } catch (err) {
      if (err?.code === 'USER_CANCELLED') return;
    }
    // Web / fallback camera input
    this.els.fallbackInput.click();
  }
}
