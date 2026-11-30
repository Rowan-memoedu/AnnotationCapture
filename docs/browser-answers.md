# 网页填答适配

`browser/background.mjs` 负责原生连接和标签页绑定。`browser/sites.mjs` 按 HTTPS 域名选用站点适配器，Math Academy 的题目识别和控件操作集中在 `browser/math-academy/question.mjs`。新增站点时，在站点表和 `browser/manifest.json` 中登记确切域名，并在 `browser/` 下为该站点编写适配器。

站点函数在原网页的主执行环境运行。函数须能独立执行，使用函数内定义的 DOM 查询和网页 API。

- 绑定时，返回 `snapshot`，其中包含控件识别信息和 `context`。题面用 `[[s1]]` 等标记引用控件。按顺序给字段编号 `s1`、`s2` 等，并返回 `format`（`latex`、`text` 或 `choice`）、已有值 `current`，以及选择题的 `options`。适配器可返回 `fillContext`、视口尺寸和空位的视口坐标。扩展将空位坐标转换为屏幕坐标，桌面按显示器缩放及笔迹范围投影到识别图，用蓝色框标出空位。
- 填写时，接收原 `snapshot` 与一批 `{id, value}`。写入前核对题目、控件和已有值，写入后回读实际值。在详细模式下返回 `filled`、`readback` 和准备、写入、确认耗时。原站提交和判题由用户触发。
- 扩展将填写限定在绑定时的浏览器连接、标签页、站点和页面文档。桌面端向已有识别网关发送统一的题面和字段信息。Math Academy 的 MathQuill LaTeX 转换只用于该站点。

Math Academy Quiz 的当前题来自测验页面状态，公式框和选项走原生答案保存流程。适配器等待当前题的答案回读，可在整卷提交按钮仍不可用时完成填答。已交卷或计时结束的测验，以及绑定后已切换的题目，均拒绝写入。

Chrome 和 Edge 使用同一个扩展 ID。桌面版在 Windows 按当前用户注册两种浏览器的 Native Messaging host，在 macOS 写入两种浏览器的用户目录。原生 host ID 和桌面包内的扩展目录沿用已有名称，以兼容旧版 Chrome 安装。

新增站点时，以合成题面验证绑定、逐框回读、已有答案保留、换页后拒绝写入，以及原站提交仍由用户触发。更新网页扩展时同时提升 `browser/manifest.json` 的版本，产品发布流程会生成 Chrome 和 Edge 共用的 ZIP。
