# 邀请码与统一识别服务

客户端只持有个人会话。上游 API 密钥保存在独立网关的环境文件中，不编入客户端、源码或 Release。网关使用 Python 3.12 标准库，监听回环端口 18879，由现有 HTTPS 反向代理提供独立前缀 `/annotationcapture/api/`。

网关运行于专用系统用户和独立 systemd 服务；SQLite 只保存邀请码与会话的 SHA-256、用户状态及每日调用计数。原始邀请码创建后只输出一次；请求图像和上游响应不落盘。数据、配置和服务均与同机其他应用分开。

## 本机管理入口

管理员的 SSH 配置位于私密目录 `D:/AppData/AnnotationCapture/Admin/server.json`，结构为 `host` 与 `identityFile`。SSH 私钥仍使用现有受保护文件。不要将该配置、邀请码或提供方环境变量放进项目目录。

```powershell
node scripts/gateway-admin.cjs create '用户称呼' 'D:/AppData/AnnotationCapture/Admin/person-invite.json'
node scripts/gateway-admin.cjs list
node scripts/gateway-admin.cjs revoke '<account-id>'
```

创建命令只在终端输出账号 ID、称呼和私密文件路径。请在本机私密管理目录查看和交付邀请码。停用一个账号会同时撤销其邀请码和全部设备会话，不影响其他账号。

## 配置新 API

同机部署 GraspMemoEdu 时可使用其 OpenAI SSH 转发。在转发和现有 OpenAI 环境文件均已核验的服务器上，将 `90-openai-vision.conf` 安装到 `/etc/systemd/system/annotationcapture.service.d/`，重新加载 systemd 并重启识别网关。网关使用该转发的回环端口连接 OpenAI，并校验 OpenAI 的 TLS 证书。明确选择公式或计算器格式时使用 Fast 档，其余请求使用标准档。需要独立密钥时，可通过网关的私密环境文件设置 `ANNOTATION_LLM_OPENAI_API_KEY`。移走此 drop-in 并重启网关即可恢复原 provider.env 配置。客户端继续用个人会话登录。

OpenAI 报告余额耗尽时，网关在一次识别额度内切到 `provider.env` 已配置的官方 DeepSeek 图像入口。请求恢复时通过单次探测切回 OpenAI，探测间隔至少 15 分钟。客户端指定供应商时，响应字段报告实际使用的供应商。

OpenAI 与 DeepSeek 都配置好后，0.8.13 的设置面板会显示两种识别服务。OpenAI 是默认服务，DeepSeek 使用现有 `provider.env`。客户端可以为 `/recognize` 和 `/whitespace` 显式指定 `provider` 为 `openai` 或 `deepseek`。两种服务共用原会话与限额，所选服务不可用时由客户端提示重试。

使用 DeepSeek 时，只需填写 Windows 用户环境变量 `ANNOTATION_LLM_API_KEY`。管理命令默认使用 `https://api.deepseek.com`、支持图片的 `deepseek-flash` 及低强度推理。以下变量可覆盖默认值，用于调整服务：

| 变量 | 内容 |
| --- | --- |
| `ANNOTATION_LLM_BASE_URL` | 支持图片输入的 OpenAI 兼容接口基础地址，例如以 `/v1` 结尾的 HTTPS 地址；也接受完整 `/chat/completions` 地址 |
| `ANNOTATION_LLM_API_KEY` | 新 API 密钥 |
| `ANNOTATION_LLM_MODEL` | 支持图片输入的模型名 |
| `ANNOTATION_LLM_EXTRA_JSON` | 可选 JSON 对象，可配置 `thinking`、`reasoning_effort`、`temperature`、`top_p` |

填写后运行：

```powershell
node scripts/gateway-admin.cjs configure-provider
```

命令从用户环境变量读取，不依赖旧进程继承，不打印凭据。配置经 SSH 标准输入传输，写入服务器 root 专用的 `/etc/annotationcapture/provider.env`，仅重启网关，失败时恢复原配置。上游必须支持 `image_url` 图片消息；不支持图片的纯文本 API 无法完成公式识别。不会回退到旧 DeepSeek 配置。

桌面显式公式格式与网站圈选公式传入 `formulaMode: "shared"`。网关优先用已配置的 DeepSeek Flash 非推理模式转写一次 LaTeX，在本地派生行内公式、Markdown 公式和计算器表达式。计算器格式同时返回 `sourceLatex`，供网站保留转写时的公式排版。未配置 DeepSeek 时，该模式使用网关默认提供方。整页空白检测使用单独的并发名额。

桌面公式画笔停笔后向 `/recognize` 传入 `formulaMode: "completion"` 和只含当前行及邻近上下文笔迹的 PNG。网关一次返回前文 `latex`、已写部分 `prefixLatex` 和可追加的 `suffixLatex`。当 `prefixLatex` 以等号结尾且左侧可转换时，另返回 `calculation`，供客户端用内置计算器优先求精确结果。旧桌面版继续使用 `formulaMode: "derivation"` 读取两行转写。

网页填答的 `/answer-fields` 接收批注笔迹、题目模板和空位描述。视觉转写同时读取题面、笔迹、`fieldBoxes`（图内 0–1000 坐标）和目标行列，区分推导、草稿与已写出的最终结果。完整的框内答案优先保留。定位框疑似只命中表达式片段时，网关回看原图确认。另写的答案可按明确标签、数学项或实际控件位置匹配。多个候选无法区分时提示圈选，选择题只写到中间量时提示写下选项编号。请求带 `includeCalculation: true` 时，网关从识别结果派生计算器语法，桌面完成 CAS 化简和小数舍入。

计算模式按数学关系和笔迹布局识别代入条件。选区可以只有公式和等式，也可以写任意说明。若转写把相关条件拆成独立候选，单空计算会根据主式变量关联可用的条件，排除无关联的草稿。显式赋值直接交给桌面。其他条件由独立的 SymPy 进程求唯一的精确实数解，支持单变量多项式、分式和根式，以及多变量多项式和分式方程组。书写的大小关系和分母的非零要求会用于筛选候选解。桌面沿用 `表达式;变量=值` 格式代入并化简。存在多解、无解或求解超限时，提交会提示检查条件。

单个数值选择控件始终可从手写主式和条件计算答案，包括关闭 `includeCalculation` 的保留原式请求。选项值来自网页传入的选项表，计算值只来自笔迹，支持组合数与有理数的整数次幂。`±` 在普通识别和数值选择题中保留中心值与误差幅。结果与一个选项唯一匹配时返回其 ID，启用计算模式时也返回用于复制的 `computedValue`。首遍未能匹配时会不带选项回看一次笔迹。仍无法匹配时提示复核，并在能算出结果时显示该值。

框内识别只采用本次图片中实际提供的定位框。方程的列向量只有一个分量待填时，网关查找已写出的单个公式。使用整列笔迹提取分量时，会核对其余行与题面固定项一致。整列草稿无法匹配时，回看原图寻找单独写出的最终式，复核中仅重复草稿某行时须有框内证据。遇到疑似分数片段时，复核会先读取分数线两侧的完整笔迹，再确认其位置。完整分数与分列的分子、分母吻合时，只算作一个答案。

语义匹配须引用实际转写。两个公式空位在横纵方向都错开时，网关分别核对两个公式在原图中的位置。一个完整公式与它的定位框相符时，可以据此和左右方向确认另一个空位。模型将两个公式合成同一行时，网关回看原图，确认各自位置和完整公式。两次转写不一致或无法唯一确认空位时，提示在对应空位附近分别书写。来自不同笔迹候选的值分别核对来源。客户端传入 `includeTrace: true` 时，已认证的响应会附上当前请求的原始转写，以及实际发生时的复核和映射。客户端将这些记录写入本地归档，网关只在请求期间处理。

题面已印出等式左侧时，网关可从同标签的手写等式提取缺失项。独立成行的单个数学空位有唯一可用的最终表达式时，填写完整表达式。`/recognize` 及带追踪的 `/answer-fields` 返回 `upstreamMs`，网页填答追踪另含 `readingMs` 和实际调用时的 `reviewMs`、`mappingMs`。单位为毫秒。

网关把手写有限求和与连乘统一转换为 `sum(项,索引,下限,上限)` 和 `product(项,索引,下限,上限)`。数值选择题和下拉框使用同一数值求解器，桌面与网站白板使用共享计算器。有限展开支持整数上下限、嵌套操作和局部索引，单次最多展开 128 项。

提交的 `decimalPlaces` 用于「保留小数」的数值匹配。选择题优先使用题干指定的位数。题干要求近似且选项展示位数一致时采用其展示精度。其余纯数值选项可以使用客户端指定的小数位数。

## 部署和限额

`node scripts/gateway-deploy.cjs` 打包有哈希清单的网关源码和锁定的求解依赖，经已登记的服务器维护 staging 入口验证后安装。服务端从随包 wheel 离线安装依赖，运行 Linux 网关测试，并以服务账号检查实际安装的求解器。安装前检查原有学习服务，新增独立 nginx snippet；健康检查失败时恢复原配置和网关代码。此入口针对当前受管理服务器布局，不是任意主机的一键安装器。

默认每个来源每分钟最多 10 次登录，每账号每分钟 12 次识别，并发上游调用最多 2 个。每日默认总计 5000 次、每账号 1000 次上游尝试，按 UTC 日持久计数；失败的上游尝试也计数。可用服务器环境变量 `ANNOTATION_DAILY_GLOBAL`、`ANNOTATION_DAILY_ACCOUNT` 调整。API 未配置时不扣每日调用计数。

单个 PNG 最大 6 MiB；只允许 HTTPS 上游，回环 HTTP 仅用于隔离测试。生产开放登录、会话检查、内容识别和空白识别接口，账号管理没有公共 HTTP 入口。完整截图由客户端本地归档；自动空白识别开启时，0.7.1 客户端通过 `/whitespace` 发送最长边不超过 1024 像素的页面预览。接口沿用会话认证、并发及调用限额，接受矩形上限与任务栏、窗口顶部偏好，返回归一化坐标。模型分别定位完整面板、正文、任务栏和窗口顶部，程序按设置留出边距并计算不重叠的空白矩形，客户端再按预览像素的对比边缘裁减。DeepSeek 的这一请求使用非推理模式、1200 token 上限和 10 秒超时，不影响公式识别的参数。客户端按页面哈希、设置和会话复用一分钟内的结果，最多缓存八项；请求图像和响应均不落盘。

## 验收边界

`test_server.py` 使用临时数据库和本机假上游验证协议、权限、限额与错误处理。真实模型准确性由 `scripts/live-ocr-acceptance.cjs` 另验，预期答案不进入 API 请求。配置尚未填写时可以验收邀请登录与截图保存，不能据此宣称真实 OCR 已通过。
