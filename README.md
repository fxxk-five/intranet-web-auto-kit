# intranet-web-auto-kit

面向**气隙 / 离线内网 Web 系统**的通用采集、纵深脱敏与自动化底座工具箱（零外部依赖纯 JS，原生兼容 **Windows 10 / Windows 11** 下的 **Microsoft Edge** 与 **Google Chrome**）。

> 设计理念：**通用工具与专用业务彻底隔离**。本仓库只沉淀可跨系统复用的采集脱敏核、扩展运行底座与标准化 AI 协作契约；具体企业内网业务脚本放在各自的专用仓库中。

---

## 演进路线（M1 -> M2 -> M3）

| 里程碑 | 状态 | 模块路径 | 核心能力 |
|---|---|---|---|
| **M1：通用离线采集与脱敏打包器** | **已完成可用** | [`capture/`](./capture/) | 单文件 [`capture/dist/har2aipack.html`](./capture/dist/har2aipack.html)（~90 KB），Win10/Win11 Edge 与 Chrome 双击即用：把原始 HAR + 可选 iframe/缓存 JS 补采快照清洗脱敏为 `< 1.5 MB` 的 5 件套标准包 `ai-pack.zip`，内置 5 层脱敏与导出前硬门禁 |
| **M2：通用浏览器扩展执行底座（`Core + Recipe`）** | 规划中（见 [`docs/ARCHITECTURE.md`](./docs/ARCHITECTURE.md)） | `runtime/`（预留） | 抽离同源 iframe XHR/瑞数通道、`read/write` 物理隔离演练模式、IndexedDB `IN_FLIGHT` 防重提交断点续传、Shadow DOM Schema 驱动面板、GB18030/UTF-8 CSV 编解码与自动合规测试套件 |
| **M3：通用离线 MV3 录制扩展** | 规划中（复用 M1 `capture/core/`） | `capture/phase2-extension/`（预留） | 基于 `chrome.debugger`（不开 `Debugger.enable` 免疫反调试）+ 独立常驻控制台页（免疫 SW 30s 休眠）+ 内存采集即脱敏零明文落盘，支持 Edge/Chrome 一键录制导出 `ai-pack.zip` |

---

## 立刻开始（M1：内网 3 步探测新系统）

只需要把 [`capture/dist/har2aipack.html`](./capture/dist/har2aipack.html) 这 **1 个文件**拷到目标内网机（Win10/Win11，Edge 或 Chrome 均可，无需安装任何软件）：

1. **导出含内容 HAR**：在目标内网网页按 `F12` -> **网络（Network）** -> 勾选 **保留日志** 与 **停用缓存** -> 手工走 1～2 笔完整业务 -> 右键请求列表 **「以含内容的 HAR 格式保存所有内容」**。
2. **3 秒补采 iframe 与缓存 JS（强烈推荐）**：双击打开 `har2aipack.html` -> 点 **「一键复制控制台补采代码」** -> 在内网页 `F12 控制台` 粘贴回车（首次被拦截时先输入 `allow pasting` 回车），自动下载 `dom_dump_*.json`。
3. **脱敏审计并导出**：把 `.har`（及 `dom_dump_*.json`）拖进 `har2aipack.html`，确认绿色 **「安全门禁通过（0 项高危明文残留）」** 后点击 **「下载脱敏 ai-pack.zip」**；删除内网原始明文文件，仅将脱敏后的 `ai-pack-*.zip` 带出外网供 AI 快速生成自动化脚本。

---

## 本地构建与自测（Node.js 18+，零 npm 依赖）

```powershell
node capture/build.mjs
node capture/tests/test_capture.mjs
```

详细架构设计与 `ai-pack/1.0` 数据契约见 [`docs/ARCHITECTURE.md`](./docs/ARCHITECTURE.md)。
