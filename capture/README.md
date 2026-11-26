# 通用内网采集与离线脱敏工具箱（M1：`capture/`）

面向 **Windows 10 / Windows 11 + Edge / Chrome** 全兼容的零安装离线探测方案：直接把单文件 `dist/har2aipack.html` 拷入内网双击即可，无需编译和安装任何依赖。

## 文件说明

| 文件 | 用途 |
|---|---|
| `dist/har2aipack.html` | **唯一需要拷进内网的单文件工具**（~90 KB 纯离线 HTML+JS，Win10/Win11 的 Edge 或 Chrome 双击即开） |
| `core/redactor.js` | 5 层纵深脱敏引擎与导出前硬门禁（后续 M3 录制扩展直接复用） |
| `core/filter.js` | 静态噪音与三方 JS 库指纹过滤 |
| `core/html_slimmer.js` | 页面 HTML 语义瘦身与长表/长下拉框折叠 |
| `core/compiler.js` | 统一标准包编译器，生成 5 件套 `ai-pack`（总包 ≤ 1.5 MB） |
| `core/zip_store.js` | 零依赖纯 JS 标准 ZIP 打包器（UTF-8 文件名 + CRC32） |
| `phase1-har/har_adapter.js` | Chrome/Edge HAR 1.2 与 `dom_dump.json` 合并适配器 |
| `phase1-har/dom_snap_snippet.js` | 跨 Edge/Chrome 控制台补采片段（递归抓顶层 + 同源 iframe DOM 与 304 缓存业务 JS，并检测 WAF XHR Hook） |
| `build.mjs` | 将上述模块拼装成单文件 `dist/har2aipack.html` |
| `tests/test_capture.mjs` | 零依赖 Node.js 自动化测试套件 |

## 开发机构建与测试

```powershell
node capture/build.mjs
node capture/tests/test_capture.mjs
```
