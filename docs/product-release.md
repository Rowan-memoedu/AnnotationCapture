# 多平台发布

每个产品版本对应一个 AnnotationCapture 源提交。Windows 和 Mac 读取同一份桌面源码，网站读取同一次构建导出的独立白板。产品版本与各组件的实际版本分别保存在[公开清单](https://raw.githubusercontent.com/Rowan-memoedu/AnnotationCapture/release-channel/current.json)。维护者可在 `release-channel` 分支的 Git 历史中查到每次切换。

### 网站与扩展的同版检查

1. 在同一提交构建扩展和白板。检查 `boardCommands`、`resultEditor` 与结果卡的分栏和全界面行为。识别、预览填入、网站判题分别验证。宿主差异限于真实能力，如可写答题框、计算许可、网页截图授权及原站判题。 两个主按钮默认框选，区域及全屏各有 CAS 和小数二级菜单。两端均需验证相同原稿和偏好的识别请求一致，提交才填入并回读，原站判题次数保持为零。
2. 运行 `node scripts/build-whiteboard-runtime.cjs --check-site <已发布静态目录>`。不一致时，先从已推送的扩展候选提交重新打包网站，完成网站的浏览器验收及 Pages 发布。两仓分别保留来源提交和测试证据。
3. 在扩展候选提交上重新核对已发布文件，确认一致后合并。产品工作流的 editor 作业从 Pages 主分支只读获取两个文件，逐字节核对运行库与字号适配后的样式，再用独立浏览器验证真实扩展。任一失败都阻止晋升。站点无关的提交无需重新发布网站。

## 合并后发生什么

- 产品发布工作流比较上一次晋升的提交与当前 `main`。桌面、白板或扩展改动会构建 Windows x64、Mac arm64 和网站的沙箱白板。当前 Mac 通道做本机验收，公开构建任务只交付 Mac 验证回执。共享白板的脚本、样式和许可来自同一提交。
- 只改识别网关时，维护机同步主分支，使用已有私有 SSH 配置部署一次。公开工作流验证运行中网关报告的代码摘要，再推进产品版本。桌面安装包和独立白板继续沿用清单中的已验证版本。网站整题识别由 GraspMemoEdu 发布。
- 产品版本优先采用源码中的新版本号；版本号已使用时，在上次公开产品版本上增加一个补丁号。构建通过 `ANNOTATION_PRODUCT_VERSION` 将它写入安装包。工作流串行晋升，重试时核对原提交；已晋升的同一提交直接复用。
- Windows 安装包、对应源码、验收信息与校验文件先进入与源提交绑定的草稿。相关构建及网关验收通过后公开。发布程序以匿名请求重新下载每一个文件，比较完整字节数、GitHub 摘要与 SHA256SUMS，再将新清单和同版网页白板一次推入发布分支。推送冲突或验证失败时，下载页与新版更新器继续读取之前的有效记录。原有 Windows 客户端直接查询公开 Release，因此发布程序也在公开草稿前核验候选附件。
- Chrome 和 Edge 使用同一份 Manifest V3 扩展。运行 `pnpm run build:browser` 将受版本控制的 `browser/`、共享编辑器、计算引擎和 `src/browser/` 打包到 `ANNOTATION_ARTIFACTS/browser`。加载该构建目录。桌面包和独立 ZIP 共用这份构建，发布时逐项核验源码、内置文件和版本。ZIP 校验值纳入 SHA256SUMS，扩展版本记入 `build-info.json`。
- GraspMemoEdu 在创建新画布时读取清单，再核对编辑器来源、协议、大小和 SHA-256。已打开的画布持续使用原编辑器。离线或加载失败时，网站保留已经加载的版本，初次离线打开使用随 PWA 缓存的编辑器。

合并前可通过 `gh workflow run product-release.yml --ref <分支> -f source=<该分支完整提交哈希>` 验证指定候选提交。候选分支会运行受影响的构建，发布步骤由 `main` 执行。

## 白板实测

构建扩展后用 `node scripts/whiteboard-live-latency.cjs --personal <samples.json>` 或 `--managed` 自愿运行付费识别。个人模式读取 `DEEPSEEK_API_KEY`，统一模式读取 `ANNOTATION_INVITE_FILE` 指向的私有邀请码文件。只使用合成笔迹和隔离账号，样本、凭据及日志保存在仓库外。测试在独立浏览器中加载打包扩展，拦截课程页面并确认未触发判题。统一模式按服务限额在试次之间留出间隔。

统一模式可设置 `ANNOTATION_TEST_GATEWAY=http://127.0.0.1:<候选端口>/`，仅在隔离浏览器的临时扩展副本中使用本机候选网关。真实上游识别、网关、扩展和公式呈现仍按正常流程运行，避免提前部署候选。正式发布后另行复验实际网关。

输入为 JSON 数组，每项包含 `ink`（每笔由一串 `[x,y]` 坐标构成）、`expected`（期望公式，多条以换行分隔；确有无法辨认的笔迹时使用 `null`）、`mode`（page 或 paper）、`scope`（region 或 full）、`intent`（Recognize 或 Submit）。可设置 `format`（默认 latex）及 `performanceGroup`（默认 ordinary；含至少两个平面整数分式的高风险单个数值算式使用 `highRiskFraction`，并选择计算器格式）。两条服务路径按组分别统计。从框选松手或全屏确认，到公式排版或明确拒识后下一帧，提交还须通过控件回读。每组要求准确率及安全拒识全部符合预期，普通算式端到端 P95 小于 1000 毫秒，高风险多分式端到端 P95 小于 3000 毫秒。保留首轮、慢请求及超时；上游 API 响应时间不能代替端到端验收。另查网关测试中的条件、多空顺序、拒识和旧协议兼容。

选择题视觉回归可使用合成笔迹 PNG 及其独立选项清单。运行 `node scripts/academy-choice-prepare-corpus.cjs <cases.json> <独立输出目录>` 按扩展实际逻辑生成适用的小笔画复核图；`cases.json` 每项指定 `file`、`options`、`labels` 与 `expected`，歧义项的 `expected` 为 `null`。在已配置授权视觉 API 的隔离环境中运行 `python scripts/academy-choice-live.py <独立输出目录>/cases.json`。此入口使用候选网关代码，对实际图像转写及本地内容等价匹配分别回读。预期值只用于结果检查，原始图像和清单均无需提交到 Git。

## 构建输入

桌面打包从 `scripts/build-inputs/calculator/` 读取计算器资源，逐文件核对 `scripts/calculator-source.json` 的 SHA-256。更新计算器时，从指定的 GraspMemoEdu 提交同步清单内的资源和许可证，再一起更新提交号及哈希。Windows 和 macOS 包均使用该提交的资源。独立白板沿用 GraspMemoEdu 提交 `40d7ee0d692e1f0355e308c74a6d83e02bc875c2` 中的打包脚本，副本在 `scripts/build-inputs/bundle_whiteboard.py`。修改白板打包规则并影响交付字节时，同步更新 `package.json` 的产品版本并执行白板构建验收。

## Mac 本机验收

在配好 Node 24 与项目指定 pnpm 的 Mac 上运行以下命令。安装包生成在 `ANNOTATION_ARTIFACTS/release`；默认构建目录在用户的 `Library/Caches/AnnotationCapture/build`。

```sh
npm exec --yes --package=pnpm@10.17.0 -- pnpm install --frozen-lockfile
npm run release:mac
```

`scripts/sync-mac-candidate.sh <源提交> <产品版本>` 用于已检出该提交的 Mac mini。它验证测试、ZIP 中的标识、架构、版本和代码签名，再安装到 `~/Applications/AnnotationCapture.app`。重复执行时复用同提交的候选包。安装器通过 macOS 请求当前实例正常退出，打开的批注走现有归档流程。进程退出后自动安装并重新启动，保留上一个程序包以及用户数据。启动健康回执最多等待三分钟，以便完成 macOS 系统钥匙串访问认证。新程序返回当前版本与运行进程的健康回执后，安装器登记成功；超时仍走原有回退流程。

在 Mac 桌面解锁时，从当前安装的 AnnotationCapture 发起截屏。苹果屏幕共享可以用来远程操作系统设置，批注工具有独立的录屏权限。更换临时签名的本机验收包后，即使旧开关仍显示开启，新安装包也可能提示需要授权。在「系统设置 → 隐私与安全性 → 录屏与系统录音」中移除旧条目，点「＋」，从用户的「应用程序」目录选中当前的 `~/Applications/AnnotationCapture.app`。如安装器已将旧包移入隔离目录，文件选择器的最近使用记录可能仍指向旧包。重新打开应用后，确认批注画布能显示当前桌面。

保持 Mac 桌面解锁，把 `ANNOTATION_EXE` 指向已安装的 `AnnotationCapture.app/Contents/MacOS/AnnotationCapture`。在本机或 SSH 中执行 `node tests/annotation/mac-installed-screen.cjs`，macOS 会按 Finder 的方式打开应用。验收检查每个显示器都有截图，且至少一幅包含不同明暗的像素。输出只包含版本、显示器数量、截图尺寸和检查结果。`scripts/mac-academy-acceptance.cjs` 通过 `ANNOTATION_RESOURCES` 读取安装包内的扩展和原生连接程序，在隔离的 Chromium 和合成题面上验证多空读写。两项验收都可通过 `PLAYWRIGHT_MODULE` 指定已有的 Playwright 模块。

Mac 正式分发启用时，在 Mac mini 配好 Developer ID 和公证凭据，将 `package.json` 中的 `macDistribution` 从 `local` 改为 `public`。此后维护机同步 `main` 会自动触发 Mac mini 签名和公证，将已验证的 ZIP 放进同版草稿。GitHub 的独立 Mac 运行器复核包内源提交、版本、架构、Developer ID、Gatekeeper 和公证票据。Windows、网页和 Mac 随后一起晋升，下载页显示 Mac 按钮，正式版更新器读取对应版本的 Squirrel.Mac 记录。证书和公证凭据始终留在 Mac mini。

## 维护机与恢复

Windows 手动更新前，用候选源提交的 `src/main/update-worker.ps1 -Mode ResolveProfile -ApplicationRoot <程序目录>` 确认原数据目录。首次升级遇到开机任务与桌面快捷方式不一致时，先用上一次成功安装回执核对并恢复两个启动入口。把确认的目录和其中设置的归档目录传给更新器。更新器会在准备和安装前校验这两个目录。新版会记住这台安装的用户数据目录，直接打开程序也会继续使用原配置。

Windows 更新器和 Mac 本机安装器会对比升级前已有设置文件和归档目录清单。若原配置保存了登录会话，新版须能解密并读回该会话。只有路径、设置和归档均核对通过，更新器才登记安装成功。新版启动后再执行日常归档保留和联网登录检查。维护机验收仍须在应用界面确认登录与识别服务的实际状态。

桌面程序支持 `--check-updates`，可后台启动并检查，也可将检查请求交给正在运行的实例。检查走原有发布渠道和下载校验，自动安装继续遵守用户设置和应用空闲状态。用 `node scripts/check-updates-cli-acceptance.cjs` 在隔离目录和回环发布源验证首次启动及已有实例的调用。

Windows 和 macOS 支持 `--quit-for-update`。命令把退出请求交给正在运行的程序。空闲时正常退出，有未完成的批注、识别、白板或更新时保留运行。程序已经关闭时，命令直接结束。Windows 可用 `AnnotationCapture.exe --quit-for-update` 发起请求，调用方应核对该安装目录的进程已退出。上述 CLI 验收同时覆盖空闲退出和没有运行实例两种情况。

### Windows 受限网络与旧版接续

Windows 更新器从 `release-channel/current.json` 选定已晋升的桌面包。Raw 主机不可用时，从 GitHub Contents API 读取同一分支的同一份清单。Release ZIP 下载失败时，改用识别网关 HTTPS 下的 `/annotationcapture/api/updates/windows/<ZIP 的 SHA-256>.zip`。网关优先通过 GitHub Contents API 读取已晋升清单，Raw 主机作为备用入口。下载时，网关用 Releases API 匹配已晋升的资产，保留 Release 直链作为备用入口。Windows 资产通过大小和 SHA-256 校验后才缓存并发送，客户端再次独立核验文件。临时失败后，有自动更新权限的客户端会在 30 分钟后重查。

部署按既有网关发布流程同步。网关从 GitHub 取包时可续传中断的响应，缓存前仍核验整包。用匿名 GET 流式读取备用端点，确认响应直接提供 ZIP，实际大小及 SHA-256 与公开清单一致。若网关取包持续超时，用维护机下载同一个正式资产，按公开清单双重核验后通过现有 SSH 部署入口预热网关缓存，再复验匿名 GET。客户端在收到 ZIP 响应后检测连续 45 秒无数据的连接，仍有数据流入时允许备用源在 45 分钟内完成。学生网络的验收只需访问 GitHub 的 Raw 或 Contents API，以及备用 HTTPS 端点。正常更新继续遵从现有空闲条件。安装器复核待安装和当前版本的文件后才通知应用退出，应用最多等候五分钟。落盘后核对 `Updates` 事务中的 `receipt.json` 和 `healthy.json`。

0.8.17 等旧版写死了 GitHub Release 下载地址。旧版所在网络连不上资产 CDN 时，从可达网络下载已验收的新 Windows ZIP，再复制到旧电脑。独立获取对应已公开清单的版本、文件大小和 SHA-256，校验所复制的包。确认运行程序和数据目录、设置内的归档目录及当前自动更新设置。退出旧程序时用托盘的「退出」，等当前批注完成归档，随后以原 Windows 用户在原安装目录上运行接续脚本。

```powershell
pwsh -NoProfile -File scripts/continue-windows-update.ps1 `
  -ApplicationRoot '<原程序目录>' -DataRoot '<原数据目录>' `
  -PackagePath '<已验证的 Windows ZIP 路径>' -Version '<已公开桌面版本>' `
  -Sha256 '<公开清单中的 64 位十六进制摘要>' -Size <公开清单中的字节数>
```

接续脚本从已验证的 ZIP 提取本版更新工作程序。旧数据目录须与启动项绑定一致，或是已确认使用的旧版 `AnnotationCapture-data` 便携目录。安装复用包内文件校验、健康回执和自动回滚。回执应显示 `installed` 和 `profileVerified: true`，原先有登录时还应显示 `loginPreserved: true`。接续后再用独立的更高版本检查备用端到端下载和正常自动安装。

已安装的 Windows 版本支持 CLI 退出时，给接续命令加上 `-QuitRunningApplication` 即可在校验候选包后请求退出。脚本等待该安装目录的进程结束，再安装并返回健康回执。忙碌或未退出时停止安装。较早版本仍可从 `--check-updates` 走原有空闲更新流程。

Windows 浏览器扩展的原生宿主可能短暂占用程序文件。更新器会等待文件解除占用并重试。占用持续时，更新器回滚已经写入的文件，并核验旧版文件完整性。

桌面程序支持 `--ocr`，打开现有的区域 OCR 画布。附带 `--input <PNG 绝对路径>` 时改为在该图上框选。首次启动和已有实例走同一识别入口。调用方须保留图片文件直到画布加载完成。框选确认后沿用现有识别服务及剪贴板交付。构建后可用 `scripts/ocr-cli-acceptance.cjs` 在隔离桌面验证，需指定 `ANNOTATION_EVIDENCE` 和已有 Playwright 模块。

GitHub 构建使用仓库自带的工作流，只读取公开输入。生产网关的部署凭据继续留在已授权的 Windows 维护机。该机可将 `scripts/maintenance-post-merge` 安装为本仓库的 Git `post-merge` 钩子；已有钩子时保留原行为并衔接。用 `git config --local annotationcapture.macHost <已有的SSH别名>` 接入 Mac mini。日常合并并快进同步本机 `main` 时，钩子调用 `scripts/after-main-sync.ps1` 对齐私有部署。复用较早源提交构建的安装包时，Mac 安装沿用 `main` 的安装器。维护机离线时可在连接恢复后再运行该入口。站点源码和公开下载页无需逐版本修改链接。

可用 `python scripts/product_release.py plan` 查看本次发布的产品版本和受影响目标。公开工作流受运行器、网络或仓库权限阻塞时，在同一提交上执行工作流中的构建、打包、匿名验证和晋升命令。首次启用渠道时，从已有的公开 Release 初始化，需通过与后续版本相同的匿名文件验证。
