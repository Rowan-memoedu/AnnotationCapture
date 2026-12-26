# 共享白板

AnnotationCapture 托盘的「打开独立白板」和 GraspMemoEdu 的题目白板使用同一套 HTML、TypeScript 和样式。桌面随程序加载本地资源。网站在独立来源的 iframe 中加载固定版本，题目、登录、模型调用和保存目录由网站宿主管理。

- 压感路径和套索几何复用桌面批注的实现。独立白板提供画笔、笔色、笔宽、橡皮、套索移动和删除、直线、矩形、椭圆、撤销和重做。
- 普通画笔支持涂抹删除，识别手势和墨迹相交判定与截图批注共用。手势成功时，只删除碰到的整条笔画，涂抹痕迹随之消失，可一步撤销。工具栏可以关闭此手势。
- 浏览器构建使用 `pnpm run build:whiteboard`。默认输出到 `D:/Artifacts/AnnotationCapture/whiteboard-v4`，可通过 `ANNOTATION_WHITEBOARD_OUTPUT` 指定新的构建目录。桌面构建同时生成 `whiteboard.html`，随 Windows 安装包发布。
- 宿主加载页面后以 `annotation-whiteboard:v1` 握手并传入一个 `MessagePort`。白板支持冻结、PNG 快照、恢复场景和写入文字。消息传递不包含网站登录凭据或目录句柄。
- 声明 `annotation-whiteboard-overlay` 能力的构建可在握手中接收 `overlay: true`。同一画布以透明背景覆盖宿主提供的可见区域，工具栏贴在画布底部。宿主可发送 `focusCanvas` 以将焦点交给画布，编辑器收到 Esc 后通过端口发回 `escape: true`，由宿主关闭显示。
- 覆盖模式能力版本 2 接收 `referenceViewportWidth`。编辑器按普通白板 iframe 的 CSS 宽度校准笔宽和压感，用适配屏幕像素密度的画布绘制。缩放视口时保留已画笔迹的位置。
- 普通白板填满工具栏下方的可用高度，并保留原有的横向坐标比例。缩小视口后，超出当前可见范围的笔迹仍可滚动查看，也会保存在快照中。支持此布局的构建声明 `annotation-whiteboard-responsive-paper`。
- 宿主用 `insertFormula` 写入排版后的单个公式对象。公式和等号作为一项圈选、移动、缩放和撤销，也随场景保存和恢复。原有文字场景仍可打开。
- 宿主收到 `selection: {id, count}` 后，可用 `snapshotSelection` 获取只含所选笔迹的 PNG。`replaceSelection` 接受该快照的 `id` 和变量文本，只在选区仍然有效时替换，并写入画布撤销历史。识别服务和变量存储由宿主提供。
- Web 产物对应源代码和构建脚本以同一标签提供，附 GPLv3 和依赖许可说明。更新时使用独立版本路径，已发布路径按原版本保留。

- 声明 `annotation-whiteboard-selection-actions` 的嵌入构建支持覆盖模式宿主通过 `selectionActions` 配置提交、计算按钮及忙碌状态，按钮仅在有选区时显示。操作消息包含当前选区 ID；宿主可用同一 ID 回传状态或计算结果。选区快照还包含按原顺序保存的选中场景对象。独立桌面白板不启用宿主作答按钮。
