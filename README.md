# 作业拍拍（Android 混合 App）

一款专为拍作业和按科目/周次整理设计的安卓 App。无需联网、数据保存在手机本地，支持：

- **无限层级嵌套文件夹**：如 `三年级数学 / 第1周 / 订正`，支持自定义颜色标签、搜索、重命名、跨层级移动（自动防止移入自身子目录）。
- **文件夹内直接拍作业**：内置全屏取景相机（九宫格参考线、前后摄切换、闪光灯开关），支持**单拍确认（旋转/改名/写备注）**与**连拍模式（底部缩略图预览 + 撤销上一张）**，并可一键回退到系统相机。
- **从手机相册批量导入**：把已有作业照片快速归档到当前文件夹。
- **批量导出 ZIP 压缩包**：完整保留嵌套文件夹目录结构（包括空文件夹和中文文件名），可选生成 `备注说明.txt`，导出后可**直接发给微信好友**、**保存到手机下载目录（`Download/作业拍拍/`）**或通过其他应用分享。
- **直接分享到微信好友**：单张或多张作业照片可直接调用微信好友选择器（Android 原生 `FileProvider` + `ClipData` 授权）；当选中超过 **9 张**照片时，会自动提示一键打包为 ZIP 再发送给微信好友。

---

## 1. 立刻在电脑/手机浏览器预览体验

前端采用零依赖纯 ES Module 架构，无需 `npm install` 即可直接运行：

```bash
cd e:\agy\homework-cam-app
node scripts/preview-server.mjs
```

启动后访问终端显示的地址（默认 `http://localhost:4173`）。

> 提示：手机浏览器通过局域网 HTTP 访问时，系统会限制网页调用实时取景相机，但点击「系统相机拍照」或「相册导入」、建文件夹、导出 ZIP 等功能均可完整体验。打包为安卓 APK 后即可使用完整的原生实时相机与微信直连分享功能。

---

## 2. 零本地环境：用 GitHub Actions 自动打包安卓 APK

项目已内置自动化工作流 [.github/workflows/build-android-apk.yml](.github/workflows/build-android-apk.yml)，无需在本地安装 Android Studio 或 JDK：

1. 在 GitHub 上新建一个仓库（Public 或 Private 均可）。
2. 将本目录 `homework-cam-app` 内的全部文件上传 / `git push` 到该仓库的 `main` 分支。
3. 打开仓库顶部的 **Actions** 页面，等待 **Build Android APK** 任务运行完成（约 2–4 分钟）。
4. 点开已完成的任务，在页面底部的 **Artifacts** 中下载 **`作业拍拍-android-debug-apk`**。
5. 解压得到 `作业拍拍-android-debug.apk`，传到安卓手机点击安装即可使用！

你也可以在 Actions 页面手动点击 **Run workflow** 随时重新打包。

---

## 3. 本机打包（如果你以后安装了 Node/npm + JDK 17 + Android Studio）

```bash
npm install
npm test
npm run android:setup
npx cap open android
```

然后用 Android Studio 连接手机直接运行，或执行：

```bash
cd android
./gradlew assembleDebug
```

生成的 APK 位于：`android/app/build/outputs/apk/debug/app-debug.apk`。

---

## 4. 目录结构说明

```text
homework-cam-app/
├── capacitor.config.json          # Capacitor 配置（应用名/包名/https scheme）
├── package.json                   # 脚本与 Capacitor 依赖
├── www/                           # 零依赖前端应用（Web / Android WebView 共用）
│   ├── index.html                 # 主界面与相机/预览/导出/移动弹窗
│   ├── styles/app.css             # 移动端风格样式与安全区适配
│   ├── manifest.json / sw.js      # PWA 配置与离线缓存
│   ├── assets/icon.svg            # 应用图标
│   └── js/
│       ├── app.js                 # 业务编排与事件处理
│       ├── camera.js              # 单拍/连拍相机与回退逻辑
│       ├── db.js                  # IndexedDB 嵌套文件夹与照片存储
│       ├── imageUtils.js          # 压缩/缩略图/旋转/分块 Base64
│       ├── nativeBridge.js        # Android 原生插件与浏览器回退桥接
│       ├── ui.js                  # 列表渲染/弹窗/树选择器/URL 回收
│       └── zip.js                 # 纯 JS UTF-8 ZIP 打包器（STORE + CRC-32）
├── native/android/                # 原生安卓增强插件与资源
│   ├── WeChatSharePlugin.java     # 微信好友直连分享、MediaStore 保存、相机权限
│   ├── file_paths.xml             # FileProvider 共享目录配置
│   └── ic_launcher_foreground.xml # 安卓自适应矢量图标
├── scripts/
│   ├── configure-android.mjs      # 幂等注入原生插件与 Manifest 配置脚本
│   └── preview-server.mjs         # 零依赖本地预览服务器
├── tests/                         # 自动化单元测试
│   ├── zip.test.mjs               # CRC-32 / 中文嵌套目录 ZIP 解压校验
│   └── configure-android.test.mjs # Android 配置脚本幂等性校验
└── .github/workflows/
    └── build-android-apk.yml      # GitHub Actions 云端自动打包 APK
```
