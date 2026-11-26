# 通用内网 Web 自动化平台架构规范（`intranet-web-auto-kit`）

本文档定义本仓库的总体技术架构、**面向普通员工的统一“双击工作台”交互范式**、标准采集包契约（`ai-pack/1.0`）以及 5 层纵深脱敏规范。

---

## 一、核心设计原则

1. **普通员工零门槛第一优先**：目标用户是内网普通业务员工（不了解 F12、浏览器扩展开发者模式、下载目录位置等概念）。无论**采集录制**还是**后续日常运行自动化程序**，统一采用**“双击桌面 `.bat` -> 弹出系统自带 Edge/Chrome 专属工作窗口 -> 页内超大中文按钮一键操作”**的极简交互。
2. **零外部依赖、零 `.exe`、防杀软误报**：
   - 全程纯原生 ES2018+ JavaScript + Windows 10/11 自带 PowerShell 5.1 / Edge / Chrome，无需 Node.js / Python / 未签名 `.exe`。
   - 脚本严格明文可读：绝不使用 Base64 混淆参数（`-EncodedCommand`）、绝不使用 `Invoke-Expression`、绝不读取用户日常浏览器的 `User Data` 目录（规避 EDR/杀软窃密误报）。
3. **通用与专用彻底解耦**：本仓库不含任何特定企业内网 IP、业务路径、真实工号或专用工作流；所有通用采集与执行底座面向任意同源 Web 系统（老旧 JSP/Java 表单、SPA JSON 接口、CAS 单点登录、嵌套同源 iframe 以及瑞数等前端 WAF）。
4. **安全默认闭环**：
   - 采集端：全程仅在隔离临时浏览器内存采集并执行 5 层脱敏 + 导出前独立硬门禁（阻断高危明文残留）；绝不开启 `Debugger.enable`（免疫反调试）；退出浏览器后自动删除临时配置目录，零明文落盘。
   - 执行端：传输层物理区分 `read` 与 `write`，演练模式（`dryRun`）默认开启且在发包前硬短路拦截所有写入接口。
5. **反过度设计红线**：不做持续录屏（filmstrip）与明文截图、不做自造 JSON/YAML 流程 DSL、不依赖新版 Chrome/Edge 已收紧的命令行 `--load-extension`。

---

## 二、统一“双击工作台”技术原理（采集与运行一致）

Chrome 137+ 与现代 Edge 已收紧命令行 `--load-extension`，但基于**独立隔离 `--user-data-dir`** 的本机回环 CDP 通道（`127.0.0.1` 随机空闲端口 + `--remote-allow-origins=*`）在 Win10/Win11 的全部 Edge 与 Chrome 版本中持续稳定可用，且不弹出令员工恐慌的黄色“正在调试浏览器”横幅：

```text
员工双击 .bat
   │
   ▼
launch.ps1（纯明文 PS 5.1）
   ├─ 1. 自动寻找本机 Microsoft Edge / Google Chrome
   ├─ 2. 分配 127.0.0.1 随机端口 + 创建 %TEMP% 一次性隔离目录（默认下载路径直接设为桌面）
   ├─ 3. 启动隔离浏览器窗口，并通过本地 CDP 打开控制页（file://.../recorder.html 或 runner.html）
   └─ 4. 等待录制/运行浏览器关闭 -> 彻底删除 %TEMP% 隔离目录（零 Cookie/历史/缓存残留）
```

### 采集端实现（已完成：`capture/phase2-cdp/` -> `capture/dist/intranet-recorder/`）
- **浏览器级 `Target.setAutoAttach(flatten: true, waitForDebuggerOnStart: false)`**：自动覆盖主标签页、新弹窗、多跳转和同源 iframe；绝不调用 `Debugger.enable`。
- **首跳零漏抓**：新建空白标签页并完成 `Network.enable`（含 `Network.setCacheDisabled(true)`）、`Page.enable`、`Runtime.enable` 与辅助脚本预注入后，再执行 `Page.navigate`，确保首跳 `302` CAS 登录与瑞数 `412` 挑战完整捕获。
- **页内可拖动大按钮悬浮条（`page_helper.js`）**：仅挂载于顶层 `http/https` 业务页的 Shadow DOM 中，员工无需理解“切换标签页”，操作完直接点页面右下角绿色 **【✅ 我操作完了】** 按钮即可触发自动快照（同源 iframe + 缓存业务 JS + WAF 特征，且自动剔除悬浮条自身 DOM）、5 层脱敏、硬门禁复检并直存脱敏 ZIP 到桌面。
- **只读被动交互记录**：点击/变更事件仅采集脱敏后的控件描述符与输入形状（如 `password(masked)`、`digits(len=13)`），绝不读取密码或输入框明文值，且绝不 Hook `XMLHttpRequest` / `fetch`。
- **兜底兼容**：保留 M1 单文件 `capture/dist/har2aipack.html`，供技术人员亲自远程操作或在完全禁止 `.bat`/PowerShell 的极严内网机使用。

---

## 三、标准采集包契约（`ai-pack/1.0`）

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
5. **导出前独立硬门禁（Hard Gate）**：独立二次扫描全部输出文件，阻断高危明文残留；一键录制模式若触发边界残留会自动强力抹除并复检，仍未通过则硬拦截禁止导出。

---

## 四、后续 M2 规划：通用执行底座与双交付形态（`runtime/`）

- **与采集端统一交付体验（主交付：双击工作台 `.bat`）**：
  - 开发者远程根据 `ai-pack.zip` 写出专用业务 Recipe 后，用 `build.mjs` 一键打成绿色文件夹发给内网员工。
  - 员工双击 **`点我启动自动助手.bat`** -> 弹出熟悉的专属 Edge/Chrome 窗口并自动打开内网 -> 登录后页面自动浮出超大号中文业务面板（选 Excel/CSV -> 演练核对 -> 一键执行 -> 结果直接保存到桌面）。
  - 底层复用同一套 CDP 启动器，通过 `Page.addScriptToEvaluateOnNewDocument` 注入同源执行内核与 Recipe（免手动装扩展、零开发者模式、完美兼容新版 Chrome/Edge）。
  - 同时保留生成标准 MV3 浏览器扩展包的构建目标，供偏好在日常浏览器常驻使用的员工选用。
- **Core Runtime 能力契约**：
  - `transport.js`：递归 3 层借用匹配同源 iframe 的 `XMLHttpRequest`（自动透传 WAF Hook），支持 `form`/`json`/`GET query`/自定义请求头与统一会话失效检测。
  - `engine.js`：`ctx.http.read` / `ctx.http.write` 物理分离（`dryRun` 硬拦截写入）+ `eachItem` / `eachBatch` 批处理原语。
  - `checkpoint.js`：独立 IndexedDB 断点续传 + `IN_FLIGHT` 两阶段防重提交（崩溃窗口内记录标 `UNCERTAIN` 绝不盲目重发）+ `beforeunload` 防误关。
  - `utils.js`：支持单列 ID、多列 CSV（`UTF-8` 失败自动降级 `GB18030` 兼容 Windows Excel）与无输入拉取三种模式，Schema 驱动 CSV 导出。
  - `panel_shell.js`：Shadow DOM 大字悬浮壳层，按 Recipe Schema 自动渲染表单、阶段开关、KPI 与结果表。
  - **合规测试基座**：每个新 Recipe 自动挂载 6 项平台合规测试（Schema 合法性、演练零写入、会话失效停机、断点续传与防重提交、暂停中止、CSV 往返）。
