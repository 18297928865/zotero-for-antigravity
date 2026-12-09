# Zotero for Antigravity

一款专为 **Zotero 7 / 8 / 9 / 10** 打造的内部插件，默认调用**本机 Antigravity**（同时支持扩展 Google Gemini、OpenAI、DeepSeek、Anthropic Claude、Ollama 等任意 AI API），面向博士生与科研工作者提供低内存占用的整篇文献精读工作流。

## 核心功能一览

1. **一键整篇文献逐字翻译 + 自动归档附件 + 本地双向零 AI 对照**
   - **直接在文献库中翻译（支持单选与多选批量翻译）**：在文献库列表右键选中文献 → **「Antigravity：一键翻译所选文献」**，或点击文献库顶部工具栏 **「Antigravity 翻译」** 按钮、顶部菜单 **工具 → Antigravity 文献助手**，或在打开 PDF 时的阅读器顶栏/右侧边栏点击翻译。
   - **全文整体语境翻译（防碎片化）**：通过按需唤醒的 PyMuPDF 引擎按双栏学术排版顺序提取全文，自动过滤参考文献、致谢、作者贡献、经费资助与利益冲突，并自动截取验证后的论文插图（支持跨页图版）嵌入对应位置。
   - 翻译完成后自动生成交互式独立 HTML 译文文件，直接存入原文献附件（标签 `_antigravity_translation`）。
   - **打开原 PDF 时**：可在右侧 Antigravity 边栏同步浏览带插图的全文译文；选中任意英文句子/段落，直接从本地对齐缓存毫秒级展示对应中文译文（**0 AI 消耗，不再重复翻译**）。
   - **仅打开译文附件时**：直接选中任意中文译文（或展开每段下方的“原文对照”），即可本地零 AI 查看对应英文原文。
   - **内置博士生组会默认翻译要求预设**，并可在插件设置中自由新增、修改、切换多种翻译预设。

2. **自动识别当前文献 + 边栏图文 AI 问答 + 单条/多条 AI 整合入笔记**
   - 切换文献或阅读标签页时自动识别当前打开的论文。
   - 支持直接提问、PDF 划词发送 **「问 Antigravity」**、PDF 框选图片标注右键 **「用此图片问 AI」**、选择已提取论文插图、或直接在问答框 `Ctrl+V` 粘贴截图提问。
   - 每条问答均可一键 **「添加到笔记」**，也可勾选多条问答点击 **「AI 整合选中问答→笔记」**，由 AI 自动去重归纳为结构化 Zotero 子笔记（附带引用页码与嵌入图片）。

3. **原生图片笔记支持**
   - 支持从 PDF 框选标注一键保存为图片笔记，或在边栏「图片笔记」标签页通过 `Ctrl+V` 粘贴、拖拽、选图、或选取论文插图创建图片笔记。
   - 支持点击 **「AI 自动解读此图」** 生成专业中文图表笔记说明，并经无损压缩后以 Zotero 原生嵌入式图片附件（`data-attachment-key`）写入子笔记，避免数据库膨胀。

4. **多 AI 服务商 + 动态模型选择 + 每 7 天自动检查新模型**
   - 支持本机 Antigravity（优先支持官方 `agy` CLI 本机 OAuth 免 Key 调用，及已安装的 `google-antigravity` Python SDK），以及 Gemini、OpenAI、DeepSeek、Anthropic Claude、Ollama 及自定义 OpenAI 兼容 API。
   - 全文翻译与边栏问答可分别指定不同服务商与模型。
   - 每 **7 天**自动后台延迟检查本机 Antigravity 及所有已启用 API 是否有新模型并弹出通知，也可随时手动点击 **「立即检查新模型」**。

5. **极致低内存设计**
   - **0 后台常驻进程**：Python PDF/Antigravity 桥接脚本仅在执行解析或调用时按需拉起，执行完即刻退出释放 100% 内存。
   - **严格 LRU 内存上限**：默认仅在 JS 内存中保留最近 2 篇文献的对齐热缓存（磁盘持久化），关闭标签页或闲置 10 分钟后自动释放，支持设置页一键手动清理。
   - **无重型前端框架**：纯原生轻量 DOM + 懒加载 WebP/PNG 缩略图。

---

## 安装与配置步骤

### 1. 在 Zotero 中安装插件
1. 打开 Zotero（支持 Zotero 7.0 – 10.x）。
2. 点击顶部菜单：**工具 (Tools) → 插件 (Plugins)**。
3. 点击右上角齿轮图标 → **Install Plugin From File... (从文件安装插件)**。
4. 选择本项目打包好的文件：`dist/zotero-for-antigravity.xpi`。

### 2. 本机 Antigravity 接入方式（二选一）
插件默认使用本机 Antigravity，提供两种官方接入模式（在 **设置 → Antigravity** 中可点击 **「检测本机环境」** 一键查看状态）：

- **方式 A（推荐，使用本机 Antigravity Google 账号免 API Key）：安装官方 Antigravity CLI (`agy`)**
  在 Windows PowerShell 中运行：
  ```powershell
  irm https://antigravity.google/cli/install.ps1 | iex
  ```
  安装完成后运行 `agy` 完成一次登录，插件即可自动通过官方 `agy` 无头模式调用本机 Antigravity 并通过 `agy models` 发现最新模型。

- **方式 B：使用已安装的 `google-antigravity` Python SDK**
  您的本机 Python 环境已检测到 `google-antigravity`、`PyMuPDF (fitz)` 和 `Pillow`。如需走 SDK 模式，只需在系统环境变量配置 `GEMINI_API_KEY`，或在插件设置 → 本机 Antigravity 中填写 Gemini API Key / 本地 OpenAI 兼容地址（如 Ollama）。

### 3. 开发与重新打包
```bash
npm test
npm run test:py
npm run build
```
打包产物输出至 `dist/zotero-for-antigravity.xpi`。
