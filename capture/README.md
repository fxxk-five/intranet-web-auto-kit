# 通用内网采集与离线脱敏工具箱（`capture/`）

面向 **Windows 10 / Windows 11 + Edge / Chrome** 的纯原生采集脱敏方案（零 npm 依赖、零 `.exe`），提供**面向普通员工的一键双击录制包（主方案）**和**面向技术人员的离线 HAR 脱敏单文件（兜底方案）**，两者共享同一套 5 层纵深脱敏与 `ai-pack/1.0` 编译内核。

## 分发产物（位于 `capture/dist/`）

| 产物 | 适用对象 | 说明 |
|---|---|---|
| **`dist/intranet-recorder/`**（主方案） | **不懂电脑的内网普通员工** | 包含 `点我开始录制.bat`、`网址配置.txt`（开发者可预填网址与提示）和 `_internal/` 内部文件；员工双击即可自动通过独立 Edge/Chrome 窗口录制全量请求、同源 iframe、缓存业务 JS 和用户点击/输入形状，点击页内右下角大按钮自动完成 5 层脱敏并保存 `发给技术_*.zip` 到桌面，关窗自动销毁临时目录 |
| **`dist/har2aipack.html`**（备用兜底） | **技术人员远程操作 / 完全禁脚本环境** | 单个离线 HTML 文件（~92 KB），把 F12 导出的 `.har`（及可选 `dom_dump.json`）拖进去脱敏打包 |

## 源码目录结构

| 路径 | 用途 |
|---|---|
| `core/redactor.js` | 5 层纵深脱敏引擎与导出前硬门禁 |
| `core/filter.js` | 静态资源、心跳与三方 JS 库指纹过滤 |
| `core/html_slimmer.js` | 页面 HTML 语义瘦身与长表/长下拉框折叠 |
| `core/compiler.js` | 统一标准包编译器，生成 5 件套 `ai-pack`（总包 ≤ 1.5 MB） |
| `core/zip_store.js` | 零依赖纯 JS 标准 ZIP 打包器（UTF-8 文件名 + CRC32） |
| `phase2-cdp/cdp_recorder.js` | 基于浏览器级 CDP 的全自动采集器（不开启 `Debugger.enable`，免疫反调试与瑞数 WAF） |
| `phase2-cdp/page_helper.js` | 注入业务页的只读被动事件记录（仅记录控件形态，不碰明文）与右下角可拖动大按钮悬浮条 |
| `phase2-cdp/recorder.template.html` | 面向普通员工的极简大按钮中文引导页模板 |
| `phase2-cdp/launcher/` | Windows 原生启动器模板（`start_recorder.bat`、`launch.ps1`、`url_config.txt`） |
| `phase1-har/` | 备用 HAR 适配器、控制台补采片段与离线单文件模板 |
| `build.mjs` | 一键构建两套分发产物，自动处理 `.bat` ASCII+CRLF 与 `.ps1`/`.txt` UTF-8 BOM+CRLF |
| `tests/test_capture.mjs` | 核心脱敏、过滤、编译与 HAR 适配自动化测试 |
| `tests/test_cdp_recorder.mjs` | CDP 录制引擎单测 + 真实 Chrome/Edge 端到端脱敏防泄密验证 |

## 开发机构建与测试

```powershell
node capture/build.mjs
node capture/tests/test_capture.mjs
node capture/tests/test_cdp_recorder.mjs
```
