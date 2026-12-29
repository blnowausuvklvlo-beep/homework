import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { buildZip, crc32, sanitizePathSegment } from '../www/js/zip.js';

const encoder = new TextEncoder();
const decoder = new TextDecoder();

test('crc32 matches standard IEEE 802.3 vector', () => {
  const bytes = encoder.encode('123456789');
  assert.equal(crc32(bytes), 0xCBF43926);
  assert.equal(crc32(new Uint8Array(0)), 0x00000000);
});

test('sanitizePathSegment removes illegal filesystem characters', () => {
  assert.equal(sanitizePathSegment('三年级:数学/第1周*?.'), '三年级_数学_第1周__');
  assert.equal(sanitizePathSegment('   '), '未命名');
});

test('buildZip preserves nested Chinese folders, deduplicates names, and extracts cleanly', async () => {
  const payloadA = new Uint8Array([0xFF, 0xD8, 0xFF, 0xE0, 1, 2, 3, 4, 5, 0xFF, 0xD9]);
  const payloadB = new Uint8Array([10, 20, 30, 40, 50, 60, 70, 80]);
  const noteText = '作业拍拍\r\n• 数学/第1页：第3题已订正';

  const zipBlob = await buildZip([
    { path: '三年级数学/空文件夹', isDir: true },
    { path: '三年级数学/第1周/作业_01.jpg', data: payloadA, mtime: new Date(2026, 11, 26, 13, 0, 0) },
    { path: '三年级数学/第1周/作业_01.jpg', data: payloadB, mtime: new Date(2026, 11, 26, 13, 1, 0) },
    { path: '备注说明.txt', data: noteText }
  ]);

  assert.equal(zipBlob.type, 'application/zip');
  const buf = new Uint8Array(await zipBlob.arrayBuffer());
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);

  // Verify Local File Header signature and UTF-8 flag (0x0800)
  assert.equal(view.getUint32(0, true), 0x04034b50);
  assert.equal(view.getUint16(6, true), 0x0800);

  // Verify End of Central Directory record at end
  const eocdOffset = buf.length - 22;
  assert.equal(view.getUint32(eocdOffset, true), 0x06054b50);
  assert.equal(view.getUint16(eocdOffset + 10, true), 4);

  // Verify real extraction with Windows .NET ZipFile (handles UTF-8 Chinese paths)
  if (process.platform === 'win32') {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hwcam-zip-'));
    const zipPath = path.join(tmpDir, 'test.zip');
    const outDir = path.join(tmpDir, 'out');
    fs.writeFileSync(zipPath, buf);
    try {
      const psScript = `
        Add-Type -AssemblyName System.IO.Compression.FileSystem
        [System.IO.Compression.ZipFile]::ExtractToDirectory('${zipPath.replace(/'/g, "''")}', '${outDir.replace(/'/g, "''")}', [System.Text.Encoding]::UTF8)
      `;
      execFileSync('powershell.exe', ['-NoProfile', '-Command', psScript], { stdio: 'pipe' });

      const f1 = path.join(outDir, '三年级数学', '第1周', '作业_01.jpg');
      const f2 = path.join(outDir, '三年级数学', '第1周', '作业_01 (2).jpg');
      const emptyDir = path.join(outDir, '三年级数学', '空文件夹');
      const noteFile = path.join(outDir, '备注说明.txt');

      assert.equal(fs.existsSync(emptyDir) && fs.statSync(emptyDir).isDirectory(), true);
      assert.deepEqual(new Uint8Array(fs.readFileSync(f1)), payloadA);
      assert.deepEqual(new Uint8Array(fs.readFileSync(f2)), payloadB);
      assert.equal(decoder.decode(fs.readFileSync(noteFile)), noteText);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  }
});
