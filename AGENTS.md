# AnnotationCapture 项目指南

- 代码提交、PR 合并、同步与共享边界遵守 [CONTRIBUTING.md](CONTRIBUTING.md)。历史任务授权、私人账号及生产数据权限不随源码共享转移给其他成员或 Agent。

本仓库是基于 eSearch 15.6.1 的有限改造，运行入口为 `src/main/annotationMain.ts`，构建配置为 `electron.annotation.config.ts`。上游 `src/main/main.ts` 保留供参考，不是当前发行入口。

- 当前能力：全屏/区域截图批注、完成时按日归档、独立公式框选、纯笔迹导出、邀请码登录及统一识别网关与剪贴板。
- 修改画笔、笔迹编辑、选择、删除或撤销等画布功能时，先核对[截图批注（含快速白板）](src/renderer/clip/clip_window.ts)和[独立共享白板](src/renderer/annotation/whiteboardEditor.ts)的实际入口。可共享的能力须在同一任务内覆盖两种画布，优先复用共同逻辑，并验证两边的一致行为。涉及独立共享白板编辑器时，同时核验桌面入口和网站嵌入构建。确属单一画布的功能，或有明确依赖阻塞时，在任务或 PR 中说明原因及尚未覆盖的入口。
- 网站与扩展的识别、提交、结果编辑和通用更多菜单由 `src/browser/tool-strip.js` 统一提供。新增命令必须同时接入两端并验证分栏和全界面。宿主只接入执行方法、题目权限和平台专属功能。共享构建变更按[多平台发布](docs/product-release.md)先发布配套网站，再晋升扩展。
- `pnpm run typecheck`、`pnpm test`、`pnpm run lint` 验证当前应用；`pnpm run typecheck:upstream` 仅审计完整上游源码。后者存在上游 xtimelog 类型错误，不能冒充已通过。
- `pnpm run release:win` 生成 Windows x64 ZIP，`pnpm run release:mac` 在 Apple Silicon 上生成 macOS arm64 ZIP。下载入口和更新器读取同一份已验证的产品清单。版本提升、网站白板和 Mac 本机验收按 [多平台发布](docs/product-release.md) 执行。
- 上游 API Key 只在网关环境中配置；客户端只保存由 Windows 加密的个人会话。发行包、源码与公开验收记录不得含真实密钥、邀请码、用户截图或用户运行配置。OpenAI 明确报告余额耗尽时，使用现已配置的官方 DeepSeek 图像入口。
- 截图归档成功后才能销毁画布；公式裁剪不能改变归档范围；测试要分别报告功能链路通过与 OCR 精确匹配结果。
- 存档保留默认 7 天、0 表示关闭；清理只处理当前归档根目录中结构完整的应用存档，使用系统回收站，跳过链接、不明文件及正在批注或识别的时段。
- Math Academy 的单公式复制使用客户端兼容转换。工具栏「提交」将题干、固定内容、控件格式和选中笔迹一同送去识别，按返回的控件标识填空并回读。保持原有数学结构，原生判题由用户触发。
- 发布交付须对齐源码、GitHub Release、下载页、本机安装和实际运行版本；发布后主动更新 `D:\AppData\AnnotationCapture\App`，保留登录、设置与归档，并核验更新器健康回执、运行 PID 和程序文件校验值。每日自动检查不能代替本次交付的本机更新；若用户正在使用而需要延后，明确保留未完成状态，不宣称版本已对齐。

以下保留上游结构与组件约定。

## 项目概述

eSearch 是一个基于 Electron 的跨平台桌面应用，提供截屏、OCR、搜索、翻译、贴图、屏幕翻译、以图搜图、滚动截屏、录屏等功能。

## 技术栈

- **框架**: Electron + electron-vite
- **语言**: TypeScript
- **包管理器**: pnpm
- **代码规范**: Biome (lint + format)
- **测试**: Vitest

## 常用命令

```bash
# 安装依赖
pnpm install

# 开发模式
pnpm run dev

# 构建
pnpm run build

# 预览
pnpm run start

# 打包
pnpm run dist
```

## 项目结构

- **src/main/**: Electron 主进程，入口为 main.ts
- **src/renderer/**: 渲染进程，包含多个功能页面：
  - aiVision/ ai识图 作为主页面子页面
  - clip/ - 截屏功能
  - editor/ - **主页面**
  - ding/ - 贴图功能 还有贴图翻译
  - setting/ - 设置
  - photoEditor 高级图片编辑
  - recorder/ - 录屏（旧）
  - recorderTip/ - 录屏覆盖层，如显示倒计时、结束等
  - translate/ - 翻译，展示不同翻译器结果 作为主页面子页面
  - translator/ 屏幕翻译
  - videoEditor/ 超级录屏、普通录屏，包括跟踪鼠标、视频编辑

还有一些库
  - lib/ 杂项 公共功能
  - ocr/ - OCR相关
  - root/ 界面样式定义
  - screenShot/ 截屏库
- **src/ShareTypes.d.ts**: 共享类型定义

## 常用流程

ts修改都需要biome格式化(`pnpm run format`)和ts类型检查(`pnpm run typecheck`)，还要(`pnpm run lint`)

新文件可以`pnpm run fix`进行更强格式化和引入重排

关于注释，非必要不注释，只有不合常规或者代码算法逻辑过于复杂才需要。修改的内容，如以前是什么样，进行了什么行为，完全不用写进注释，diff和commit已经能描述

### 修改界面或者功能

使用dkh-ui创建、修改dom和css，单ts文件覆盖界面绘制

如果修改文本，需要修改翻译

改动归档、异步画布、识别和剪贴板逻辑时运行相关测试；界面变动用实际 Electron 页面验证。

### 进程交互

一般是页面和主进程交互

lib/ipc.ts 添加了类型约束，需要在`Message`变量上添加名称、参数和返回值，主进程可以用`mainSend`发送消息给页面，或者`mainOn`监听消息，渲染进程页面通过`renderOn`等待主页面消息，或者`renderSend`发送到主页面，`renderSendSync`用于等待主页面返回

### 添加设置

`src/ShareTypes.d.ts`的`setting`变量添加

用`store.get('a.b.c')`或者`store.set('a.b.c',v)`获取和设置。

见[设置文档](./src/renderer/setting/readme.md)进一步操作

### 翻译

修改、添加、删除文本都需要处理翻译

`lib/translate/source.json`添加`"[原始中文]":""`，执行`node lib/translate/tool.js -u`即可为这个翻译文本创建id。具体翻译流程见[翻译文档](./lib/translate/readme.md)
