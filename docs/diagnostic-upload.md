# 诊断上传

桌面设置中的「反馈最近一次识别」可查看当前内存中的最近一次识别状态，选择是否发送实际用于识别的图片，再主动点击确认。诊断服务不接收整张归档截图、题目上下文、模型响应原文或应用日志。桌面个人截图仍按原有设置保存在本机。旧自动上传入口已停用，旧授权和本机待传记录不再触发上传，也不会因升级自动清理。本次更新不主动清除历史记录。

每条报告包含记录编号、时间、事件和客户端版本。邀请码、登录令牌和请求鉴权头不进入记录。GitHub 附件使用 JWE 加密。公开仓库可以看到随机编号、大小和附件日期。读取内容必须持有维护私钥。附件以 `diagnostics-` 开头的预发布附件保存，超过 30 天由服务检查并移除。别人复制过的附件不受原仓库清理控制。

## 网站与浏览器白板

- 每次实际识别、提交或圈选公式识别结束后，白板顶部工具栏显示红色感叹号。点击可以确认提交最近一次记录，或选择本页最近 20 次临时记录。关闭弹窗不提交。
- MA 反馈默认不选择图片和结果。用户可预览识别图片并主动选择发送。只有识别时明确选择「网页纳入识别」后确认的实际选区才包含网页背景。为了避免传输题面的间接复述，MA 仅笔迹反馈不附带识别结果正文；纳入背景的报告也需同时选择发送图片和结果才附带识别结果。
- 浏览器使用现有诊断公钥加密报告。没有持久待传队列或后台重试。手动反馈显示实际上传回执，失败时可在弹窗内重试。报告 `mode` 固定为 `feedback`。

当次识别与反馈是不同的数据传输。即使不含背景图像，题面感知填答仍可能将题干、选项、控件格式和现有值传给统一识别网关及外部模型，或用户配置的个人 API。外部模型的数据处理与留存依据其自身政策及实际协议；本地和网关的日志限制无法约束外部服务的内部留存。

## 验证与回归

1. 用合成截图做一次批注，触发公式识别或模拟填答。确认未反馈时没有上传；再选择本次报告并主动确认，核对上传回执。
2. 从 GitHub 的 `diagnostics-` 预发布下载同编号的 `.jwe`。在持有维护密钥的电脑使用 `node scripts/decrypt-diagnostic.mjs <附件路径> <输出 JSON 路径>`。输出目录应仅维护人员可访问。
3. 对公式识别，将 `ANNOTATION_REGRESSION_FILE` 指向解密后 `event` 为 `recognize` 的 JSON，用 `ANNOTATION_REGRESSION_EXPECTED` 指定独立核对的预期公式，沿用 `ANNOTATION_INVITE_FILE` 指定隔离验收邀请码文件。运行 `node scripts/replay-ocr-regression.cjs`，核对 `original-pixels-replay.json` 的输入摘要和实际输出。

如果只保留了录屏，可在私密验收目录中使用原片已核对的公式区域裁剪作为回归输入。用 JSON 指定 `inputKind: "video-frame-crop"`、相对该 JSON 的 `png` 路径、`expected`（计算器表达式）、`expectedCalculation`（预期结果）、`decimalPlaces` 和 `observedIncorrect`（录屏中错误结果）。同一回放命令通过隔离浏览器执行白板的计算识别图像准备，再执行多公式识别及本地计算。需配好现有 Playwright 验收入口。`video-frame-replay.json` 记录识别表达式、计算结果、原始裁剪和实际提交图的摘要。裁剪图和真实录像保留在私密目录。
4. 对网页填答或批注回归，使用合成题目在模拟环境复测。

## 网关部署

部署网关后，从维护机运行 `node scripts/gateway-admin.cjs configure-diagnostics`，将仅限此仓库且具备 Contents 写权限的 fine-grained token 配置到网关。命令读取 Windows 用户保护的 `D:/AppData/AnnotationCapture/Admin/diagnostics-github.credential.xml`，也支持环境变量 `ANNOTATION_DIAGNOSTICS_GITHUB_TOKEN`。需在凭据过期前续期，才能继续上传和清理旧附件。原 `/diagnostics/<id>` 返回 410，手动报告使用 `/diagnostics/feedback/<id>`。配置为空时手动入口返回 503，用户可当次手动重试。

读取记录需使用与客户端公开密钥配对的维护密钥。Windows 维护机默认从当前用户 DPAPI 保护文件读取。其他授权维护机可用 `ANNOTATION_DIAGNOSTICS_PRIVATE_KEY` 指向 PEM 格式的 PKCS#8 文件。私钥不进入源码、安装包或网关。
