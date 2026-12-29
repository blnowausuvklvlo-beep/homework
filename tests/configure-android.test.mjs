import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const CONFIGURE_SCRIPT = path.resolve(__dirname, '..', 'scripts', 'configure-android.mjs');

function createMockAndroidProject(rootDir) {
  const mainDir = path.join(rootDir, 'app', 'src', 'main');
  const javaDir = path.join(mainDir, 'java', 'com', 'homeworkcam', 'app');
  const valuesDir = path.join(mainDir, 'res', 'values');
  const xmlDir = path.join(mainDir, 'res', 'xml');

  fs.mkdirSync(javaDir, { recursive: true });
  fs.mkdirSync(valuesDir, { recursive: true });
  fs.mkdirSync(xmlDir, { recursive: true });

  fs.writeFileSync(
    path.join(javaDir, 'MainActivity.java'),
    `package com.homeworkcam.app;\n\nimport com.getcapacitor.BridgeActivity;\n\npublic class MainActivity extends BridgeActivity {}\n`,
    'utf8'
  );

  fs.writeFileSync(
    path.join(mainDir, 'AndroidManifest.xml'),
    `<?xml version="1.0" encoding="utf-8"?>
<manifest xmlns:android="http://schemas.android.com/apk/res/android">
    <application android:label="@string/app_name">
        <activity android:name=".MainActivity" android:exported="true" />
    </application>
    <uses-permission android:name="android.permission.INTERNET" />
</manifest>
`,
    'utf8'
  );

  fs.writeFileSync(
    path.join(valuesDir, 'strings.xml'),
    `<?xml version='1.0' encoding='utf-8'?>
<resources>
    <string name="app_name">OldName</string>
    <string name="title_activity_main">OldTitle</string>
</resources>
`,
    'utf8'
  );

  fs.writeFileSync(
    path.join(xmlDir, 'file_paths.xml'),
    `<?xml version="1.0" encoding="utf-8"?>\n<paths></paths>\n`,
    'utf8'
  );
}

test('configure-android.mjs patches mock Android project idempotently', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hwcam-android-'));
  try {
    createMockAndroidProject(tmpDir);

    // Run TWICE to guarantee idempotency
    execFileSync(process.execPath, [CONFIGURE_SCRIPT, '--android-dir', tmpDir], { stdio: 'pipe' });
    execFileSync(process.execPath, [CONFIGURE_SCRIPT, '--android-dir', tmpDir], { stdio: 'pipe' });

    const mainDir = path.join(tmpDir, 'app', 'src', 'main');
    const pluginPath = path.join(mainDir, 'java', 'com', 'homeworkcam', 'app', 'WeChatSharePlugin.java');
    const mainActivity = fs.readFileSync(
      path.join(mainDir, 'java', 'com', 'homeworkcam', 'app', 'MainActivity.java'),
      'utf8'
    );
    const manifest = fs.readFileSync(path.join(mainDir, 'AndroidManifest.xml'), 'utf8');
    const filePaths = fs.readFileSync(path.join(mainDir, 'res', 'xml', 'file_paths.xml'), 'utf8');
    const strings = fs.readFileSync(path.join(mainDir, 'res', 'values', 'strings.xml'), 'utf8');
    const iconFg = path.join(mainDir, 'res', 'drawable', 'ic_launcher_foreground.xml');

    assert.equal(fs.existsSync(pluginPath), true);
    assert.equal(fs.existsSync(iconFg), true);

    assert.equal((mainActivity.match(/registerPlugin\(WeChatSharePlugin\.class\);/g) || []).length, 1);
    assert.equal(mainActivity.includes('import android.os.Bundle;'), true);

    assert.equal((manifest.match(/android\.permission\.CAMERA/g) || []).length, 1);
    assert.equal((manifest.match(/android\.hardware\.camera/g) || []).length, 1);
    assert.equal((manifest.match(/com\.tencent\.mm/g) || []).length, 1);
    assert.equal((manifest.match(/androidx\.core\.content\.FileProvider/g) || []).length, 1);

    assert.equal(filePaths.includes('share_staging'), true);
    assert.equal(strings.includes('<string name="app_name">作业拍拍</string>'), true);
    assert.equal(strings.includes('<string name="title_activity_main">作业拍拍</string>'), true);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
