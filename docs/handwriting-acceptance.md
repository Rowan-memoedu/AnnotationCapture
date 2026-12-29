# 自动生成手写验收笔迹

Windows 与 Mac 使用同一份 `scripts/handwriting-strokes.cjs`。输入真实数学表达式或普通英文，生成带种子的单线笔画，再通过真实鼠标按下、移动和抬起绘制到白板。生成器不访问网页、账号、识别服务、剪贴板或原站答案控件。

## 快速生成和绘制

在项目目录运行，Node.js 为已有运行依赖。

```sh
node scripts/handwriting-strokes.cjs --text '0.75' --box 830,180,310,150 --style natural --seed 51
node scripts/handwriting-strokes.cjs --text '\frac{6}{8}' --box 830,180,310,150 --style rough --seed 52
node scripts/handwriting-strokes.cjs --text='-3(x-2)' --box 830,180,310,150 --style clear --seed 53 --format batch
```

`--box` 是当前网页视口中的可书写区域，顺序为 `x,y,width,height`，须根据当次白板画布的实际边界填写。生成器按比例居中，保留边缘余量。`clear`、`natural`、`rough` 分别使用不同幅度的倾斜、线条变动和常见变体写法；相同文本、样式、种子和坐标重复得到相同笔画。`--file` 可读取 UTF-8 多行答案文本。默认输出笔画、实际范围和样式 JSON，`--format batch` 输出 Agent Browser 批处理鼠标命令数组。

在隔离浏览器中直接使用 Playwright 已有 `page.mouse`。

```js
const { generateHandwriting, drawHandwriting } = require('./scripts/handwriting-strokes.cjs');
const ink = generateHandwriting(String.raw`\frac{\sqrt{2}}{2}`, {
    box: { x: 830, y: 180, width: 310, height: 180 },
    style: 'natural', seed: 23,
});
await drawHandwriting(page.mouse, ink);
```

需要复用已授权的 Agent Browser 会话时，先由现有工作流持有该会话的互斥锁，核对完整目标、当前站点、本人身份、题目身份、画布实际边界、缩放和已有笔迹。生成 `--format batch` JSON 后，在同一会话使用 `agent-browser --session <已核对会话> batch --bail` 从标准输入接收，避免每个笔画重新启动 CLI。批处理只含鼠标操作，其后仍须独立检查笔迹截图、识别结果和原站回读。如果绘制中断，先解除鼠标按下状态并核对实际画布再恢复，避免叠画。真实学习账号仅在取得明确写入交接及课程授权后使用。

## 表达式范围

- 数字、正负号、小数、百分数、括号、字母、普通英文、常见比较与集合符号。
- 普通分式 `1/3`、堆叠分式 `\frac{1}{3}`、根式 `\sqrt{5}`、上标下标 `x^{12}`、`x_1`、Unicode 上下标 `x¹²`、`x₁`。
- 三角函数、对数、积分、求和和常见希腊字母，如 `\sin\theta`、`\int_0^1 2x dx`、`\pi/3`。
- 多行答案可用多个布局框或 UTF-8 多行输入生成。布局不等同完整 TeX 排版，未定义的符号或命令会明确报错。可按验收新题型追加真正需要的笔画和布局。

选择题重点测试手写答案**内容**与选项数学等价匹配。测试集宜包含不同数值/符号写法，以及实际等价的表达式，例如 `0.75` 与 `\frac{6}{8}`、`\frac{1}{\sqrt{2}}` 与 `\frac{\sqrt{2}}{2}`、`-3(x-2)` 与 `-3x+6`，并覆盖不等价、重复等价选项及歧义保护。选项序号只作为次要兼容测试。识别与填答测试应使用独立预期选项、实际原站控件回读以及已有内容保护，不从生成器直接把文本送入答案框。

## 隔离验收

```sh
pnpm run build:browser
node scripts/handwriting-strokes-acceptance.cjs
```

沿用现有 `PLAYWRIGHT_MODULE`、`ANNOTATION_ARTIFACTS`、`ANNOTATION_TEST_BROWSER`、`ANNOTATION_EVIDENCE` 环境配置。验收启动独立 Chromium，使用原创本地合成页面和实际白板画布，禁用原生主机，不进入真实学习网站。验证生成的确定性、不同种子的变化、几何范围、鼠标笔画命令、全界面及分栏实际画布像素，可选保存合成截图。识别准确率和等价填入仍由识别服务及题型专项回归独立验收。

需要独立 OCR 图像样本时，准备 UTF-8 JSON 样本清单，其中每项包含名称、内容、种子与样式。例如：

```json
[
  {"name":"fraction","text":"\\frac{6}{8}","seed":9,"style":"natural"},
  {"name":"decimal","text":"0.75","seed":33,"style":"rough"},
  {"name":"two-possibilities","text":"x+1\nx+2","seed":12,"style":"natural"}
]
```

```sh
node scripts/handwriting-strokes-acceptance.cjs --corpus samples-input.json --output /absolute/path/to/new-fixtures
```

脚本为每个样本打开独立合成文档，以真实鼠标绘制并回读画布，导出仅含笔迹、白色背景的独立裁剪 PNG 和 `samples.json`。输出目录中若已存在相应文件会明确停止。样本清单用于本地预期结果核对，识别服务只接收所需的图像和正常题型上下文。
