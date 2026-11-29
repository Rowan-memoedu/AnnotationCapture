# Android 测试版

Android 11 及以上可安装调试 APK。应用使用产品版本号，调试包的包名为 `edu.memo.annotationcapture.debug`。全屏和区域批注都加载桌面使用的 `src/renderer/capture.html`。快速白板、笔迹、套索、撤销和归档来自同一套编辑器。统一识别客户端处理邀请码登录、公式、空白检测和 Math Academy 的逐框识别。会话通过系统 Android Keystore 加密。

## 在手机上使用

1. 打开「批注工具」，点「添加全屏批注」和「添加区域批注」。Android 11、12 可在快捷设置的编辑界面添加图块。
2. 切回目标应用，从快捷设置选择批注图块，按系统提示允许本次截图。全屏模式直接书写，区域模式先拖选截图范围。无需截图时可从首页打开空白画布或选定一张图片。
3. 使用原工具栏切换画笔及快速白板。触屏可长按工具打开子菜单。「归档并退出」将图片、笔迹和范围一起保存在应用专属目录。首页「查看归档」可打开图片。测试版的专属归档手动保留，卸载会移除本应用的数据。
4. 需要识别时在首页用自己的邀请码登录。公式只在主动识别时提交，智能白板会发送页面预览；中央白板和普通归档可离线使用。

## Math Academy

构建生成 Chromium 和 Firefox 两套扩展。支持本地安装的 Android Edge 测试通道使用 CRX3 包；Chromium ZIP 用于开发或上传商店。准备设备时先核对当前浏览器通道是否有「Extension install by crx」入口。Firefox 开发包可通过 Mozilla 的 `web-ext run -t firefox-android` 临时加载。详见[微软项目的 Android 测试说明](https://github.com/microsoft/amplifier-browser-bridge/blob/main/docs/ANDROID.md)和[Mozilla 的移动扩展开发说明](https://extensionworkshop.com/documentation/develop/developing-extensions-for-firefox-for-android/)。

1. 在首页使用「配对浏览器」复制本机配对码，在浏览器扩展中粘贴并保存。添加「原题批注」图块。
2. 在 Math Academy 的 Lesson 或 Review 原题上打开扩展并点「选择此题」。两分钟内从快捷设置打开「原题批注」。编辑器显示扩展选定的题面截图。
3. 写下答案，在原工具栏点「提交」并圈选答案。扩展使用桌面的 `browser/math-academy/question.mjs` 校验题目、步骤和原有答案，填写空位并回读。原网页的判题仍由使用者触发。普通截图缺少题目绑定时提示重新从原题开始。
4. 切换标签、替换文档、改题、手工填过空位或网页无法回读时，在原网页核对后重新开始。扩展与当前编辑器在本机回环地址上相互验证配对证明。关闭本次编辑器即关闭连接。

## 构建与验证

依赖使用项目锁定的 pnpm 版本、Node 24、JDK 21、Gradle 9.3.1 和 Android SDK 36。首次按仓库 README 安装 Node 依赖。以下从仓库根目录执行，输出目录可用 `ANNOTATION_ANDROID_OUTPUT` 指到本机的构建产物区。

```sh
gradle -p android :app:assembleDebug :app:lintDebug
node android/extension/build.mjs /absolute/path/to/extensions
node android/tests/extension.cjs /absolute/path/to/extensions
node android/extension/pack-edge.mjs /absolute/path/to/extensions/chromium /path/to/edge /private/path/to/dev-key.pem /absolute/path/to/mobile.crx
```

本地默认 APK 在 `android/app/build/outputs/apk/debug/app-debug.apk`。指定输出根后位于其 `gradle/outputs/apk/debug/` 下。产品工作流将同一 `ANNOTATION_PRODUCT_VERSION` 传入 APK 和扩展，APK 的 `versionCode` 由主、次、补丁号计算。`ANNOTATION_SOURCE_SHA` 或 Actions 的 `GITHUB_SHA` 记录来源提交。调试签名属于本机，更新已装的测试包须使用同一签名。

`android/tests/capture.cjs <生成的 captureAssets 路径>` 用独立 Chromium 验证触屏笔迹和区域裁图。`android/tests/device.mjs <设备序列号>` 在**已安装**的测试版中创建一条合成批注，校验原生归档、笔迹和 PNG 摘要。先在设备上同意 USB 安装；测试脚本仅读取本次新增的记录。真实截图授权、浏览器扩展安装、Lesson / Review 回填与手工判题须在对应手机和浏览器验收。

产品工作流将 APK 签名、版本及安卓构建作为共享变更的发布前检查。本地调试包没有公开下载入口。正式 APK 需要发行签名和设备验收后才可进入产品公开清单。
