(function (root, factory) {
  'use strict';
  var api = factory(
    typeof module !== 'undefined' && module.exports ? require('../core/filter.js') : root.AiPackFilter,
    typeof module !== 'undefined' && module.exports ? require('../core/compiler.js') : root.AiPackCompiler,
    typeof module !== 'undefined' && module.exports ? require('../core/redactor.js') : root.AiPackRedactor,
    typeof module !== 'undefined' && module.exports ? require('../core/zip_store.js') : root.AiPackZip
  );
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.AiPackCdpRecorder = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function (Filter, Compiler, Redactor, ZipStore) {
  'use strict';

  var MAX_REQUESTS = 2000;
  var MAX_API_BODY_CHARS = 300000;
  var MAX_SCRIPT_BODY_CHARS = 500000;
  var MAX_DOC_BODY_CHARS = 500000;

  // 在业务页执行的安全快照脚本（递归抓顶层 + 同源 iframe DOM、304 缓存业务 JS 与 WAF Hook 特征，并自动剔除录制悬浮条）
  var LIVE_DOM_SNAP_EXPR = '(async function(){' +
    'var VENDOR_RE=/(jquery|bootstrap|vue|react|element|antd|echarts|lodash|moment|axios|layui|layer|select2|jbox|ztree|easyui|datatables|My97DatePicker|chunk-vendors|polyfill)/i;' +
    'var documents=[],scripts=[],seenDocs={},seenScripts={};' +
    'var xhrHooked=false,ruishuDetected=false;' +
    'function checkWaf(w){' +
    '  try{if(Function.prototype.toString.call(w.XMLHttpRequest.prototype.open).indexOf("[native code]")===-1)xhrHooked=true;}catch(e){}' +
    '  try{if(w.$_ts||(w.document&&w.document.cookie&&/FSSBB|NfBCSins/i.test(w.document.cookie)))ruishuDetected=true;}catch(e){}' +
    '}' +
    'function cleanOuterHtml(doc){' +
    '  try{' +
    '    var clone=doc.documentElement.cloneNode(true);' +
    '    var bar=clone.querySelector&&clone.querySelector("#__aipack_rec_host__");' +
    '    if(bar&&bar.parentNode)bar.parentNode.removeChild(bar);' +
    '    return clone.outerHTML||"";' +
    '  }catch(e){' +
    '    return (doc.documentElement&&doc.documentElement.outerHTML)||"";' +
    '  }' +
    '}' +
    'async function fetchScriptText(w,src){' +
    '  try{var r=await w.fetch(src,{credentials:"include",cache:"force-cache"});if(r&&r.ok)return await r.text();}catch(e){}' +
    '  return "";' +
    '}' +
    'async function walk(w,parentUrl,depth){' +
    '  if(!w||depth>3)return;' +
    '  var u="";try{u=String(w.location.href||"");}catch(e){return;}' +
    '  if(!/^https?:\\/\\//i.test(u)||seenDocs[u])return;' +
    '  seenDocs[u]=true;checkWaf(w);' +
    '  var d=w.document;if(!d||!d.documentElement)return;' +
    '  var html=cleanOuterHtml(d);' +
    '  if(html.length>500000)html=html.slice(0,500000);' +
    '  documents.push({url:u,parentUrl:parentUrl||null,isIframe:depth>0,sameOrigin:true,html:html,source:"dom_dump"});' +
    '  var nodes=d.querySelectorAll("script[src]");' +
    '  for(var i=0;i<nodes.length;i++){' +
    '    var src=nodes[i].src;if(!src||seenScripts[src])continue;' +
    '    try{if(new URL(src).origin!==w.location.origin)continue;}catch(e){continue;}' +
    '    if(VENDOR_RE.test(src))continue;' +
    '    seenScripts[src]=true;' +
    '    var txt=await fetchScriptText(w,src);' +
    '    if(txt){if(txt.length>500000)txt=txt.slice(0,500000);scripts.push({url:src,parentUrl:u,content:txt,inline:false,source:"dom_dump"});}' +
    '  }' +
    '  var frames=d.querySelectorAll("iframe,frame");' +
    '  for(var f=0;f<frames.length;f++){' +
    '    try{if(frames[f].contentWindow)await walk(frames[f].contentWindow,u,depth+1);}catch(e){}' +
    '  }' +
    '}' +
    'await walk(window,null,0);' +
    'return {wafHints:{xhrHooked:xhrHooked,ruishuDetected:ruishuDetected},documents:documents,scripts:scripts};' +
  '})()';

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

  function normalizeUserUrl(raw) {
    var s = String(raw || '').trim();
    if (!s) return '';
    if (!/^https?:\/\//i.test(s)) {
      s = 'http://' + s;
    }
    return s;
  }

  function headersObjToArray(obj) {
    var out = [];
    if (!obj || typeof obj !== 'object') return out;
    var keys = Object.keys(obj);
    for (var i = 0; i < keys.length; i++) {
      var k = keys[i];
      var v = obj[k];
      if (v === undefined || v === null) continue;
      var low = k.toLowerCase();
      var valStr = String(v);
      if (low === 'set-cookie' && valStr.indexOf('\n') !== -1) {
        valStr.split(/\r?\n/).forEach(function (line) {
          if (line.trim()) out.push({ name: k, value: line.trim() });
        });
      } else {
        out.push({ name: k, value: valStr });
      }
    }
    return out;
  }

  function mergeHeaderArrays(baseArr, extraArr) {
    if (!extraArr || !extraArr.length) return baseArr || [];
    var out = (baseArr || []).slice();
    var seen = Object.create(null);
    for (var i = 0; i < out.length; i++) {
      var k = String(out[i].name || '').toLowerCase();
      if (k !== 'set-cookie') seen[k] = i;
    }
    for (var j = 0; j < extraArr.length; j++) {
      var h = extraArr[j];
      var lk = String(h.name || '').toLowerCase();
      if (lk === 'set-cookie') {
        out.push(h);
      } else if (seen[lk] !== undefined) {
        out[seen[lk]] = h;
      } else {
        seen[lk] = out.length;
        out.push(h);
      }
    }
    return out;
  }

  function getHeaderVal(arr, lowName) {
    for (var i = 0; i < (arr || []).length; i++) {
      if (String(arr[i].name || '').toLowerCase() === lowName) {
        return String(arr[i].value || '');
      }
    }
    return '';
  }

  function isTextLikeMime(mime) {
    var m = String(mime || '').toLowerCase();
    if (!m) return true;
    if (/^(image|font|audio|video)\/|octet-stream|pdf|zip|rar|msword|excel|spreadsheet|powerpoint/.test(m)) {
      return false;
    }
    return /json|text|javascript|ecmascript|xml|html|x-www-form-urlencoded|charset/i.test(m);
  }

  function isIgnoredTargetUrl(url) {
    var u = String(url || '');
    if (!u) return false;
    return /^(chrome|edge|devtools|chrome-extension|extension|view-source|file):/i.test(u);
  }

  function sanitizeHostForFilename(urlStr) {
    try {
      var h = new URL(urlStr).hostname || 'intranet';
      return h.replace(/[^A-Za-z0-9.-]/g, '_');
    } catch (e) {
      return 'intranet';
    }
  }

  function formatTimestamp(d) {
    var dt = d || new Date();
    return '' + dt.getFullYear() +
      String(dt.getMonth() + 1).padStart(2, '0') +
      String(dt.getDate()).padStart(2, '0') + '-' +
      String(dt.getHours()).padStart(2, '0') +
      String(dt.getMinutes()).padStart(2, '0');
  }

  function createCdpRecorder(options) {
    var opts = options || {};
    var wsUrl = opts.wsUrl || '';
    var pageHelperSource = opts.pageHelperSource || '';
    var downloadDir = opts.downloadDir || '';
    var WebSocketCtor = opts.WebSocket || (typeof WebSocket !== 'undefined' ? WebSocket : null);
    var onStatusChange = typeof opts.onStatusChange === 'function' ? opts.onStatusChange : function () {};
    var onRemoteFinish = typeof opts.onRemoteFinish === 'function' ? opts.onRemoteFinish : function () {};

    var ws = null;
    var nextId = 1;
    var pendingRpc = new Map();

    var selfTargetId = null;
    var recording = false;
    var paused = false;
    var startTs = 0;

    var sessions = new Map(); // sessionId -> { targetId, type, url, pendingReqs, extraReqHdrs, extraRespHdrs, readyPromise }
    var targetToSession = new Map(); // targetId -> sessionId（防止 autoAttach 与手动 attach 产生重复会话）
    var targetSessionWaiters = new Map(); // targetId -> [resolve]
    var requests = [];
    var documents = [];
    var scripts = [];
    var events = [];
    var missing = [];
    var wafHints = { ruishuDetected: false, xhrHooked: false };
    var pendingBodies = new Set();
    var barSyncTimer = null;

    function emitStatus() {
      var apiCount = 0;
      for (var i = 0; i < requests.length; i++) {
        if (Filter.isLikelyApiRequest(requests[i])) apiCount += 1;
      }
      onStatusChange({
        connected: !!(ws && ws.readyState === 1),
        recording: recording,
        paused: paused,
        requestCount: requests.length,
        apiCount: apiCount,
        eventCount: events.length,
        tabCount: sessions.size,
      });
    }

    function sendRpc(method, params, sessionId) {
      return new Promise(function (resolve, reject) {
        if (!ws || ws.readyState !== 1) {
          return reject(new Error('CDP 未连接'));
        }
        var id = nextId++;
        var msg = { id: id, method: method, params: params || {} };
        if (sessionId) msg.sessionId = sessionId;
        var timer = setTimeout(function () {
          if (pendingRpc.has(id)) {
            pendingRpc.delete(id);
            reject(new Error('CDP 调用超时: ' + method));
          }
        }, 12000);
        pendingRpc.set(id, {
          resolve: function (res) { clearTimeout(timer); resolve(res); },
          reject: function (err) { clearTimeout(timer); reject(err); },
        });
        try {
          ws.send(JSON.stringify(msg));
        } catch (e) {
          clearTimeout(timer);
          pendingRpc.delete(id);
          reject(e);
        }
      });
    }

    function safeRpc(method, params, sessionId) {
      return sendRpc(method, params, sessionId).catch(function () { return null; });
    }

    function syncFloatingBars(extraState) {
      var st = Object.assign({
        paused: paused,
        finishing: false,
        stepCount: requests.length + events.length,
      }, extraState || {});
      var expr = 'window.__aipackUpdateBar&&window.__aipackUpdateBar(' + JSON.stringify(st) + ');';
      sessions.forEach(function (info, sid) {
        if (info.type === 'page' && /^https?:\/\//i.test(info.url || '')) {
          safeRpc('Runtime.evaluate', { expression: expr, silent: true }, sid);
        }
      });
    }

    function shouldAttachTarget(targetInfo) {
      if (!targetInfo) return false;
      if (targetInfo.targetId === selfTargetId) return false;
      if (targetInfo.type !== 'page' && targetInfo.type !== 'iframe') return false;
      if (isIgnoredTargetUrl(targetInfo.url)) return false;
      return true;
    }

    async function setupSession(sessionId, targetInfo) {
      if (!sessionId || sessions.has(sessionId)) return sessions.get(sessionId) || null;
      if (!shouldAttachTarget(targetInfo)) {
        safeRpc('Target.detachFromTarget', { sessionId: sessionId });
        return null;
      }
      var existingSid = targetToSession.get(targetInfo.targetId);
      if (existingSid && existingSid !== sessionId && sessions.has(existingSid)) {
        safeRpc('Target.detachFromTarget', { sessionId: sessionId });
        return sessions.get(existingSid);
      }

      var resolveReady;
      var readyPromise = new Promise(function (r) { resolveReady = r; });
      var sInfo = {
        sessionId: sessionId,
        targetId: targetInfo.targetId,
        type: targetInfo.type,
        url: targetInfo.url || '',
        pendingReqs: new Map(),
        extraReqHdrs: new Map(),
        extraRespHdrs: new Map(),
        readyPromise: readyPromise,
      };
      sessions.set(sessionId, sInfo);
      targetToSession.set(targetInfo.targetId, sessionId);

      var waiters = targetSessionWaiters.get(targetInfo.targetId);
      if (waiters) {
        targetSessionWaiters.delete(targetInfo.targetId);
        waiters.forEach(function (fn) { fn(sInfo); });
      }

      // 绝不开启 Debugger.enable，免疫反调试；仅启用 Network + Page + Runtime
      await Promise.all([
        safeRpc('Network.enable', {
          maxTotalBufferSize: 50 * 1024 * 1024,
          maxResourceBufferSize: 10 * 1024 * 1024,
        }, sessionId),
        safeRpc('Network.setCacheDisabled', { cacheDisabled: true }, sessionId),
        safeRpc('Page.enable', {}, sessionId),
        safeRpc('Runtime.enable', {}, sessionId),
        safeRpc('Runtime.addBinding', { name: '__aipackRecorderSignal' }, sessionId),
      ]);

      if (pageHelperSource) {
        await safeRpc('Page.addScriptToEvaluateOnNewDocument', { source: pageHelperSource }, sessionId);
        if (/^https?:\/\//i.test(sInfo.url || '')) {
          await safeRpc('Runtime.evaluate', { expression: pageHelperSource, silent: true }, sessionId);
        }
      }
      resolveReady(sInfo);
      emitStatus();
      return sInfo;
    }

    function finalizeRequest(sInfo, rec, optsFinal) {
      if (!rec || rec._finalized) return;
      rec._finalized = true;
      if (requests.length >= MAX_REQUESTS) return;
      if (!/^https?:\/\//i.test(rec.url || '')) return;

      var extraReq = sInfo.extraReqHdrs.get(rec.requestId);
      var extraResp = sInfo.extraRespHdrs.get(rec.requestId);
      var reqHeaders = mergeHeaderArrays(rec.reqHeaders, extraReq);
      var respHeaders = mergeHeaderArrays(rec.respHeaders, extraResp);

      var finalReq = {
        id: 'cdp_' + (requests.length + 1),
        tsMs: Math.max(0, Date.now() - startTs),
        method: rec.method || 'GET',
        url: rec.url,
        resourceType: String(rec.resourceType || '').toLowerCase(),
        reqHeaders: reqHeaders,
        reqMimeType: getHeaderVal(reqHeaders, 'content-type'),
        reqBody: rec.reqBody || '',
        status: rec.status || 0,
        respHeaders: respHeaders,
        respMimeType: rec.respMimeType || getHeaderVal(respHeaders, 'content-type'),
        respBody: rec.respBody || '',
        frameUrl: rec.frameUrl || sInfo.url || '',
      };

      requests.push(finalReq);

      // 同时归档 HTML 与业务 JS
      var rt = finalReq.resourceType;
      var lowMime = String(finalReq.respMimeType || '').toLowerCase();
      var cleanPath = Filter.stripQuery(finalReq.url);
      if (finalReq.respBody && finalReq.respBody.trim()) {
        if ((rt === 'document' || lowMime.indexOf('text/html') !== -1) && finalReq.status >= 200 && finalReq.status < 300) {
          documents.push({
            url: finalReq.url,
            parentUrl: finalReq.frameUrl && Filter.pathnameOf(finalReq.frameUrl) !== Filter.pathnameOf(finalReq.url) ? finalReq.frameUrl : null,
            isIframe: sInfo.type === 'iframe' || !!(finalReq.frameUrl && Filter.pathnameOf(finalReq.frameUrl) !== Filter.pathnameOf(finalReq.url)),
            sameOrigin: true,
            html: finalReq.respBody.slice(0, MAX_DOC_BODY_CHARS),
            source: 'cdp_network',
          });
        } else if (rt === 'script' || lowMime.indexOf('javascript') !== -1 || /\.js$/i.test(cleanPath)) {
          scripts.push({
            url: finalReq.url,
            parentUrl: finalReq.frameUrl || '',
            content: finalReq.respBody.slice(0, MAX_SCRIPT_BODY_CHARS),
            inline: false,
            source: 'cdp_network',
          });
        }
      }

      if (!optsFinal || !optsFinal.keepExtra) {
        sInfo.extraReqHdrs.delete(rec.requestId);
        sInfo.extraRespHdrs.delete(rec.requestId);
      }
      emitStatus();
    }

    function shouldFetchResponseBody(rec) {
      var url = String(rec.url || '');
      if (!/^https?:\/\//i.test(url)) return false;
      var rt = String(rec.resourceType || '').toLowerCase();
      var mime = String(rec.respMimeType || '').toLowerCase();
      if (Filter.isStaticAsset(url, mime, rt)) return false;
      if (Filter.isHeartbeat(url)) return false;
      if (!isTextLikeMime(mime)) return false;
      if (rt === 'script' || /\.js(\?|$)/i.test(Filter.stripQuery(url))) {
        // 提前过滤明显的三方库 URL，节省内存与 RPC
        var cls = Filter.classifyScript(url, '/* probe */');
        return cls.keep;
      }
      if (rt === 'document' || rt === 'xhr' || rt === 'fetch') return true;
      return Filter.isLikelyApiRequest({
        url: url,
        method: rec.method,
        resourceType: rt,
        reqHeaders: rec.reqHeaders,
        respMimeType: mime,
      });
    }

    function handleSessionEvent(sessionId, method, params) {
      var sInfo = sessions.get(sessionId);
      if (!sInfo) return;

      if (method === 'Runtime.bindingCalled' && params && params.name === '__aipackRecorderSignal') {
        try {
          var payload = JSON.parse(params.payload || '{}');
          if (payload.type === 'cmd') {
            if (payload.cmd === 'pause') {
              paused = true;
              emitStatus();
              syncFloatingBars();
            } else if (payload.cmd === 'resume') {
              paused = false;
              emitStatus();
              syncFloatingBars();
            } else if (payload.cmd === 'finish') {
              onRemoteFinish();
            }
          } else if (payload.type === 'event' && payload.event && recording && !paused) {
            events.push({
              tsMs: Math.max(0, Date.now() - startTs),
              kind: payload.event.kind || 'click',
              frameUrl: payload.event.frameUrl || sInfo.url || '',
              target: payload.event.target || undefined,
              valueShape: payload.event.valueShape || undefined,
            });
            emitStatus();
          }
        } catch (e) {}
        return;
      }

      if (method === 'Page.loadEventFired') {
        if (pageHelperSource && sInfo.type === 'page' && /^https?:\/\//i.test(sInfo.url || '')) {
          safeRpc('Runtime.evaluate', { expression: pageHelperSource, silent: true }, sessionId);
        }
        return;
      }

      if (method === 'Page.frameNavigated' && params && params.frame && !params.frame.parentId) {
        var newUrl = params.frame.url || '';
        sInfo.url = newUrl;
        if (recording && !paused && /^https?:\/\//i.test(newUrl)) {
          events.push({
            tsMs: Math.max(0, Date.now() - startTs),
            kind: 'navigate',
            frameUrl: newUrl,
          });
          emitStatus();
        }
        return;
      }

      if (method === 'Page.javascriptDialogOpening' && params) {
        if (recording && !paused) {
          events.push({
            tsMs: Math.max(0, Date.now() - startTs),
            kind: 'dialog_' + (params.type || 'alert'),
            frameUrl: params.url || sInfo.url || '',
            dialogText: String(params.message || '').slice(0, 200),
          });
          emitStatus();
        }
        return;
      }

      if (!recording || paused) return;

      if (method === 'Network.requestWillBeSent' && params && params.request) {
        var reqId = params.requestId;
        // 若存在 redirectResponse，先把上一跳（302 等）独立归档，保留 Location/Set-Cookie 等 CAS 跳转特征
        if (params.redirectResponse) {
          var prev = sInfo.pendingReqs.get(reqId);
          if (prev) {
            prev.status = params.redirectResponse.status || 302;
            prev.respHeaders = headersObjToArray(params.redirectResponse.headers);
            prev.respMimeType = params.redirectResponse.mimeType || '';
            finalizeRequest(sInfo, prev, { keepExtra: false });
          }
        }
        var r = params.request;
        var rec = {
          requestId: reqId,
          method: String(r.method || 'GET').toUpperCase(),
          url: String(r.url || ''),
          resourceType: String(params.type || '').toLowerCase(),
          reqHeaders: headersObjToArray(r.headers),
          reqBody: r.postData || '',
          hasPostData: !!r.hasPostData,
          frameUrl: params.documentURL || sInfo.url || '',
          status: 0,
          respHeaders: [],
          respMimeType: '',
          respBody: '',
          _finalized: false,
        };
        sInfo.pendingReqs.set(reqId, rec);
        if (rec.hasPostData && !rec.reqBody) {
          var postJob = safeRpc('Network.getRequestPostData', { requestId: reqId }, sessionId).then(function (res) {
            if (res && res.postData) rec.reqBody = String(res.postData).slice(0, MAX_API_BODY_CHARS);
          });
          pendingBodies.add(postJob);
          postJob.finally(function () { pendingBodies.delete(postJob); });
        }
        return;
      }

      if (method === 'Network.requestWillBeSentExtraInfo' && params && params.requestId) {
        var extraReq = headersObjToArray(params.headers);
        sInfo.extraReqHdrs.set(params.requestId, extraReq);
        var curReq = sInfo.pendingReqs.get(params.requestId);
        if (curReq) curReq.reqHeaders = mergeHeaderArrays(curReq.reqHeaders, extraReq);
        return;
      }

      if (method === 'Network.responseReceived' && params && params.response) {
        var rec2 = sInfo.pendingReqs.get(params.requestId);
        if (!rec2) return;
        rec2.status = Number(params.response.status || 0);
        rec2.respHeaders = headersObjToArray(params.response.headers);
        rec2.respMimeType = params.response.mimeType || getHeaderVal(rec2.respHeaders, 'content-type');
        if (params.type && !rec2.resourceType) rec2.resourceType = String(params.type).toLowerCase();
        return;
      }

      if (method === 'Network.responseReceivedExtraInfo' && params && params.requestId) {
        var extraResp = headersObjToArray(params.headers);
        sInfo.extraRespHdrs.set(params.requestId, extraResp);
        var curRec = sInfo.pendingReqs.get(params.requestId);
        if (curRec) curRec.respHeaders = mergeHeaderArrays(curRec.respHeaders, extraResp);
        return;
      }

      if (method === 'Network.loadingFinished' && params && params.requestId) {
        var finRec = sInfo.pendingReqs.get(params.requestId);
        sInfo.pendingReqs.delete(params.requestId);
        if (!finRec) return;
        if (!shouldFetchResponseBody(finRec)) {
          finalizeRequest(sInfo, finRec);
          return;
        }
        var bodyJob = safeRpc('Network.getResponseBody', { requestId: params.requestId }, sessionId)
          .then(function (res) {
            if (res && typeof res.body === 'string') {
              var txt = res.base64Encoded ? decodeBase64ToUtf8(res.body) : res.body;
              var cap = finRec.resourceType === 'script' ? MAX_SCRIPT_BODY_CHARS : MAX_API_BODY_CHARS;
              finRec.respBody = txt.slice(0, cap);
            }
          })
          .finally(function () {
            finalizeRequest(sInfo, finRec);
            pendingBodies.delete(bodyJob);
          });
        pendingBodies.add(bodyJob);
        return;
      }

      if (method === 'Network.loadingFailed' && params && params.requestId) {
        var failRec = sInfo.pendingReqs.get(params.requestId);
        sInfo.pendingReqs.delete(params.requestId);
        if (failRec && !params.canceled) {
          finalizeRequest(sInfo, failRec);
        }
      }
    }

    function handleMessage(rawData) {
      var msg;
      try {
        msg = JSON.parse(typeof rawData === 'string' ? rawData : String(rawData));
      } catch (e) {
        return;
      }
      if (msg.id && pendingRpc.has(msg.id)) {
        var waiter = pendingRpc.get(msg.id);
        pendingRpc.delete(msg.id);
        if (msg.error) {
          waiter.reject(new Error(msg.error.message || 'CDP error'));
        } else {
          waiter.resolve(msg.result || {});
        }
        return;
      }
      if (!msg.method) return;

      if (msg.method === 'Target.attachedToTarget' && msg.params) {
        setupSession(msg.params.sessionId, msg.params.targetInfo);
        return;
      }
      if (msg.method === 'Target.detachedFromTarget' && msg.params) {
        var oldInfo = sessions.get(msg.params.sessionId);
        if (oldInfo && targetToSession.get(oldInfo.targetId) === msg.params.sessionId) {
          targetToSession.delete(oldInfo.targetId);
        }
        sessions.delete(msg.params.sessionId);
        emitStatus();
        return;
      }
      if (msg.method === 'Target.targetInfoChanged' && msg.params && msg.params.targetInfo) {
        var ti = msg.params.targetInfo;
        sessions.forEach(function (info) {
          if (info.targetId === ti.targetId) info.url = ti.url || info.url;
        });
        return;
      }
      if (msg.sessionId) {
        handleSessionEvent(msg.sessionId, msg.method, msg.params || {});
      }
    }

    async function connect() {
      if (!WebSocketCtor) throw new Error('当前环境不支持 WebSocket');
      if (!wsUrl) throw new Error('缺少浏览器录制通道地址，请通过【点我开始录制.bat】启动');

      await new Promise(function (resolve, reject) {
        ws = new WebSocketCtor(wsUrl);
        ws.onopen = function () { resolve(); };
        ws.onerror = function () { reject(new Error('无法连接到浏览器录制通道，请关闭窗口后重新双击【点我开始录制.bat】')); };
        ws.onmessage = function (ev) { handleMessage(ev.data); };
        ws.onclose = function () { emitStatus(); };
      });

      // 识别自身控制台页 TargetId，并关闭启动时遗留的空白 about:blank 标签
      var targetsRes = await safeRpc('Target.getTargets', {});
      var infos = (targetsRes && targetsRes.targetInfos) || [];
      var blankToClose = [];
      for (var i = 0; i < infos.length; i++) {
        var t = infos[i];
        if (t.type === 'page' && /recorder\.html/i.test(t.url || '')) {
          selfTargetId = t.targetId;
        } else if (t.type === 'page' && (t.url === 'about:blank' || t.url === 'chrome://newtab/' || t.url === 'edge://newtab/')) {
          blankToClose.push(t.targetId);
        }
      }
      // 只有识别到自身页时才安全关掉多余空白页，避免误关唯一标签
      if (selfTargetId && blankToClose.length > 0) {
        for (var b = 0; b < blankToClose.length; b++) {
          await safeRpc('Target.closeTarget', { targetId: blankToClose[b] });
        }
      }

      if (downloadDir) {
        await safeRpc('Browser.setDownloadBehavior', {
          behavior: 'allow',
          downloadPath: downloadDir,
          eventsEnabled: false,
        });
      }

      await safeRpc('Target.setDiscoverTargets', { discover: true });
      await safeRpc('Target.setAutoAttach', {
        autoAttach: true,
        waitForDebuggerOnStart: false,
        flatten: true,
      });

      // 主动附着已经打开的业务页
      for (var j = 0; j < infos.length; j++) {
        if (shouldAttachTarget(infos[j]) && /^https?:\/\//i.test(infos[j].url || '')) {
          await safeRpc('Target.attachToTarget', { targetId: infos[j].targetId, flatten: true });
        }
      }

      emitStatus();
    }

    function waitForTargetSession(targetId, timeoutMs) {
      var existingSid = targetToSession.get(targetId);
      if (existingSid && sessions.has(existingSid)) {
        return Promise.resolve(sessions.get(existingSid));
      }
      return new Promise(function (resolve) {
        var timer = setTimeout(function () {
          var list = targetSessionWaiters.get(targetId);
          if (list) {
            targetSessionWaiters.set(targetId, list.filter(function (fn) { return fn !== done; }));
          }
          resolve(null);
        }, timeoutMs || 600);
        function done(sInfo) {
          clearTimeout(timer);
          resolve(sInfo);
        }
        var arr = targetSessionWaiters.get(targetId) || [];
        arr.push(done);
        targetSessionWaiters.set(targetId, arr);
      });
    }

    async function openAndNavigateTrackedTab(url) {
      var normalized = normalizeUserUrl(url);
      if (!normalized) return null;
      // 先创建空白页，等待唯一会话附着并完成 Network/Page/Helper 配置后再跳转，确保首跳 302/登录/WAF 挑战不漏且不重复
      var created = await safeRpc('Target.createTarget', { url: 'about:blank' });
      var tid = created && created.targetId;
      if (!tid) return null;
      var sInfo = await waitForTargetSession(tid, 500);
      if (!sInfo) {
        var attached = await safeRpc('Target.attachToTarget', { targetId: tid, flatten: true });
        if (attached && attached.sessionId) {
          sInfo = await setupSession(attached.sessionId, { targetId: tid, type: 'page', url: 'about:blank' });
        }
      }
      if (sInfo && sInfo.readyPromise) {
        await sInfo.readyPromise;
        await safeRpc('Page.navigate', { url: normalized }, sInfo.sessionId);
      } else {
        await safeRpc('Target.createTarget', { url: normalized });
      }
      await safeRpc('Target.activateTarget', { targetId: tid });
      return tid;
    }

    async function start(initialUrl) {
      requests = [];
      documents = [];
      scripts = [];
      events = [];
      missing = [];
      wafHints = { ruishuDetected: false, xhrHooked: false };
      recording = true;
      paused = false;
      startTs = Date.now();

      if (barSyncTimer) clearInterval(barSyncTimer);
      barSyncTimer = setInterval(function () {
        if (recording) syncFloatingBars();
      }, 1500);

      emitStatus();

      var normalized = normalizeUserUrl(initialUrl);
      if (normalized) {
        await openAndNavigateTrackedTab(normalized);
      }
    }

    async function openUrl(url) {
      await openAndNavigateTrackedTab(url);
    }

    function pause() {
      paused = true;
      emitStatus();
      syncFloatingBars();
    }

    function resume() {
      paused = false;
      emitStatus();
      syncFloatingBars();
    }

    async function snapshotAllOpenPages() {
      var snapJobs = [];
      sessions.forEach(function (info, sid) {
        if (info.type !== 'page') return;
        if (!/^https?:\/\//i.test(info.url || '')) return;
        snapJobs.push(
          safeRpc('Runtime.evaluate', {
            expression: LIVE_DOM_SNAP_EXPR,
            awaitPromise: true,
            returnByValue: true,
            timeout: 8000,
          }, sid).then(function (res) {
            var val = res && res.result && res.result.value;
            if (!val || typeof val !== 'object') return;
            if (val.wafHints) {
              if (val.wafHints.xhrHooked) wafHints.xhrHooked = true;
              if (val.wafHints.ruishuDetected) wafHints.ruishuDetected = true;
            }
            if (Array.isArray(val.documents)) {
              for (var d = 0; d < val.documents.length; d++) documents.push(val.documents[d]);
            }
            if (Array.isArray(val.scripts)) {
              for (var s = 0; s < val.scripts.length; s++) scripts.push(val.scripts[s]);
            }
          })
        );
      });
      await Promise.all(snapJobs);
    }

    async function finishAndCompile() {
      syncFloatingBars({ finishing: true });
      recording = false;
      paused = false;
      if (barSyncTimer) {
        clearInterval(barSyncTimer);
        barSyncTimer = null;
      }

      // 1. 等在途响应体拉取落袋（最多等 2.5 秒）
      if (pendingBodies.size > 0) {
        await Promise.race([
          Promise.allSettled(Array.from(pendingBodies)),
          new Promise(function (r) { setTimeout(r, 2500); }),
        ]);
      }

      // 2. 自动抓取所有打开业务页及同源 iframe 的运行态 DOM 与缓存业务 JS
      await snapshotAllOpenPages();

      // 3. 自动把焦点切回录制控制台页，让员工直接看到绿色的完成界面
      if (selfTargetId) {
        await safeRpc('Target.activateTarget', { targetId: selfTargetId });
      }

      var normalizedCapture = {
        captureMode: 'cdp_oneclick',
        capturedAt: new Date().toISOString(),
        requests: requests,
        documents: documents,
        scripts: scripts,
        events: events,
        missing: missing,
        wafHints: wafHints,
      };

      var compiled = Compiler.compileAiPack(normalizedCapture);
      var finalAudit = compiled.audit;

      // 若硬门禁检测到任何边界残留，自动执行一次强力抹除并同步刷新 00-MANIFEST.json 审计结果
      if (!finalAudit.passed) {
        finalAudit = Redactor.scrubBlockersInFiles(compiled.files);
        compiled.manifest.redaction_audit.passed = finalAudit.passed;
        compiled.manifest.redaction_audit.blocker_count = finalAudit.blockers.length;
        compiled.manifest.redaction_audit.auto_scrubbed = true;
        compiled.files.set('00-MANIFEST.json', JSON.stringify(compiled.manifest, null, 2));
      }

      var firstOrigin = (compiled.manifest.origins && compiled.manifest.origins[0]) || '';
      var hostSlug = sanitizeHostForFilename(firstOrigin);
      var ts = formatTimestamp(new Date());
      var packDirName = 'ai-pack-' + hostSlug + '-' + ts;
      var fileName = '发给技术_' + hostSlug + '_' + ts + '.zip';

      var zipBytes = finalAudit.passed ? ZipStore.buildZip(compiled.files, packDirName) : null;
      emitStatus();

      return {
        ok: finalAudit.passed,
        zipBytes: zipBytes,
        fileName: fileName,
        packDirName: packDirName,
        manifest: compiled.manifest,
        audit: finalAudit,
        totalBytes: compiled.totalBytes,
      };
    }

    async function closeBrowser() {
      await safeRpc('Browser.close', {});
    }

    function disconnect() {
      if (barSyncTimer) {
        clearInterval(barSyncTimer);
        barSyncTimer = null;
      }
      if (ws) {
        try { ws.close(); } catch (e) {}
      }
    }

    return {
      connect: connect,
      start: start,
      openUrl: openUrl,
      pause: pause,
      resume: resume,
      finishAndCompile: finishAndCompile,
      closeBrowser: closeBrowser,
      disconnect: disconnect,
      getState: function () {
        return {
          recording: recording,
          paused: paused,
          requestCount: requests.length,
          eventCount: events.length,
          tabCount: sessions.size,
        };
      },
    };
  }

  return {
    createCdpRecorder: createCdpRecorder,
    normalizeUserUrl: normalizeUserUrl,
    headersObjToArray: headersObjToArray,
    LIVE_DOM_SNAP_EXPR: LIVE_DOM_SNAP_EXPR,
  };
});
