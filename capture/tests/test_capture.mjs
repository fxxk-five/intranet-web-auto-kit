import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);

const Redactor = require('../core/redactor.js');
const Filter = require('../core/filter.js');
const Slimmer = require('../core/html_slimmer.js');
const Zip = require('../core/zip_store.js');
const Compiler = require('../core/compiler.js');
const HarAdapter = require('../phase1-har/har_adapter.js');

const tests = [];
function test(name, fn) {
  tests.push({ name, fn });
}

// 1. x-www-form-urlencoded + 嵌套 JSON-in-form 深度脱敏 + 确定性映射 + 13 位时间戳保护
test('redactor 对 x-www-form-urlencoded 与嵌套 JSON 字段递归脱敏且保持同一单号确定性映射', () => {
  const r = Redactor.createSessionRedactor();
  const nestedItems = JSON.stringify([
    {
      waybillNo: '9800000000001',
      receiverName: '王测试',
      receiverAddr: '示例省示例市测试路88号',
      receiverFixTel: '13812345678',
      templateName: '标准模板A',
      bizProductName: '标准业务类型',
      bizOccurDate: 1795674015000,
    },
  ]);
  const form =
    'password=MySecret123&signPersonName=' +
    encodeURIComponent('李测试') +
    '&signPersonId=370102199001011234&templateName=STD_A&waybillNo=9800000000001&maillist=' +
    encodeURIComponent(nestedItems);

  const out = r.redactBody(form, 'application/x-www-form-urlencoded; charset=UTF-8');
  assert.equal(out.kind, 'form');
  assert.match(out.params.password, /^<CRED:len=\d+>$/);
  assert.match(out.params.signPersonName, /^<PERSON_\d+>$/);
  assert.match(out.params.signPersonId, /^<IDCARD_\d+:len=18>$/);
  assert.equal(out.params.templateName, 'STD_A', '白名单技术键名不应被误判为人名');

  const parsedNested = JSON.parse(out.params.maillist);
  assert.equal(parsedNested[0].waybillNo, out.params.waybillNo, '同一单号在整次会话内必须映射到同一占位符');
  assert.match(parsedNested[0].receiverName, /^<PERSON_\d+>$/);
  assert.match(parsedNested[0].receiverAddr, /^<ADDR_\d+:len=\d+>$/);
  assert.match(parsedNested[0].receiverFixTel, /^130\*{4}\d{4}$/);
  assert.equal(parsedNested[0].templateName, '标准模板A');
  assert.equal(parsedNested[0].bizProductName, '标准业务类型');
  assert.equal(parsedNested[0].bizOccurDate, 1795674015000, '13位毫秒时间戳不得被误打码为单号');
});

// 2. Cookie/Set-Cookie 保留键名销毁值，Location/URL 清洗 CAS ticket 与 jsessionid
test('redactor 清洗 Cookie/Set-Cookie 值但保留键名，并清洗 CAS ticket 与 jsessionid', () => {
  const r = Redactor.createSessionRedactor();
  const hdrs = r.redactHeaders([
    { name: 'Cookie', value: 'JSESSIONID=ABCDEF1234567890; FSSBBIl1UgzbN7N80S=long_waf_cookie_val' },
    { name: 'Set-Cookie', value: 'TGC=TGT-999999-secret; Path=/cas; HttpOnly' },
    { name: 'Location', value: 'https://intranet.example.local/portal/a;jsessionid=SESS999?ticket=ST-88888-abcdefg' },
  ]);
  assert.ok(hdrs[0].value.includes('JSESSIONID=<REDACTED:'));
  assert.ok(hdrs[0].value.includes('FSSBBIl1UgzbN7N80S=<REDACTED:'));
  assert.ok(!hdrs[0].value.includes('ABCDEF1234567890'));
  assert.ok(hdrs[1].value.startsWith('TGC=<REDACTED:'));
  assert.ok(!hdrs[1].value.includes('TGT-999999'));
  assert.ok(!hdrs[2].value.includes('ST-88888'));
  assert.ok(!hdrs[2].value.includes('SESS999'));
});

// 3. HTML 语义瘦身、长表/长下拉折叠、内联水印提取与人名/工号/地址/密码脱敏
test('html_slimmer 剥离噪声标签、折叠长表格与长下拉框并脱敏页面人名/工号/地址/密码', () => {
  const r = Redactor.createSessionRedactor();
  const rows = Array.from({ length: 10 }, (_, i) => `<tr><td>980000000000${i}</td></tr>`).join('');
  const opts = Array.from({ length: 35 }, (_, i) => `<option value="v${i}"${i === 25 ? ' selected' : ''}>选项${i}</option>`).join('');
  const html = `
    <html><head><style>.a{color:red}</style><script>function biz(){ var wm = '710000000004161_2026-11-26'; return $.ajax('/a'); }</script></head>
    <body>
      <input id="bizCode" type="hidden" value="BIZ01">
      <input id="pwd" type="password" value="SecretPass">
      <div id="userInfo">操作员: <input type="hidden">710000000004161&nbsp; 王测试</input></div>
      <div id="addr">示例省示例市示例区测试工业园测试路100号</div>
      <table><tbody>${rows}</tbody></table>
      <select id="sel">${opts}</select>
    </body></html>
  `;
  const inlines = Slimmer.extractInlineScripts(html);
  assert.equal(inlines.length, 1);

  const res = Slimmer.slimHtml(html, r, 80000);
  assert.ok(!res.html.includes('<script'));
  assert.ok(!res.html.includes('<style'));
  assert.ok(res.html.includes('value="BIZ01"'));
  assert.ok(!res.html.includes('SecretPass'));
  assert.ok(!res.html.includes('710000000004161'));
  assert.ok(!res.html.includes('王测试'));
  assert.ok(!res.html.includes('测试路100号'));
  assert.ok(res.html.includes('omitted 7 table rows'));
  assert.ok(res.html.includes('value="v25" selected'));
  assert.ok(res.html.includes('omitted'));
});

// 4. 三方库过滤 vs 业务 JS 保留
test('filter 精准剔除三方库与混淆 WAF 加载器，保留核心业务脚本', () => {
  assert.equal(Filter.classifyScript('https://intranet.example.local/static/jquery-1.9.1.min.js', '/* jQuery */').keep, false);
  assert.equal(Filter.classifyScript('https://intranet.example.local/static/select2/select2.js', 'var x=1;').keep, false);
  assert.equal(Filter.classifyScript('https://intranet.example.local/waf/abc123456789.js', 'window.$_ts={};$_ts.nsd=1;').keep, false);
  assert.equal(Filter.classifyScript('https://intranet.example.local/app/static/js/order/main.js', '$.ajax({url:"queryItem"})').keep, true);
});

// 5. 硬门禁拦截未脱敏泄漏 + 一键二次抹除
test('Hard Gate 拦截未脱敏手机号/JWT/密码，并在二次抹除后放行', () => {
  const dirty = new Map([
    ['01-API-CONTRACTS.json', '{"mobile":"13912345678","jwt":"eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abcDEF1234567890"}'],
  ]);
  const a1 = Redactor.auditFiles(dirty);
  assert.equal(a1.passed, false);
  assert.ok(a1.blockers.length >= 2);

  const a2 = Redactor.scrubBlockersInFiles(dirty);
  assert.equal(a2.passed, true);
  assert.equal(a2.blockers.length, 0);
});

// 6. 端到端 HAR + dom_dump 编译 5 件套 + 防截断 + 内联水印脱敏 + ZIP 打包 + 单文件构建校验
test('端到端 HAR + dom_dump 编译为标准 5 件套 ai-pack.zip 并通过安全门禁', () => {
  const hugeList = Array.from({ length: 12 }, (_, i) => ({
    waybillNo: '98000000001' + String(i).padStart(2, '0'),
    receiverMobile: '139000011' + String(i).padStart(2, '0'),
    nameCn: '王测试',
    operatorName: '王测试-710000000004161',
  }));
  const har = {
    log: {
      pages: [{ startedDateTime: '2026-11-26T14:00:00.000Z' }],
      entries: [
        {
          startedDateTime: '2026-11-26T14:00:01.000Z',
          _resourceType: 'xhr',
          request: {
            method: 'POST',
            url: 'https://intranet.example.local/app/api/order/query?X9k2mPq7=0UH726qlqWWLw6_KHwy1uzbapxnsueW',
            headers: [
              { name: 'Content-Type', value: 'application/x-www-form-urlencoded; charset=UTF-8' },
              { name: 'X-Requested-With', value: 'XMLHttpRequest' },
              { name: 'Cookie', value: 'JSESSIONID=SECRET_SESS_001; FSSBBIl1UgzbN7N80S=SECRET_WAF' },
              { name: 'Referer', value: 'https://intranet.example.local/app/order/main' },
            ],
            postData: {
              mimeType: 'application/x-www-form-urlencoded',
              text: 'waybillNo=9800000000101&deptCode=D01&operatorName=' + encodeURIComponent('王测试-710000000004161'),
            },
          },
          response: {
            status: 200,
            headers: [{ name: 'Content-Type', value: 'application/json;charset=UTF-8' }],
            content: {
              mimeType: 'application/json',
              text: JSON.stringify({ resCode: 'A00001', detail: hugeList }),
            },
          },
        },
        {
          startedDateTime: '2026-11-26T14:00:02.000Z',
          _resourceType: 'script',
          request: { method: 'GET', url: 'https://intranet.example.local/static/jquery.min.js', headers: [] },
          response: { status: 200, headers: [], content: { mimeType: 'application/javascript', text: '/*! jQuery JavaScript Library */' } },
        },
      ],
    },
  };
  const domDump = {
    schema: 'ai-pack-dom-dump/1.0',
    wafHints: { xhrHooked: true, ruishuDetected: true },
    documents: [
      {
        url: 'https://intranet.example.local/app/order/main',
        parentUrl: 'https://intranet.example.local/portal/index',
        isIframe: true,
        sameOrigin: true,
        html: '<html><body><script>var watermark = { text: "710000000004161_2026-11-26" };</script><input id="deptCode" type="hidden" value="D01"><div id="userInfo">操作员: 710000000004161 王测试</div></body></html>',
      },
    ],
    scripts: [
      {
        url: 'https://intranet.example.local/app/static/js/order/main.js',
        parentUrl: 'https://intranet.example.local/app/order/main',
        content: 'function scan(){ $.ajax({url:ctx+"/api/order/query"}); }',
        inline: false,
      },
    ],
  };

  const norm = HarAdapter.parseHarToNormalized(har, [domDump]);
  const res = Compiler.compileAiPack(norm);

  assert.equal(res.audit.passed, true, '门禁必须通过: ' + JSON.stringify(res.audit.blockers));
  assert.equal(res.manifest.waf_profile.ruishu_detected, true);
  assert.equal(res.manifest.waf_profile.xhr_hooked, true);
  assert.equal(res.manifest.stats.api_endpoints, 1);
  assert.equal(res.manifest.stats.biz_scripts_kept, 2); // 1 外部业务 JS + 1 提取的内联水印脚本（已脱敏）
  assert.equal(res.manifest.stats.scripts_filtered_out, 1);
  assert.equal(res.manifest.stats.pages_kept, 1);

  const contracts = JSON.parse(res.files.get('01-API-CONTRACTS.json'));
  const detailArr = contracts[0].samples[0].response_body.detail;
  assert.equal(detailArr.length, 3, '长数组应裁剪为前2条+omitted哨兵');
  assert.equal(detailArr[2].__omitted_items__, 10);

  // 验证全部输出文件不含任何明文泄漏（含内联脚本中的水印工号）
  for (const [k, v] of res.files.entries()) {
    assert.ok(!String(v).includes('SECRET_SESS_001'), k + ' 不应含 Cookie 值');
    assert.ok(!String(v).includes('王测试'), k + ' 不应含真实人名');
    assert.ok(!String(v).includes('710000000004161'), k + ' 不应含真实工号');
    assert.ok(!String(v).includes('13900001100'), k + ' 不应含真实手机号');
  }

  // 验证 ZIP 二进制头与结构
  const zipBytes = Zip.buildZip(res.files, 'ai-pack-test');
  assert.equal(zipBytes[0], 0x50); // 'P'
  assert.equal(zipBytes[1], 0x4b); // 'K'
  assert.equal(zipBytes[2], 0x03);
  assert.equal(zipBytes[3], 0x04);

  // 验证构建后的单文件 har2aipack.html 完整内联无占位符残留
  const distHtml = path.join(__dirname, '..', 'dist', 'har2aipack.html');
  assert.ok(fs.existsSync(distHtml), 'dist/har2aipack.html 应已构建');
  const htmlText = fs.readFileSync(distHtml, 'utf8');
  assert.ok(!htmlText.includes('__INLINED_CORE_SCRIPTS__'));
  assert.ok(!htmlText.includes('__DOM_SNAP_SNIPPET_JSON__'));
  assert.ok(htmlText.includes('AiPackRedactor'));
  assert.ok(htmlText.includes('AiPackZip'));
});

let passed = 0;
for (const t of tests) {
  try {
    await t.fn();
    passed++;
    console.log(`PASS  ${t.name}`);
  } catch (err) {
    console.error(`FAIL  ${t.name}`);
    console.error(err);
    process.exitCode = 1;
  }
}
console.log(`\nSummary: ${passed}/${tests.length} tests passed.`);
