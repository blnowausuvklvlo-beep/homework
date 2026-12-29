/**
 * Idempotently configures a Capacitor-generated Android project with:
 * - WeChatSharePlugin.java (direct WeChat share + MediaStore Downloads + CAMERA permission)
 * - MainActivity.java plugin registration
 * - AndroidManifest.xml CAMERA permission, optional camera feature, <queries> for com.tencent.mm, FileProvider
 * - res/xml/file_paths.xml (with share_staging cache path)
 * - res/values/strings.xml (app_name = 作业拍拍)
 * - res/drawable/ic_launcher_foreground.xml
 *
 * Usage:
 *   node scripts/configure-android.mjs [--android-dir <path>]
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PROJECT_ROOT = path.resolve(__dirname, '..');
const NATIVE_ASSETS_DIR = path.join(PROJECT_ROOT, 'native', 'android');

const PACKAGE_PATH = path.join('com', 'homeworkcam', 'app');
const APP_NAME = '作业拍拍';

function parseAndroidDirArg(argv) {
  const idx = argv.indexOf('--android-dir');
  if (idx >= 0 && argv[idx + 1]) {
    return path.resolve(argv[idx + 1]);
  }
  return path.join(PROJECT_ROOT, 'android');
}

function ensureDir(dirPath) {
  fs.mkdirSync(dirPath, { recursive: true });
}

function patchMainActivity(mainActivityPath) {
  if (!fs.existsSync(mainActivityPath)) {
    throw new Error(`MainActivity.java not found at ${mainActivityPath}`);
  }
  let content = fs.readFileSync(mainActivityPath, 'utf8');

  if (!content.includes('import android.os.Bundle;')) {
    content = content.replace(
      /(package\s+[\w.]+;\s*\r?\n)/,
      '$1\nimport android.os.Bundle;\n'
    );
  }

  if (!content.includes('registerPlugin(WeChatSharePlugin.class)')) {
    const onCreatePattern = /public\s+void\s+onCreate\s*\(\s*Bundle\s+(\w+)\s*\)\s*\{/;
    if (onCreatePattern.test(content)) {
      content = content.replace(
        onCreatePattern,
        (match) => `${match}\n        registerPlugin(WeChatSharePlugin.class);`
      );
    } else {
      const classBodyPattern = /(public\s+class\s+MainActivity\s+extends\s+BridgeActivity\s*\{)/;
      if (!classBodyPattern.test(content)) {
        throw new Error('Could not locate MainActivity class declaration');
      }
      content = content.replace(
        classBodyPattern,
        `$1\n    @Override\n    public void onCreate(Bundle savedInstanceState) {\n        registerPlugin(WeChatSharePlugin.class);\n        super.onCreate(savedInstanceState);\n    }\n`
      );
    }
  }

  fs.writeFileSync(mainActivityPath, content, 'utf8');
}

function patchManifest(manifestPath) {
  if (!fs.existsSync(manifestPath)) {
    throw new Error(`AndroidManifest.xml not found at ${manifestPath}`);
  }
  let xml = fs.readFileSync(manifestPath, 'utf8');

  const additions = [];
  if (!xml.includes('android.permission.CAMERA')) {
    additions.push('    <uses-permission android:name="android.permission.CAMERA" />');
  }
  if (!xml.includes('android.hardware.camera')) {
    additions.push('    <uses-feature android:name="android.hardware.camera" android:required="false" />');
  }

  if (additions.length > 0) {
    xml = xml.replace('</manifest>', `${additions.join('\n')}\n</manifest>`);
  }

  // Ensure <queries> contains WeChat package (required on Android 11+ / API 30+)
  if (!xml.includes('com.tencent.mm')) {
    if (/<queries>[\s\S]*?<\/queries>/.test(xml)) {
      xml = xml.replace(
        '</queries>',
        '        <package android:name="com.tencent.mm" />\n    </queries>'
      );
    } else {
      xml = xml.replace(
        '</manifest>',
        '    <queries>\n        <package android:name="com.tencent.mm" />\n    </queries>\n</manifest>'
      );
    }
  }

  // Ensure FileProvider is declared with @xml/file_paths
  if (!xml.includes('androidx.core.content.FileProvider')) {
    const providerXml = `        <provider
            android:name="androidx.core.content.FileProvider"
            android:authorities="\${applicationId}.fileprovider"
            android:exported="false"
            android:grantUriPermissions="true">
            <meta-data
                android:name="android.support.FILE_PROVIDER_PATHS"
                android:resource="@xml/file_paths" />
        </provider>`;
    xml = xml.replace('</application>', `${providerXml}\n    </application>`);
  }

  fs.writeFileSync(manifestPath, xml, 'utf8');
}

function patchStringsXml(stringsPath) {
  if (!fs.existsSync(stringsPath)) return;
  let xml = fs.readFileSync(stringsPath, 'utf8');
  for (const key of ['app_name', 'title_activity_main']) {
    const pattern = new RegExp(`<string name="${key}">[\\s\\S]*?<\\/string>`);
    if (pattern.test(xml)) {
      xml = xml.replace(pattern, `<string name="${key}">${APP_NAME}</string>`);
    }
  }
  fs.writeFileSync(stringsPath, xml, 'utf8');
}

export function configureAndroidProject(androidDir) {
  const appMainDir = path.join(androidDir, 'app', 'src', 'main');
  if (!fs.existsSync(appMainDir)) {
    throw new Error(`Android project not found at ${appMainDir}. Run "npx cap add android" first.`);
  }

  // 1. Copy WeChatSharePlugin.java
  const javaPkgDir = path.join(appMainDir, 'java', PACKAGE_PATH);
  ensureDir(javaPkgDir);
  fs.copyFileSync(
    path.join(NATIVE_ASSETS_DIR, 'WeChatSharePlugin.java'),
    path.join(javaPkgDir, 'WeChatSharePlugin.java')
  );

  // 2. Patch MainActivity.java
  patchMainActivity(path.join(javaPkgDir, 'MainActivity.java'));

  // 3. Patch AndroidManifest.xml
  patchManifest(path.join(appMainDir, 'AndroidManifest.xml'));

  // 4. Write file_paths.xml
  const xmlResDir = path.join(appMainDir, 'res', 'xml');
  ensureDir(xmlResDir);
  fs.copyFileSync(
    path.join(NATIVE_ASSETS_DIR, 'file_paths.xml'),
    path.join(xmlResDir, 'file_paths.xml')
  );

  // 5. Update strings.xml
  patchStringsXml(path.join(appMainDir, 'res', 'values', 'strings.xml'));

  // 6. Copy launcher vector icon foreground
  const drawableDir = path.join(appMainDir, 'res', 'drawable');
  ensureDir(drawableDir);
  fs.copyFileSync(
    path.join(NATIVE_ASSETS_DIR, 'ic_launcher_foreground.xml'),
    path.join(drawableDir, 'ic_launcher_foreground.xml')
  );
}

// Run directly when executed from CLI
const isMain = process.argv[1] && path.resolve(process.argv[1]) === __filename;
if (isMain) {
  const androidDir = parseAndroidDirArg(process.argv.slice(2));
  configureAndroidProject(androidDir);
  console.log(`✓ Android project configured successfully at: ${androidDir}`);
}
