# 诊断上传

在批注工具的设置中选中要上传的类别，再点「保存上传设置」。每个类别默认关闭。软件从保存设置后开始记录所选类别，不扫描已有归档。取消对应选项后停止发送该类数据，本机待传记录会清理，已经上传的附件按保留期限清理。退出邀请码登录会暂停上传。

| 选项 | 记录内容 |
| --- | --- |
| 批注笔迹 | 存档编号、截图时间、选区坐标、笔迹及图形的源数据。 |
| 带批注的归档截图 | 存档编号、截图时间、选区坐标、呈现批注后的原始 PNG。图像可能包含当时选区内的其他可见内容。 |
| 识别原图、输入和结果 | 客户端发给识别服务的原始 PNG 和参数、题目与填空上下文（网页填答时）、响应原文、HTTP 状态、耗时及失败状态。区域 OCR 和空白检测可能使用题面或桌面选区。 |
| 应用日志 | 批注窗口故障及恢复、公式任务状态、网页填答阶段及耗时、软件更新阶段。含关联编号和排查原因。 |

每条记录还包含记录编号、时间、类别、事件和客户端版本。邀请码、登录令牌和请求鉴权头不进入记录。上传队列和 GitHub 附件使用 JWE 加密。公开仓库可以看到随机编号、大小和附件日期。读取内容必须持有维护私钥。附件以 `diagnostics-` 开头的预发布附件保存，超过 30 天由服务检查并移除。别人复制过的附件不受原仓库清理控制。

## 验证与回归

1. 启用所需类别。用无私人信息的截图做一次批注，触发一次公式识别或模拟填答。等待面板显示上传成功，记下回执编号。
2. 从 GitHub 的 `diagnostics-` 预发布下载同编号的 `.jwe`。在持有维护密钥的电脑使用 `node scripts/decrypt-diagnostic.mjs <附件路径> <输出 JSON 路径>`。输出目录应仅维护人员可访问。
3. 对公式识别，将 `ANNOTATION_REGRESSION_FILE` 指向解密后 `event` 为 `recognize` 的 JSON，用 `ANNOTATION_REGRESSION_EXPECTED` 指定独立核对的预期公式，沿用 `ANNOTATION_INVITE_FILE` 指定隔离验收邀请码文件。运行 `node scripts/replay-ocr-regression.cjs`，核对 `original-pixels-replay.json` 的输入摘要和实际输出。

如果只保留了录屏，可在私密验收目录中使用原片已核对的公式区域裁剪作为回归输入。用 JSON 指定 `inputKind: "video-frame-crop"`、相对该 JSON 的 `png` 路径、`expected`（计算器表达式）、`expectedCalculation`（预期结果）、`decimalPlaces` 和 `observedIncorrect`（录屏中错误结果）。同一回放命令通过隔离浏览器执行白板的计算识别图像准备，再执行多公式识别及本地计算。需配好现有 Playwright 验收入口。`video-frame-replay.json` 记录识别表达式、计算结果、原始裁剪和实际提交图的摘要。裁剪图和真实录像保留在私密目录。
4. 对网页填答或批注回归，按诊断记录中的存档编号、识别图像、填答阶段与题目上下文在模拟环境复测，分别记录上传与回归结果。

## 网关部署

部署网关后，从维护机运行 `node scripts/gateway-admin.cjs configure-diagnostics`，将仅限此仓库且具备 Contents 写权限的 fine-grained token 配置到网关。命令读取 Windows 用户保护的 `D:/AppData/AnnotationCapture/Admin/diagnostics-github.credential.xml`，也支持环境变量 `ANNOTATION_DIAGNOSTICS_GITHUB_TOKEN`。需在凭据过期前续期，才能继续上传和清理旧附件。配置为空时上传入口返回 503，客户端保留加密待传文件并显示重试状态。

读取记录需使用与客户端公开密钥配对的维护密钥。Windows 维护机默认从当前用户 DPAPI 保护文件读取。其他授权维护机可用 `ANNOTATION_DIAGNOSTICS_PRIVATE_KEY` 指向 PEM 格式的 PKCS#8 文件。私钥不进入源码、安装包或网关。
