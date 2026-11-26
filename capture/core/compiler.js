(function (root, factory) {
  'use strict';
  var api = factory(
    typeof module !== 'undefined' && module.exports ? require('./redactor.js') : root.AiPackRedactor,
    typeof module !== 'undefined' && module.exports ? require('./filter.js') : root.AiPackFilter,
    typeof module !== 'undefined' && module.exports ? require('./html_slimmer.js') : root.AiPackHtmlSlimmer
  );
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.AiPackCompiler = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function (Redactor, Filter, Slimmer) {
  'use strict';

  var NOISE_HEADERS = {
    'user-agent': 1, 'accept-language': 1, 'accept-encoding': 1, 'connection': 1,
    'sec-ch-ua': 1, 'sec-ch-ua-mobile': 1, 'sec-ch-ua-platform': 1, 'sec-fetch-dest': 1,
    'sec-fetch-mode': 1, 'sec-fetch-site': 1, 'sec-fetch-user': 1, 'upgrade-insecure-requests': 1,
    'pragma': 1, 'cache-control': 1, 'content-length': 1, 'host': 1, 'origin': 1, 'dnt': 1,
    'priority': 1, 'date': 1, 'server': 1, 'etag': 1, 'last-modified': 1, 'expires': 1,
    'vary': 1, 'transfer-encoding': 1, 'keep-alive': 1, 'x-powered-by': 1,
  };

  function slugify(str, maxLen) {
    var s = String(str || 'item')
      .replace(/^https?:\/\/[^/]+/i, '')
      .replace(/[?#].*$/, '')
      .replace(/[^A-Za-z0-9._-]+/g, '_')
      .replace(/^_+|_+$/g, '');
    if (!s) s = 'index';
    if (s.length > (maxLen || 72)) {
      s = s.slice(s.length - (maxLen || 72));
    }
    return s;
  }

  function truncateString(str, headLen, tailLen) {
    var s = String(str == null ? '' : str);
    var h = headLen || 1500;
    var t = tailLen || 200;
    if (s.length <= h + t + 60) return s;
    return s.slice(0, h) + '...<TRUNCATED:total=' + s.length + ' chars>...' + s.slice(s.length - t);
  }

  function shapeSig(val) {
    if (val === null || val === undefined) return 'null';
    if (typeof val !== 'object') return typeof val;
    if (Array.isArray(val)) return 'arr:' + (val.length ? shapeSig(val[0]) : 'empty');
    return Object.keys(val).sort().slice(0, 12).join(',');
  }

  function pruneValue(val, depth) {
    var d = depth || 0;
    if (val === null || val === undefined) return val;
    if (typeof val === 'string') return truncateString(val, 1500, 200);
    if (typeof val !== 'object') return val;
    if (d > 6) return '<MAX_DEPTH>';

    if (Array.isArray(val)) {
      if (val.length <= 3) {
        return val.map(function (x) { return pruneValue(x, d + 1); });
      }
      var kept = [pruneValue(val[0], d + 1), pruneValue(val[1], d + 1)];
      var baseSig = shapeSig(val[0]);
      var outlier = null;
      for (var i = 2; i < val.length; i++) {
        if (shapeSig(val[i]) !== baseSig) {
          outlier = val[i];
          break;
        }
      }
      if (outlier) kept.push(pruneValue(outlier, d + 1));
      kept.push({
        __omitted_items__: val.length - kept.length,
        __total_items__: val.length,
      });
      return kept;
    }

    var out = {};
    var keys = Object.keys(val);
    for (var k = 0; k < keys.length; k++) {
      out[keys[k]] = pruneValue(val[keys[k]], d + 1);
    }
    return out;
  }

  function pickHeaders(redactedHeaders) {
    var out = {};
    for (var i = 0; i < (redactedHeaders || []).length; i++) {
      var h = redactedHeaders[i];
      var low = String(h.name || '').toLowerCase();
      if (!low || NOISE_HEADERS[low]) continue;
      if (low === 'cookie' || low === 'set-cookie') continue; // Cookie 键名放进 manifest，不重复刷屏
      out[h.name] = h.value;
    }
    return out;
  }

  function extractQueryKeys(url) {
    var qIdx = String(url || '').indexOf('?');
    if (qIdx === -1) return [];
    var q = String(url).slice(qIdx + 1).split('#')[0];
    var keys = [];
    var seen = Object.create(null);
    q.split('&').forEach(function (pair) {
      if (!pair) return;
      var k = pair.split('=')[0];
      try { k = decodeURIComponent(k); } catch (e) {}
      if (k && !seen[k]) {
        seen[k] = true;
        keys.push(k);
      }
    });
    return keys;
  }

  function extractHeaderValue(headers, targetLower) {
    if (!Array.isArray(headers)) return '';
    for (var i = 0; i < headers.length; i++) {
      if (String(headers[i].name || '').toLowerCase() === targetLower) {
        return String(headers[i].value || '');
      }
    }
    return '';
  }

  function extractCookieNames(headers) {
    var names = [];
    var seen = Object.create(null);
    (headers || []).forEach(function (h) {
      var low = String(h.name || '').toLowerCase();
      if (low !== 'cookie' && low !== 'set-cookie') return;
      var val = String(h.value || '');
      var segs = low === 'set-cookie' ? [val.split(';')[0]] : val.split(';');
      segs.forEach(function (seg) {
        var eq = seg.indexOf('=');
        if (eq > 0) {
          var k = seg.slice(0, eq).trim();
          if (k && !seen[k]) {
            seen[k] = true;
            names.push(k);
          }
        }
      });
    });
    return names;
  }

  function detectBizOutcome(status, respParsed) {
    if (status >= 400 || status === 302) return 'http_' + status;
    if (respParsed && respParsed.kind === 'json' && respParsed.value && typeof respParsed.value === 'object' && !Array.isArray(respParsed.value)) {
      var v = respParsed.value;
      var code = v.resCode || v.code || v.resultCode || v.status || '';
      var msg = String(v.resMsg || v.resMess || v.errorMsg || v.message || '').slice(0, 24);
      var comment = typeof v.comment === 'string' ? v.comment.slice(0, 20) : '';
      return String(code) + '|' + comment + '|' + (code === 'B00001' || v.errorMsg ? 'err:' + msg : 'ok');
    }
    return 'http_' + status;
  }

  function pickDiverseSamples(samples, maxCount) {
    var limit = maxCount || 3;
    if (samples.length <= limit) return samples;

    var chosen = [];
    var usedIdx = Object.create(null);
    function add(idx) {
      if (idx < 0 || usedIdx[idx]) return;
      usedIdx[idx] = true;
      chosen.push(samples[idx]);
    }

    // 1. 典型成功样本
    var okIdx = samples.findIndex(function (s) {
      return s.status >= 200 && s.status < 300 && s._outcome.indexOf('err:') === -1;
    });
    add(okIdx !== -1 ? okIdx : 0);

    // 2. 差异最大的业务错误或不同分支样本
    var seenOutcomes = Object.create(null);
    if (chosen[0]) seenOutcomes[chosen[0]._outcome] = true;
    for (var i = 0; i < samples.length && chosen.length < limit; i++) {
      if (!usedIdx[i] && !seenOutcomes[samples[i]._outcome]) {
        seenOutcomes[samples[i]._outcome] = true;
        add(i);
      }
    }

    // 3. 若还有空位，补入请求/响应体最大的样本（通常为批量提交样本）
    if (chosen.length < limit) {
      var maxIdx = -1;
      var maxScore = -1;
      for (var j = 0; j < samples.length; j++) {
        if (usedIdx[j]) continue;
        if (samples[j]._sizeScore > maxScore) {
          maxScore = samples[j]._sizeScore;
          maxIdx = j;
        }
      }
      add(maxIdx);
    }

    return chosen;
  }

  function stripInternalSampleFields(sample) {
    return {
      status: sample.status,
      url: sample.url,
      request_headers: sample.request_headers,
      request_params: sample.request_params,
      request_body: sample.request_body,
      response_headers: sample.response_headers,
      response_body: sample.response_body,
    };
  }

  function scrubInlineScriptUserLiterals(code, redactor, isInline) {
    // 清理脚本内由服务端模板注入的个人信息字面量，不破坏正常代码逻辑
    var out = String(code || '').replace(
      /(\b(?:currentUser|userName|staffName|dlvPersonName|loginUser|operatorName|nameCn)\s*[:=]\s*["'])([^"']{2,40})(["'])/gi,
      function (_, p1, val, p3) {
        return p1 + redactor.maskPerson(val) + p3;
      }
    );
    // 内联 <script>（JSP/服务端渲染）常含页面防泄密水印（如 text: '7100xxx_2026-11-26'）或注入工号，仅清洗引号内的字面量
    if (isInline) {
      out = out.replace(/(["'])([^"'\r\n]{6,80})\1/g, function (full, q, inner) {
        if (/\d{11,16}/.test(inner) || /[\u4e00-\u9fa5]{2,4}-[\d*]{6,20}/.test(inner)) {
          var cleaned = inner
            .replace(/(\d{11,16})(_\d{4}-\d{2}-\d{2})/g, function (_, id, dt) {
              return redactor.maskStaffId(id) + dt;
            });
          cleaned = redactor.redactText(cleaned, 'inline_script');
          return q + cleaned + q;
        }
        return full;
      });
    }
    return out;
  }

  function compileAiPack(normalizedCapture, options) {
    var cap = normalizedCapture || {};
    var opts = options || {};
    var maxPageBytes = opts.maxPageBytes || 80000;
    var maxTotalPagesBytes = opts.maxTotalPagesBytes || 300000;
    var maxScriptBytes = opts.maxScriptBytes || 150000;
    var maxTotalScriptsBytes = opts.maxTotalScriptsBytes || 800000;

    var redactor = Redactor.createSessionRedactor();
    var files = new Map();
    var missing = Array.isArray(cap.missing) ? cap.missing.slice() : [];

    var originsSet = Object.create(null);
    var ctxPrefixSet = Object.create(null);
    var cookieNamesSet = Object.create(null);
    var wafCookieSet = Object.create(null);
    var wafQueryParamsSet = Object.create(null);
    var challengeStatuses = Object.create(null);
    var casDetected = false;
    var loginRedirectPatterns = Object.create(null);
    var ruishuDetected = !!(cap.wafHints && cap.wafHints.ruishuDetected);

    var requests = Array.isArray(cap.requests) ? cap.requests : [];
    var endpointMap = Object.create(null);
    var endpointOrder = [];
    var flowEvents = [];
    var seq = 0;

    // 1. 扫描所有请求：提取环境画像 + 聚类业务接口契约
    for (var i = 0; i < requests.length; i++) {
      var req = requests[i];
      var url = String(req.url || '');
      try {
        var uObj = new URL(url);
        originsSet[uObj.origin] = true;
        var segs = uObj.pathname.split('/').filter(Boolean);
        if (segs.length >= 2) {
          ctxPrefixSet['/' + segs[0] + '/' + segs[1]] = true;
        }
      } catch (e) {}

      // 收集 Cookie 键名（仅键名，不含值）
      extractCookieNames(req.reqHeaders).concat(extractCookieNames(req.respHeaders)).forEach(function (ck) {
        cookieNamesSet[ck] = true;
        if (/^(FSSBB|NfBCSins|4O8|c93l5)/i.test(ck)) {
          wafCookieSet[ck] = true;
          ruishuDetected = true;
        }
      });

      // 检测 CAS 与 WAF 特征
      if (/\/cas\/login/i.test(url) || /[?&]ticket=ST-/i.test(url)) {
        casDetected = true;
      }
      var locHdr = extractHeaderValue(req.respHeaders, 'location');
      if (locHdr && /login|cas/i.test(locHdr)) {
        casDetected = true;
        loginRedirectPatterns[Filter.pathnameOf(locHdr)] = true;
      }
      if (req.status === 412 || req.status === 202) {
        challengeStatuses[String(req.status)] = (challengeStatuses[String(req.status)] || 0) + 1;
        ruishuDetected = true;
      }
      var qKeys = extractQueryKeys(url);
      qKeys.forEach(function (qk) {
        // 识别瑞数常见 6~10 位混合大小写随机查询参数（如 c93l5Fya）
        if (/^[A-Za-z0-9]{6,10}$/.test(qk) && /[a-z]/.test(qk) && /[A-Z]/.test(qk) && /\d/.test(qk)) {
          wafQueryParamsSet[qk] = true;
          ruishuDetected = true;
        }
      });

      if (!Filter.isLikelyApiRequest(req)) continue;

      var method = String(req.method || 'GET').toUpperCase();
      var normPath = Filter.normalizeApiPath(url);
      var epKey = method + ' ' + normPath;
      if (!endpointMap[epKey]) {
        endpointMap[epKey] = {
          endpoint_id: 'EP_' + String(endpointOrder.length + 1).padStart(2, '0'),
          method: method,
          path: normPath,
          sample_count: 0,
          statuses: {},
          request_content_types: Object.create(null),
          query_keys: Object.create(null),
          observed_req_keys: Object.create(null),
          observed_resp_keys: Object.create(null),
          _samples: [],
        };
        endpointOrder.push(epKey);
      }

      var ep = endpointMap[epKey];
      ep.sample_count += 1;
      var stKey = String(req.status || 0);
      ep.statuses[stKey] = (ep.statuses[stKey] || 0) + 1;

      var reqCt = extractHeaderValue(req.reqHeaders, 'content-type') || req.reqMimeType || '';
      var respCt = extractHeaderValue(req.respHeaders, 'content-type') || req.respMimeType || '';
      if (reqCt) ep.request_content_types[reqCt.split(';')[0].trim()] = true;
      qKeys.forEach(function (k) { ep.query_keys[k] = true; });

      var redReqHeaders = redactor.redactHeaders(req.reqHeaders || []);
      var redRespHeaders = redactor.redactHeaders(req.respHeaders || []);
      var redReqBody = redactor.redactBody(req.reqBody, reqCt);
      var redRespBody = redactor.redactBody(req.respBody, respCt);

      if (redReqBody.kind === 'form' && redReqBody.params) {
        Object.keys(redReqBody.params).forEach(function (k) { ep.observed_req_keys[k] = true; });
      } else if (redReqBody.kind === 'json' && redReqBody.value && typeof redReqBody.value === 'object' && !Array.isArray(redReqBody.value)) {
        Object.keys(redReqBody.value).forEach(function (k) { ep.observed_req_keys[k] = true; });
      }
      if (redRespBody.kind === 'json' && redRespBody.value && typeof redRespBody.value === 'object' && !Array.isArray(redRespBody.value)) {
        Object.keys(redRespBody.value).forEach(function (k) { ep.observed_resp_keys[k] = true; });
      }

      if (!req.respBody && req.status === 200) {
        missing.push({ kind: 'empty_api_response', url: redactor.redactUrl(url), reason: 'HTTP 200 但响应正文为空或未被捕获' });
      }

      var prunedReqParams = redReqBody.kind === 'form' ? pruneValue(redReqBody.params, 0) : undefined;
      var prunedReqBody = redReqBody.kind === 'form' ? undefined : pruneValue(redReqBody.value, 0);
      var prunedRespBody = pruneValue(redRespBody.value, 0);

      ep._samples.push({
        status: req.status || 0,
        url: redactor.redactUrl(url),
        request_headers: pickHeaders(redReqHeaders),
        request_params: prunedReqParams,
        request_body: prunedReqBody,
        response_headers: pickHeaders(redRespHeaders),
        response_body: prunedRespBody,
        _outcome: detectBizOutcome(req.status || 0, redRespBody),
        _sizeScore: String(req.reqBody || '').length + String(req.respBody || '').length,
      });

      seq += 1;
      flowEvents.push({
        seq: seq,
        t_ms: req.tsMs || 0,
        kind: 'api_call',
        endpoint_id: ep.endpoint_id,
        method: method,
        path: normPath,
        status: req.status || 0,
        referer: req.frameUrl ? Filter.pathnameOf(req.frameUrl) : '',
      });
    }

    // 合并用户交互事件（Phase 2 录制器提供）
    var rawEvents = Array.isArray(cap.events) ? cap.events : [];
    for (var evi = 0; evi < rawEvents.length; evi++) {
      var ev = rawEvents[evi];
      seq += 1;
      flowEvents.push({
        seq: seq,
        t_ms: ev.tsMs || 0,
        kind: ev.kind || 'event',
        frame_path: ev.frameUrl ? Filter.pathnameOf(ev.frameUrl) : '',
        target: ev.target ? redactor.redactText(ev.target, 'event_target') : undefined,
        value_shape: ev.valueShape || undefined,
        dialog_text: ev.dialogText ? redactor.redactText(ev.dialogText, 'dialog') : undefined,
      });
    }
    flowEvents.sort(function (a, b) { return (a.t_ms || 0) - (b.t_ms || 0) || a.seq - b.seq; });

    // 生成 01-API-CONTRACTS.json
    var apiContracts = endpointOrder.map(function (epKey) {
      var ep = endpointMap[epKey];
      var picked = pickDiverseSamples(ep._samples, 3).map(stripInternalSampleFields);
      return {
        endpoint_id: ep.endpoint_id,
        method: ep.method,
        path: ep.path,
        sample_count: ep.sample_count,
        statuses: ep.statuses,
        request_content_types: Object.keys(ep.request_content_types),
        query_keys: Object.keys(ep.query_keys),
        observed_req_keys: Object.keys(ep.observed_req_keys),
        observed_resp_keys: Object.keys(ep.observed_resp_keys),
        samples: picked,
      };
    });
    files.set('01-API-CONTRACTS.json', JSON.stringify(apiContracts, null, 2));

    // 生成 02-USER-FLOW.jsonl（控制在 <= 50 KB）
    var flowLines = [];
    var flowBytes = 0;
    for (var fi = 0; fi < flowEvents.length; fi++) {
      var line = JSON.stringify(flowEvents[fi]);
      if (flowBytes + line.length > 48000) {
        missing.push({
          kind: 'user_flow_truncated',
          url: '02-USER-FLOW.jsonl',
          reason: '时间线事件超过 48 KB 预算，省略后续 ' + (flowEvents.length - fi) + ' 条事件',
        });
        break;
      }
      flowLines.push(line);
      flowBytes += line.length + 1;
    }
    files.set('02-USER-FLOW.jsonl', flowLines.join('\n') + (flowLines.length ? '\n' : ''));

    // 2. 处理页面 HTML（03-PAGES/*.slim.html）与内联脚本提取
    var docByPath = Object.create(null);
    var frameTopology = [];
    var rawDocs = Array.isArray(cap.documents) ? cap.documents : [];
    for (var di = 0; di < rawDocs.length; di++) {
      var doc = rawDocs[di];
      if (!doc || !doc.url) continue;
      var dPath = Filter.pathnameOf(doc.url);
      frameTopology.push({
        path: dPath,
        parent_path: doc.parentUrl ? Filter.pathnameOf(doc.parentUrl) : null,
        is_iframe: !!doc.isIframe,
        same_origin: doc.sameOrigin !== false,
        source: doc.source || 'har',
      });
      if (!doc.html || !doc.html.trim()) continue;
      // 同路径优先保留更新/更完整的 DOM 快照（dom_dump 优于仅含空壳的 HAR 初始 HTML）
      var prev = docByPath[dPath];
      if (!prev || doc.source === 'dom_dump' || doc.html.length > prev.html.length) {
        docByPath[dPath] = doc;
      }
    }

    var extractedInlineScripts = [];
    var pageTotalBytes = 0;
    var pagePaths = Object.keys(docByPath).sort();
    for (var pi = 0; pi < pagePaths.length; pi++) {
      var pKey = pagePaths[pi];
      var dObj = docByPath[pKey];
      if (dObj.html.indexOf('$_ts') !== -1) ruishuDetected = true;

      // 提取内联业务脚本（索引路径仅保留 pathname，剥离 ?ticket= 等查询参数）
      var inlines = Slimmer.extractInlineScripts(dObj.html);
      for (var ii = 0; ii < inlines.length; ii++) {
        extractedInlineScripts.push({
          url: Filter.pathnameOf(dObj.url) + '#inline-' + inlines[ii].index,
          parentUrl: Filter.pathnameOf(dObj.url),
          content: inlines[ii].content,
          inline: true,
          source: dObj.source || 'page_inline',
        });
      }

      var slimRes = Slimmer.slimHtml(dObj.html, redactor, maxPageBytes);
      var headerNote =
        '<!-- source=' + (dObj.source || 'har') +
        ' path=' + pKey +
        (dObj.parentUrl ? ' parent=' + Filter.pathnameOf(dObj.parentUrl) : '') +
        ' -->\n';
      var finalHtml = headerNote + slimRes.html;
      if (pageTotalBytes + finalHtml.length > maxTotalPagesBytes) {
        missing.push({ kind: 'page_budget_exceeded', url: pKey, reason: '超出 03-PAGES 总预算 (' + maxTotalPagesBytes + 'B)' });
        continue;
      }
      if (slimRes.truncated) {
        missing.push({ kind: 'page_truncated', url: pKey, reason: '单页 HTML 超过 ' + maxPageBytes + 'B，已按标签边界裁剪' });
      }
      var pageFile = '03-PAGES/' + slugify(pKey, 64) + '.slim.html';
      files.set(pageFile, finalHtml);
      pageTotalBytes += finalHtml.length;
    }

    // 3. 处理业务 JS 源码（04-BIZ-SCRIPTS/）
    var scriptByPath = Object.create(null);
    var allScripts = (Array.isArray(cap.scripts) ? cap.scripts : []).concat(extractedInlineScripts);
    for (var si = 0; si < allScripts.length; si++) {
      var sc = allScripts[si];
      if (!sc || !sc.url) continue;
      var hashIdx = String(sc.url).indexOf('#');
      var hashPart = hashIdx !== -1 ? String(sc.url).slice(hashIdx) : '';
      var scKey = sc.inline ? (Filter.pathnameOf(sc.url) + hashPart) : Filter.pathnameOf(sc.url);
      var existing = scriptByPath[scKey];
      if (!existing || (sc.content && sc.content.length > String(existing.content || '').length)) {
        scriptByPath[scKey] = sc;
      }
    }

    var scriptIndex = { kept: [], skipped: [] };
    var scriptTotalBytes = 0;
    var usedScriptNames = Object.create(null);
    var scKeys = Object.keys(scriptByPath).sort();
    for (var sk = 0; sk < scKeys.length; sk++) {
      var key = scKeys[sk];
      var item = scriptByPath[key];
      var cls = Filter.classifyScript(item.url, item.content);
      if (!cls.keep) {
        scriptIndex.skipped.push({
          path: key,
          bytes: String(item.content || '').length,
          reason: cls.reason,
        });
        continue;
      }
      var cleanCode = scrubInlineScriptUserLiterals(item.content, redactor, !!item.inline);
      var truncatedScript = false;
      if (cleanCode.length > maxScriptBytes) {
        truncatedScript = true;
        cleanCode = cleanCode.slice(0, maxScriptBytes) + '\n/* TRUNCATED: original ' + item.content.length + ' chars */\n';
        missing.push({ kind: 'script_truncated', url: key, reason: '单文件 JS 超过 ' + maxScriptBytes + 'B' });
      }
      if (scriptTotalBytes + cleanCode.length > maxTotalScriptsBytes) {
        scriptIndex.skipped.push({ path: key, bytes: cleanCode.length, reason: 'budget_exceeded' });
        missing.push({ kind: 'script_budget_exceeded', url: key, reason: '超出 04-BIZ-SCRIPTS 总预算' });
        continue;
      }
      var baseName = slugify(key, 64);
      if (baseName.slice(-3) !== '.js') baseName += '.js';
      var uniqueName = baseName;
      var suffixN = 2;
      while (usedScriptNames[uniqueName]) {
        uniqueName = baseName.replace(/\.js$/, '_' + suffixN + '.js');
        suffixN += 1;
      }
      usedScriptNames[uniqueName] = true;
      var outPath = '04-BIZ-SCRIPTS/' + uniqueName;
      files.set(outPath, cleanCode);
      scriptTotalBytes += cleanCode.length;
      scriptIndex.kept.push({
        file: uniqueName,
        original_path: key,
        bytes: cleanCode.length,
        inline: !!item.inline,
        truncated: truncatedScript,
        source: item.source || 'har',
      });
    }
    files.set('04-BIZ-SCRIPTS/_INDEX.json', JSON.stringify(scriptIndex, null, 2));

    // 4. 运行独立硬门禁复检并写入 00-MANIFEST.json
    var audit = Redactor.auditFiles(files);
    var manifest = {
      schema_version: 'ai-pack/1.0',
      captured_at: cap.capturedAt || new Date().toISOString(),
      capture_mode: cap.captureMode || 'har',
      origins: Object.keys(originsSet),
      ctx_prefixes: Object.keys(ctxPrefixSet).slice(0, 12),
      auth_profile: {
        cas_detected: casDetected,
        login_redirect_patterns: Object.keys(loginRedirectPatterns),
        cookie_names: Object.keys(cookieNamesSet),
      },
      waf_profile: {
        ruishu_detected: ruishuDetected,
        xhr_hooked: !!(cap.wafHints && cap.wafHints.xhrHooked),
        waf_cookie_names: Object.keys(wafCookieSet),
        waf_query_params: Object.keys(wafQueryParamsSet),
        challenge_statuses: challengeStatuses,
      },
      frame_topology: frameTopology,
      stats: {
        raw_requests: requests.length,
        api_endpoints: apiContracts.length,
        user_flow_events: flowLines.length,
        pages_kept: pagePaths.length,
        biz_scripts_kept: scriptIndex.kept.length,
        scripts_filtered_out: scriptIndex.skipped.length,
      },
      missing: missing.slice(0, 80),
      redaction_audit: {
        passed: audit.passed,
        blocker_count: audit.blockers.length,
        counts: redactor.getStats(),
        script_secret_warnings: audit.scriptWarnings,
      },
    };
    files.set('00-MANIFEST.json', JSON.stringify(manifest, null, 2));

    var totalBytes = 0;
    files.forEach(function (v) { totalBytes += typeof v === 'string' ? v.length : v.byteLength; });

    return {
      files: files,
      manifest: manifest,
      audit: audit,
      totalBytes: totalBytes,
    };
  }

  return {
    compileAiPack: compileAiPack,
    pruneValue: pruneValue,
  };
});
