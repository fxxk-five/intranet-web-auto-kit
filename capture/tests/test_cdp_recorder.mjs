import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const CdpRecorder = require('../phase2-cdp/cdp_recorder.js');

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const distPkgDir = path.join(root, 'dist', 'intranet-recorder');

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

// 解析 STORE 模式 ZIP 的所有文件（零依赖）
function unzipStoreEntries(buf) {
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const files = new Map();
  let offset = 0;
  while (offset + 30 <= buf.length) {
    const sig = view.getUint32(offset, true);
    if (sig !== 0x04034b50) break;
    const comp = view.getUint16(offset + 8, true);
    assert.equal(comp, 0, 'ZIP should use STORE mode');
    const compSize = view.getUint32(offset + 18, true);
    const nameLen = view.getUint16(offset + 26, true);
    const extraLen = view.getUint16(offset + 28, true);
    const nameStart = offset + 30;
    const dataStart = nameStart + nameLen + extraLen;
    const name = buf.subarray(nameStart, nameStart + nameLen).toString('utf8');
    const data = buf.subarray(dataStart, dataStart + compSize).toString('utf8');
    files.set(name, data);
    offset = dataStart + compSize;
  }
  return files;
}

function findLocalBrowser() {
  const candidates = [
    process.env['ProgramFiles(x86)'] && path.join(process.env['ProgramFiles(x86)'], 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
    process.env.ProgramFiles && path.join(process.env.ProgramFiles, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
    process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
    process.env.ProgramFiles && path.join(process.env.ProgramFiles, 'Google', 'Chrome', 'Application', 'chrome.exe'),
    process.env['ProgramFiles(x86)'] && path.join(process.env['ProgramFiles(x86)'], 'Google', 'Chrome', 'Application', 'chrome.exe'),
    process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'Google', 'Chrome', 'Application', 'chrome.exe'),
  ].filter(Boolean);
  return candidates.find((p) => fs.existsSync(p)) || null;
}

// ============================================================
// 1. 单元测试：URL 规范化、多行 Set-Cookie 拆分、产物编码完整性
// ============================================================
function runUnitTests() {
  assert.equal(CdpRecorder.normalizeUserUrl('10.1.2.3:8080/login'), 'http://10.1.2.3:8080/login');
  assert.equal(CdpRecorder.normalizeUserUrl('https://oa.local/app'), 'https://oa.local/app');
  assert.equal(CdpRecorder.normalizeUserUrl('   '), '');

  const hdrs = CdpRecorder.headersObjToArray({
    'Content-Type': 'application/json',
    'set-cookie': 'JSESSIONID=AAA; Path=/\nFSSBBIl1UgzbN7N80S=BBB; Path=/',
  });
  const setCookies = hdrs.filter((h) => h.name.toLowerCase() === 'set-cookie');
  assert.equal(setCookies.length, 2, 'multi-line set-cookie must split into separate headers');

  // 检查构建产物完整性与 Windows 编码要求
  const batPath = path.join(distPkgDir, '点我开始录制.bat');
  const cfgPath = path.join(distPkgDir, '网址配置.txt');
  const ps1Path = path.join(distPkgDir, '_internal', 'launch.ps1');
  const htmlPath = path.join(distPkgDir, '_internal', 'recorder.html');

  for (const p of [batPath, cfgPath, ps1Path, htmlPath]) {
    assert.ok(fs.existsSync(p), `Missing dist file: ${p}`);
  }

  const batBytes = fs.readFileSync(batPath);
  for (const b of batBytes) {
    assert.ok(b <= 0x7f, '点我开始录制.bat must stay pure ASCII to avoid Windows CMD codepage bugs');
  }
  assert.ok(batBytes.toString('ascii').includes('\r\n'), '.bat must use CRLF');

  const ps1Bytes = fs.readFileSync(ps1Path);
  assert.equal(ps1Bytes[0], 0xef, 'launch.ps1 must have UTF-8 BOM for PowerShell 5.1');
  assert.equal(ps1Bytes[1], 0xbb);
  assert.equal(ps1Bytes[2], 0xbf);

  const cfgBytes = fs.readFileSync(cfgPath);
  assert.equal(cfgBytes[0], 0xef, '网址配置.txt must have UTF-8 BOM for Windows Notepad');
  assert.equal(cfgBytes[1], 0xbb);
  assert.equal(cfgBytes[2], 0xbf);

  const recHtml = fs.readFileSync(htmlPath, 'utf8');
  assert.ok(!recHtml.includes('<!--__INLINED_CORE_SCRIPTS__-->'), 'core scripts must be inlined');
  assert.ok(!recHtml.includes('/*__PAGE_HELPER_JSON__*/""'), 'page helper must be inlined');
  console.log('[PASS] Unit & dist encoding checks');
}

// ============================================================
// 2. 端到端测试：真实浏览器 + 模拟内网服务器 + 页内悬浮按钮完成录制并脱敏下载
// ============================================================
function createMockIntranetServer() {
  const server = http.createServer((req, res) => {
    const urlObj = new URL(req.url, 'http://127.0.0.1');
    const p = urlObj.pathname;

    if (p === '/cas/login') {
      res.writeHead(302, {
        Location: '/app/main?ticket=ST-99887766-cas-secret',
        'Set-Cookie': [
          'JSESSIONID=SESS_SECRET_999; Path=/; HttpOnly',
          'FSSBBIl1UgzbN7N80S=WAF_SECRET_888; Path=/',
        ],
      });
      res.end('');
      return;
    }

    if (p === '/app/main') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(`<!doctype html>
<html>
<head>
  <meta charset="utf-8">
  <title>模拟内网工单系统</title>
  <script src="/static/jquery-3.6.0.min.js"></script>
  <script src="/app/js/order_biz.js"></script>
</head>
<body>
  <h2>运单签收管理</h2>
  <form id="queryForm" onsubmit="return false;">
    <input id="pwdInput" name="password" type="password" value="">
    <input id="waybillInput" name="waybillNo" type="text" value="">
    <button id="queryBtn" type="button" onclick="window.runBizQuery()">查询运单</button>
  </form>
  <div id="resultBox"></div>
  <iframe id="detailFrame" src="/app/sub_frame" width="400" height="120"></iframe>
  <script>
    var currentUser = "张三丰";
    var watermark = "710012345678_2026-11-26";
  </script>
</body>
</html>`);
      return;
    }

    if (p === '/app/sub_frame') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(`<!doctype html>
<html>
<body>
  <div id="subInfo">收件人：张三丰 手机：13812345678 身份证：110101199003071234</div>
  <button id="subConfirmBtn">确认签收</button>
</body>
</html>`);
      return;
    }

    if (p === '/static/jquery-3.6.0.min.js') {
      res.writeHead(200, { 'Content-Type': 'application/javascript; charset=utf-8' });
      res.end('/*! jQuery JavaScript Library v3.6.0 */ window.jQuery = {};');
      return;
    }

    if (p === '/app/js/order_biz.js') {
      res.writeHead(200, { 'Content-Type': 'application/javascript; charset=utf-8' });
      res.end(`
window.runBizQuery = async function () {
  var wb = document.getElementById('waybillInput').value;
  var pwd = document.getElementById('pwdInput').value;
  var extra = document.getElementById('queryForm').dataset;
  var resp = await fetch('/app/api/queryOrder', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'XMLHttpRequest' },
    body: JSON.stringify({
      waybillNo: wb,
      password: pwd,
      receiverName: extra.receiverName,
      mobile: extra.mobile,
      idCard: extra.idCard
    })
  });
  var data = await resp.json();
  document.getElementById('resultBox').textContent = data.resCode + ':' + data.resMsg;
};
`);
      return;
    }

    if (p === '/app/api/queryOrder' && req.method === 'POST') {
      let body = '';
      req.on('data', (chunk) => { body += chunk; });
      req.on('end', () => {
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({
          resCode: 'A00001',
          resMsg: '查询成功',
          data: {
            waybillNo: 'YT9876543210123',
            receiverName: '张三丰',
            receiverPhone: '13812345678',
            receiverIdCard: '110101199003071234',
            address: '北京市朝阳区建国路88号现代城3号楼1201室',
            timestamp: 1764166000000,
          },
        }));
      });
      return;
    }

    res.writeHead(404);
    res.end('Not Found');
  });

  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({ server, port: addr.port });
    });
  });
}

// 轻量 CDP 驾驶客户端，仅用于测试脚本模拟点击
function createTestCdpDriver(wsUrl) {
  let idSeq = 1;
  const pending = new Map();
  const ws = new WebSocket(wsUrl);
  const ready = new Promise((res, rej) => {
    ws.onopen = res;
    ws.onerror = rej;
  });
  ws.onmessage = (ev) => {
    const msg = JSON.parse(String(ev.data));
    if (msg.id && pending.has(msg.id)) {
      const p = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) p.reject(new Error(msg.error.message));
      else p.resolve(msg.result || {});
    }
  };
  async function send(method, params = {}, sessionId) {
    await ready;
    const id = idSeq++;
    return new Promise((resolve, reject) => {
      pending.set(id, { resolve, reject });
      const msg = { id, method, params };
      if (sessionId) msg.sessionId = sessionId;
      ws.send(JSON.stringify(msg));
    });
  }
  return { send, close: () => ws.close() };
}

async function runE2eBrowserTest() {
  const browserExe = findLocalBrowser();
  if (!browserExe) {
    console.log('[SKIP] No local Edge/Chrome found for E2E CDP test');
    return;
  }

  const { server, port: mockPort } = await createMockIntranetServer();
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aipack-e2e-'));
  const profileDir = path.join(tmpRoot, 'profile');
  const downloadDir = path.join(tmpRoot, 'desktop_sim');
  fs.mkdirSync(profileDir, { recursive: true });
  fs.mkdirSync(downloadDir, { recursive: true });

  const cdpPort = 19300 + Math.floor(Math.random() * 400);
  const browserProc = spawn(browserExe, [
    '--headless=new',
    `--remote-debugging-port=${cdpPort}`,
    '--remote-allow-origins=*',
    `--user-data-dir=${profileDir}`,
    '--no-first-run',
    '--no-default-browser-check',
    'about:blank',
  ], { stdio: 'ignore' });

  let driver = null;
  try {
    let ver = null;
    for (let i = 0; i < 40; i++) {
      await sleep(250);
      try {
        const r = await fetch(`http://127.0.0.1:${cdpPort}/json/version`);
        if (r.ok) { ver = await r.json(); break; }
      } catch {}
    }
    assert.ok(ver && ver.webSocketDebuggerUrl, 'Browser CDP endpoint must come up');

    driver = createTestCdpDriver(ver.webSocketDebuggerUrl);

    const cfgObj = {
      wsUrl: ver.webSocketDebuggerUrl,
      defaultUrl: `http://127.0.0.1:${mockPort}/cas/login`,
      taskHint: '请登录后点查询运单',
      desktopDir: downloadDir,
    };
    const cfgB64 = Buffer.from(JSON.stringify(cfgObj), 'utf8').toString('base64url');
    const recorderUrl = pathToFileURL(path.join(distPkgDir, '_internal', 'recorder.html')).href + '#cfg=' + cfgB64;

    const { targetId: recTargetId } = await driver.send('Target.createTarget', { url: recorderUrl });
    const { sessionId: recSid } = await driver.send('Target.attachToTarget', { targetId: recTargetId, flatten: true });
    await driver.send('Runtime.enable', {}, recSid);

    // 等录制控制台真正连上 CDP 通道且开始按钮解锁
    let connected = false;
    for (let i = 0; i < 40; i++) {
      const r = await driver.send('Runtime.evaluate', {
        expression: 'Boolean(document.body.dataset.ready === "1" && !document.getElementById("startBtn").disabled)',
        returnByValue: true,
      }, recSid);
      if (r.result && r.result.value === true) { connected = true; break; }
      await sleep(200);
    }
    assert.ok(connected, 'recorder.html must connect to browser CDP via file:// WebSocket');

    // 模拟员工点击“点这里打开内网并开始录制”
    await driver.send('Runtime.evaluate', {
      expression: 'document.getElementById("startBtn").click();',
    }, recSid);

    // 等待内网页加载完成并跳转到 /app/main
    let appTargetId = null;
    for (let i = 0; i < 40; i++) {
      const { targetInfos } = await driver.send('Target.getTargets');
      const found = targetInfos.find((t) => t.type === 'page' && String(t.url || '').includes(`127.0.0.1:${mockPort}/app/main`));
      if (found) { appTargetId = found.targetId; break; }
      await sleep(200);
    }
    assert.ok(appTargetId, 'Intranet tab must navigate through CAS 302 redirect to /app/main');

    const { sessionId: appSid } = await driver.send('Target.attachToTarget', { targetId: appTargetId, flatten: true });
    await driver.send('Runtime.enable', {}, appSid);

    // 等待悬浮控制条和 iframe 均加载完成
    let barReady = false;
    for (let i = 0; i < 30; i++) {
      const r = await driver.send('Runtime.evaluate', {
        expression: 'Boolean(document.getElementById("__aipack_rec_host__") && document.getElementById("queryBtn") && document.getElementById("detailFrame").contentDocument && document.getElementById("detailFrame").contentDocument.getElementById("subConfirmBtn"))',
        returnByValue: true,
      }, appSid);
      if (r.result && r.result.value === true) { barReady = true; break; }
      await sleep(200);
    }
    assert.ok(barReady, 'Floating control bar and same-origin iframe must be ready on intranet page');

    // 模拟普通员工填密码、填运单号、点查询按钮
    await driver.send('Runtime.evaluate', {
      expression: `
        var form = document.getElementById('queryForm');
        form.dataset.receiverName = '张三丰';
        form.dataset.mobile = '13812345678';
        form.dataset.idCard = '110101199003071234';
        var pwd = document.getElementById('pwdInput');
        pwd.value = 'SuperSecret99';
        pwd.dispatchEvent(new Event('change', { bubbles: true }));
        var wb = document.getElementById('waybillInput');
        wb.value = 'YT9876543210123';
        wb.dispatchEvent(new Event('change', { bubbles: true }));
        document.getElementById('queryBtn').click();
      `,
    }, appSid);

    // 等业务接口响应渲染完成
    let queryDone = false;
    for (let i = 0; i < 25; i++) {
      const r = await driver.send('Runtime.evaluate', {
        expression: 'document.getElementById("resultBox").textContent',
        returnByValue: true,
      }, appSid);
      if (r.result && String(r.result.value || '').includes('A00001')) { queryDone = true; break; }
      await sleep(200);
    }
    assert.ok(queryDone, 'Mock intranet API query must complete');

    // 模拟员工直接点击内网页右下角的绿色悬浮按钮【✅ 我操作完了，点这里生成文件】
    await driver.send('Runtime.evaluate', {
      expression: 'document.getElementById("__aipack_rec_host__").shadowRoot.querySelector(".finish-btn").click();',
    }, appSid);

    // 等待脱敏 ZIP 自动落盘到模拟桌面目录
    let zipFile = null;
    for (let i = 0; i < 50; i++) {
      const entries = fs.readdirSync(downloadDir).filter((f) => f.endsWith('.zip'));
      if (entries.length > 0) {
        const full = path.join(downloadDir, entries[0]);
        if (fs.statSync(full).size > 200) {
          zipFile = full;
          break;
        }
      }
      await sleep(200);
    }
    if (!zipFile) {
      const diag = await driver.send('Runtime.evaluate', {
        expression: 'JSON.stringify({visible: ["viewStart","viewRecording","viewCompiling","viewDone","viewWarn","viewError"].filter(id=>!document.getElementById(id).classList.contains("hidden")), warn: document.getElementById("warnMsg").textContent, err: document.getElementById("errorMsg").textContent, recState: window.__AIPACK_RECORDER_APP__.getRecorder().getState(), last: window.__AIPACK_RECORDER_APP__.getLastResult() ? { ok: window.__AIPACK_RECORDER_APP__.getLastResult().ok, audit: window.__AIPACK_RECORDER_APP__.getLastResult().audit, fileName: window.__AIPACK_RECORDER_APP__.getLastResult().fileName } : null})',
        returnByValue: true,
      }, recSid);
      console.error('E2E DIAG:', diag.result && diag.result.value);
    }
    assert.ok(zipFile, 'Sanitized ZIP must automatically download to target Desktop folder');
    assert.ok(path.basename(zipFile).startsWith('发给技术_127.0.0.1_'), `Unexpected filename: ${path.basename(zipFile)}`);

    // 校验 ZIP 内部全部 5 件套与零明文残留
    const zipBuf = fs.readFileSync(zipFile);
    const entries = unzipStoreEntries(zipBuf);
    const keys = Array.from(entries.keys());
    const findKey = (suffix) => keys.find((k) => k.endsWith(suffix));

    const manifestKey = findKey('/00-MANIFEST.json');
    const apiKey = findKey('/01-API-CONTRACTS.json');
    const flowKey = findKey('/02-USER-FLOW.jsonl');
    const scriptIdxKey = findKey('/04-BIZ-SCRIPTS/_INDEX.json');
    assert.ok(manifestKey && apiKey && flowKey && scriptIdxKey, `Missing core pack files: ${keys.join(', ')}`);

    const manifest = JSON.parse(entries.get(manifestKey));
    assert.equal(manifest.capture_mode, 'cdp_oneclick');
    assert.equal(manifest.redaction_audit.passed, true, 'Hard gate must pass');
    assert.equal(manifest.redaction_audit.blocker_count, 0, 'Zero blockers required');
    assert.equal(manifest.auth_profile.cas_detected, true, 'CAS 302 redirect must be detected');
    assert.equal(manifest.waf_profile.ruishu_detected, true, 'Ruishu WAF cookie must be detected');
    assert.ok(manifest.stats.api_endpoints >= 1, 'At least 1 API endpoint must be clustered');
    assert.ok(manifest.stats.pages_kept >= 2, 'Top page + same-origin iframe must both be captured');
    assert.ok(manifest.stats.biz_scripts_kept >= 1, 'Business JS must be kept');

    const scriptIdx = JSON.parse(entries.get(scriptIdxKey));
    assert.ok(scriptIdx.kept.some((s) => s.original_path.includes('order_biz.js')), 'order_biz.js must be kept');
    assert.ok(!scriptIdx.kept.some((s) => s.original_path.includes('jquery')), 'jquery must NOT be kept in business scripts');
    assert.ok(!keys.some((k) => k.toLowerCase().includes('jquery')), 'jquery file must not exist in ZIP');

    const flowText = entries.get(flowKey);
    assert.ok(flowText.includes('"kind":"click"'), 'Click event must be recorded');
    assert.ok(flowText.includes('password(masked)'), 'Password input must record masked shape only');
    assert.ok(flowText.includes('"kind":"api_call"'), 'API call must be in user flow timeline');

    const pageKeys = keys.filter((k) => k.includes('/03-PAGES/') && k.endsWith('.slim.html'));
    assert.ok(pageKeys.length >= 2, 'Should keep both main page and sub_frame HTML');
    for (const pk of pageKeys) {
      assert.ok(!entries.get(pk).includes('__aipack_rec_host__'), 'Floating bar must NEVER pollute captured HTML');
    }

    // 终极防泄密断言：扫描 ZIP 内全部文本，确认零敏感明文残留
    const allText = Array.from(entries.values()).join('\n');
    const forbiddenSecrets = [
      'SuperSecret99',
      '13812345678',
      '110101199003071234',
      'SESS_SECRET_999',
      'WAF_SECRET_888',
      'ST-99887766-cas-secret',
      '710012345678',
      '张三丰',
      'YT9876543210123',
    ];
    for (const secret of forbiddenSecrets) {
      assert.ok(!allText.includes(secret), `LEAK DETECTED in exported ZIP: ${secret}`);
    }

    // 确认 13 位毫秒时间戳未被误脱敏
    assert.ok(entries.get(apiKey).includes('1764166000000'), '13-digit epoch timestamp should be preserved');

    console.log(`[PASS] Real browser E2E CDP capture -> ${path.basename(zipFile)} (${(zipBuf.length / 1024).toFixed(1)} KB, endpoints=${manifest.stats.api_endpoints}, pages=${manifest.stats.pages_kept}, scripts=${manifest.stats.biz_scripts_kept}, 0 leaks)`);
  } finally {
    if (driver) driver.close();
    browserProc.kill('SIGKILL');
    server.close();
    await sleep(500);
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
}

runUnitTests();
await runE2eBrowserTest();
console.log('ALL CDP RECORDER TESTS PASSED!');
