// 内网页面与同源 iframe 补采片段（兼容 Win10/Win11 的 Edge 与 Chrome F12 控制台）
// 用途：补齐 HAR 中因 304 缓存缺失的业务 JS，以及嵌套 iframe 的运行态 HTML 和 WAF XHR Hook 检测。
(async function () {
  'use strict';
  var VENDOR_RE = /(jquery|bootstrap|vue|react|element|antd|echarts|lodash|moment|axios|layui|layer|select2|jbox|ztree|easyui|datatables|My97DatePicker|chunk-vendors|polyfill)/i;
  var documents = [];
  var scripts = [];
  var seenDocs = Object.create(null);
  var seenScripts = Object.create(null);
  var xhrHooked = false;
  var ruishuDetected = false;

  function checkWaf(win) {
    try {
      var fnStr = Function.prototype.toString.call(win.XMLHttpRequest.prototype.open);
      if (fnStr.indexOf('[native code]') === -1) xhrHooked = true;
    } catch (e) {}
    try {
      if (win.$_ts || (win.document && win.document.cookie && /FSSBB|NfBCSins/i.test(win.document.cookie))) {
        ruishuDetected = true;
      }
    } catch (e) {}
  }

  async function fetchScriptText(win, src) {
    try {
      var resp = await win.fetch(src, { credentials: 'include', cache: 'force-cache' });
      if (resp && resp.ok) return await resp.text();
    } catch (e) {}
    return '';
  }

  async function walkWindow(win, parentUrl, depth) {
    if (!win || depth > 3) return;
    var url = '';
    try { url = String(win.location.href || ''); } catch (e) { return; }
    if (!/^https?:\/\//i.test(url) || seenDocs[url]) return;
    seenDocs[url] = true;

    checkWaf(win);
    var doc = win.document;
    if (doc && doc.documentElement) {
      documents.push({
        url: url,
        parentUrl: parentUrl || null,
        isIframe: depth > 0,
        sameOrigin: true,
        html: doc.documentElement.outerHTML,
      });

      var scNodes = doc.querySelectorAll('script[src]');
      for (var i = 0; i < scNodes.length; i++) {
        var src = scNodes[i].src;
        if (!src || seenScripts[src]) continue;
        try {
          if (new URL(src).origin !== win.location.origin) continue;
        } catch (e) { continue; }
        if (VENDOR_RE.test(src)) continue;
        seenScripts[src] = true;
        var text = await fetchScriptText(win, src);
        if (text) {
          scripts.push({ url: src, parentUrl: url, content: text, inline: false });
        }
      }

      var frames = doc.querySelectorAll('iframe, frame');
      for (var f = 0; f < frames.length; f++) {
        try {
          if (frames[f].contentWindow) {
            await walkWindow(frames[f].contentWindow, url, depth + 1);
          }
        } catch (e) {}
      }
    }
  }

  console.log('[ai-pack 补采] 正在扫描顶层页面、同源 iframe 与缓存业务脚本...');
  await walkWindow(window, null, 0);

  var payload = {
    schema: 'ai-pack-dom-dump/1.0',
    capturedAt: new Date().toISOString(),
    topUrl: String(location.href || ''),
    wafHints: { xhrHooked: xhrHooked, ruishuDetected: ruishuDetected },
    documents: documents,
    scripts: scripts,
  };

  var host = (location.hostname || 'intranet').replace(/[^A-Za-z0-9.-]/g, '_');
  var d = new Date();
  var ts = '' + d.getFullYear() + String(d.getMonth() + 1).padStart(2, '0') + String(d.getDate()).padStart(2, '0') +
    '-' + String(d.getHours()).padStart(2, '0') + String(d.getMinutes()).padStart(2, '0');
  var blob = new Blob([JSON.stringify(payload)], { type: 'application/json;charset=utf-8' });
  var a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = 'dom_dump_' + host + '_' + ts + '.json';
  document.body.appendChild(a);
  a.click();
  setTimeout(function () { document.body.removeChild(a); URL.revokeObjectURL(a.href); }, 500);
  console.log('[ai-pack 补采] 完成！已下载 ' + a.download + '（页面/iframe: ' + documents.length + '，业务JS: ' + scripts.length + '，WAF-XHR-Hook: ' + xhrHooked + '）。请连同 HAR 拖入 har2aipack.html 脱敏打包。');
})();
