(function (root, factory) {
  'use strict';
  var api = factory(
    typeof module !== 'undefined' && module.exports ? require('../core/filter.js') : root.AiPackFilter
  );
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.AiPackHarAdapter = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function (Filter) {
  'use strict';

  function decodeBase64ToUtf8(b64) {
    try {
      if (typeof Buffer !== 'undefined') {
        return Buffer.from(b64, 'base64').toString('utf8');
      }
      var bin = atob(b64);
      var bytes = new Uint8Array(bin.length);
      for (var i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      return new TextDecoder('utf-8', { fatal: false }).decode(bytes);
    } catch (e) {
      return '';
    }
  }

  function getHeader(list, lowName) {
    if (!Array.isArray(list)) return '';
    for (var i = 0; i < list.length; i++) {
      if (String(list[i].name || '').toLowerCase() === lowName) {
        return String(list[i].value || '');
      }
    }
    return '';
  }

  function decodeHarContent(contentObj) {
    if (!contentObj || !contentObj.text) return '';
    if (contentObj.encoding === 'base64') {
      var mime = String(contentObj.mimeType || '').toLowerCase();
      if (/^(image|font|audio|video)\/|octet-stream|pdf|zip/.test(mime)) return '';
      return decodeBase64ToUtf8(contentObj.text);
    }
    return String(contentObj.text);
  }

  function parseHarToNormalized(harObj, domDumps) {
    var entries = (harObj && harObj.log && Array.isArray(harObj.log.entries)) ? harObj.log.entries : [];
    var requests = [];
    var documents = [];
    var scripts = [];
    var missing = [];
    var wafHints = { ruishuDetected: false, xhrHooked: false };

    var t0 = entries.length && entries[0].startedDateTime
      ? Date.parse(entries[0].startedDateTime) || 0
      : 0;

    for (var i = 0; i < entries.length; i++) {
      var e = entries[i];
      if (!e || !e.request || !e.response) continue;
      var req = e.request;
      var resp = e.response;
      var url = String(req.url || '');
      if (!/^https?:\/\//i.test(url)) continue;

      var reqHeaders = Array.isArray(req.headers) ? req.headers : [];
      var respHeaders = Array.isArray(resp.headers) ? resp.headers : [];
      var resourceType = String(e._resourceType || '').toLowerCase();
      var respContent = resp.content || {};
      var respMime = String(respContent.mimeType || getHeader(respHeaders, 'content-type') || '');
      var reqPost = req.postData || {};
      var reqMime = String(reqPost.mimeType || getHeader(reqHeaders, 'content-type') || '');
      var reqBody = reqPost.text || '';
      if (!reqBody && Array.isArray(reqPost.params) && reqPost.params.length > 0) {
        reqBody = reqPost.params
          .map(function (p) { return encodeURIComponent(p.name || '') + '=' + encodeURIComponent(p.value || ''); })
          .join('&');
      }
      var respBody = decodeHarContent(respContent);
      var status = Number(resp.status || 0);
      var tsMs = e.startedDateTime ? Math.max(0, (Date.parse(e.startedDateTime) || t0) - t0) : i * 10;
      var referer = getHeader(reqHeaders, 'referer');

      requests.push({
        id: 'req_' + (i + 1),
        tsMs: tsMs,
        method: String(req.method || 'GET').toUpperCase(),
        url: url,
        resourceType: resourceType,
        reqHeaders: reqHeaders,
        reqMimeType: reqMime,
        reqBody: reqBody,
        status: status,
        respHeaders: respHeaders,
        respMimeType: respMime,
        respBody: respBody,
        frameUrl: referer,
      });

      var lowMime = respMime.toLowerCase();
      var cleanPath = Filter.stripQuery(url);

      // 收集 HTML 文档
      if ((resourceType === 'document' || lowMime.indexOf('text/html') !== -1) && status >= 200 && status < 300) {
        if (respBody.trim()) {
          documents.push({
            url: url,
            parentUrl: referer && Filter.pathnameOf(referer) !== Filter.pathnameOf(url) ? referer : null,
            isIframe: !!(referer && Filter.pathnameOf(referer) !== Filter.pathnameOf(url)),
            sameOrigin: true,
            html: respBody,
            source: 'har',
          });
        } else {
          missing.push({ kind: 'har_empty_html', url: Filter.pathnameOf(url), reason: 'HAR 中该 HTML 正文为空（建议配合 dom_snap_snippet 补采）' });
        }
      }

      // 收集 JS 脚本
      if (resourceType === 'script' || lowMime.indexOf('javascript') !== -1 || /\.js$/i.test(cleanPath)) {
        if (respBody.trim()) {
          scripts.push({
            url: url,
            parentUrl: referer || '',
            content: respBody,
            inline: false,
            source: 'har',
          });
        } else if (status === 304 || status === 200) {
          var cls = Filter.classifyScript(url, '/* empty */');
          if (cls.keep) {
            missing.push({
              kind: 'har_empty_script',
              url: Filter.pathnameOf(url),
              reason: 'HTTP ' + status + ' 命中缓存导致 HAR 中 JS 正文为空（请勾选停用缓存或用 dom_snap_snippet 补采）',
            });
          }
        }
      }
    }

    // 合并可选的一个或多个 dom_dump.json（补齐同源 iframe HTML、强缓存业务 JS 及 WAF XHR Hook 检测）
    var dumps = Array.isArray(domDumps) ? domDumps : (domDumps ? [domDumps] : []);
    for (var d = 0; d < dumps.length; d++) {
      var dump = dumps[d];
      if (!dump || typeof dump !== 'object') continue;
      if (dump.wafHints) {
        if (dump.wafHints.xhrHooked) wafHints.xhrHooked = true;
        if (dump.wafHints.ruishuDetected) wafHints.ruishuDetected = true;
      }
      if (Array.isArray(dump.documents)) {
        dump.documents.forEach(function (doc) {
          if (doc && doc.url && doc.html) {
            documents.push({
              url: doc.url,
              parentUrl: doc.parentUrl || null,
              isIframe: !!doc.isIframe,
              sameOrigin: doc.sameOrigin !== false,
              html: doc.html,
              source: 'dom_dump',
            });
          }
        });
      }
      if (Array.isArray(dump.scripts)) {
        dump.scripts.forEach(function (sc) {
          if (sc && sc.url && sc.content) {
            scripts.push({
              url: sc.url,
              parentUrl: sc.parentUrl || '',
              content: sc.content,
              inline: !!sc.inline,
              source: 'dom_dump',
            });
          }
        });
      }
    }

    return {
      captureMode: dumps.length > 0 ? 'har+dom_dump' : 'har',
      capturedAt: (harObj && harObj.log && harObj.log.pages && harObj.log.pages[0] && harObj.log.pages[0].startedDateTime) || new Date().toISOString(),
      requests: requests,
      documents: documents,
      scripts: scripts,
      events: [],
      missing: missing,
      wafHints: wafHints,
    };
  }

  return {
    parseHarToNormalized: parseHarToNormalized,
  };
});
