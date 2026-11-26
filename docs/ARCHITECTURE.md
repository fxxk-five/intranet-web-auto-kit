# 通用内网 Web 自动化平台架构规范（`intranet-web-auto-kit`）

本文档定义本仓库的总体技术架构、标准采集包契约（`ai-pack/1.0`）、5 层纵深脱敏规范，以及 M1 -> M2 -> M3 渐进演进边界。

---

## 一、核心设计原则

1. **通用与专用彻底解耦**：本仓库不含任何特定企业的内网 IP、业务路径、真实工号或专用工作流；所有通用采集与执行底座面向任意同源 Web 系统（包括老旧 JSP/Java 表单、SPA JSON 接口、CAS 单点登录、嵌套同源 iframe 以及瑞数等前端 WAF 环境）。
2. **零外部依赖、零编译链**：全程采用纯原生 ES2018+ JavaScript 与 Node.js 18+ 内置模块，无 npm 依赖树、无原生 `.exe` 编译门槛，在气隙内网 Win10/Win11 的 Edge 与 Chrome 中可直接审计、免杀运行。
3. **安全默认闭环**：
   - 采集端：5 层脱敏 + 导出前独立硬门禁（检测到任意高危明文残留即阻断导出）。
   - 执行端：传输层物理区分 `read` 与 `write`，演练模式（`dryRun`）默认开启且在发包前硬短路拦截所有写入接口。
4. **反过度设计红线**：不做持续录屏（filmstrip）与明文截图、不做自造 JSON/YAML 流程 DSL、不在录制端开启 `Debugger.enable` 触碰反调试、不在浏览器扩展中把长任务状态存进 MV3 Service Worker 内存或共享 `localStorage`。

---

## 二、标准采集包契约（`ai-pack/1.0`，M1 已实现）

总包体积目标 **≤ 1.5 MB**，L1 入口三文件合计 ≤ 320 KB，便于单次大模型上下文完整消费：

```text
ai-pack-<host>-<YYYYMMDD-HHMM>/
├── 00-MANIFEST.json          # L1：站点/前缀/认证与WAF特征/iframe拓扑/缺失声明(防幻觉)/脱敏审计报告
├── 01-API-CONTRACTS.json     # L1：按 (method, normalized_path) 聚类的接口契约，每接口留 <=3 条差异样本与全量键名并集
├── 02-USER-FLOW.jsonl        # L1：页面跳转/点击/输入形状(无原值)/弹窗/接口调用时间线
├── 03-PAGES/*.slim.html      # L2：按路径去重并语义瘦身脱敏的页面 HTML（含同源 iframe）
└── 04-BIZ-SCRIPTS/           # L2：剥离三方库后的业务 JS 源码与 _INDEX.json 过滤清单
```

### 5 层纵深脱敏流水线（`capture/core/redactor.js`）
1. **双向 Header 与 URL 清洗**：`Cookie`/`Set-Cookie` 保留键名销毁值（辅助识别认证/WAF 形态）；`Location` 与 Query 清洗 `ticket`、`jsessionid`、`token` 等。
2. **全正文格式解析**：覆盖 `application/json`、`application/x-www-form-urlencoded`（先 `decodeURIComponent`，且递归解析表单值内嵌的二级 JSON 字符串）与 `multipart/form-data`（剥离二进制）。
3. **语义保真确定性占位符**：同会话内同一真实值映射为一致编号（`<PERSON_1>`、`<STAFFID_1>`、`<WAYBILL_1>`、`130****0001`、`<ADDR_1>`），配合白名单排除技术字段名误杀。
4. **自由文本兜底与时间戳保护**：覆盖 JWT、Bearer/Basic、18 位身份证、11 位手机号、混合字母单号、中文用户信息与详址、内联 `<script>` 防泄密水印与本地路径；显式保护 13 位毫秒时间戳（`1[6-9]\d{11}`）。
5. **导出前独立硬门禁（Hard Gate）**：独立二次扫描全部输出文件，阻断高危明文残留并提供一键强力抹除复检。

---

## 三、后续规划概览（M2 与 M3）

### M2：通用执行底座与插件契约（`runtime/`）
- **Core Runtime**：
  - `transport.js`：递归 3 层借用匹配同源 iframe 的 `XMLHttpRequest`（自动透传 WAF Hook），支持 `form`/`json`/`GET query`/自定义请求头与统一会话失效检测。
  - `engine.js`：`ctx.http.read` / `ctx.http.write` 物理分离（`dryRun` 硬拦截写入）+ `eachItem` / `eachBatch` 批处理原语。
  - `checkpoint.js`：独立 IndexedDB 断点续传 + `IN_FLIGHT` 两阶段防重提交（崩溃窗口内记录标 `UNCERTAIN` 绝不盲目重发）+ `beforeunload` 防误关。
  - `utils.js`：支持单列 ID、多列 CSV（`UTF-8` 失败自动降级 `GB18030` 兼容 Windows Excel）与无输入拉取三种模式，Schema 驱动 CSV 导出。
  - `panel_shell.js`：Shadow DOM 悬浮壳层，按 Recipe Schema 自动渲染表单、阶段开关、KPI 与结果表。
- **Recipe Contract**：声明式元信息（`site`、`input`、`fields`、`stages`、`kpis`、`columns`）+ 代码优先 `async run(ctx)`，由 `build.mjs` 自动汇总所有 Recipe 的 `site.matches` 生成最小权限扩展清单，并保留工具栏 `activeTab + scripting` 点击兜底。
- **合规测试基座**：每个新 Recipe 自动挂载 6 项平台合规测试（Schema 合法性、演练零写入、会话失效停机、断点续传与防重提交、暂停中止、CSV 往返）。

### M3：通用离线 MV3 录制扩展（`capture/phase2-extension/`）
- 直接复用 M1 的 `capture/core/*`；由独立常驻 `recorder.html` 标签页持有 `chrome.debugger` 会话与 IndexedDB 缓冲（免疫 SW 30s 休眠），只启用 `Network.enable` + `Page.enable` + `Target.setAutoAttach(flatten:true)`（绝不启用 `Debugger.enable`），自动附着新弹窗 Tab，内存即脱敏零明文落盘；若目标机 GPO 禁用 debugger 则自动降级为 `MAIN` 世界轻量旁路采集模式。
- 与 M2 的日常运行扩展保持物理隔离，日常操作机绝不需要 `debugger` 权限。
