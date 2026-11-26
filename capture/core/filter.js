(function (root, factory) {
  'use strict';
  var api = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.AiPackFilter = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  var STATIC_EXT_RE = /\.(png|jpe?g|gif|webp|ico|bmp|svg|woff2?|ttf|eot|otf|css|map|mp3|mp4|wav|pdf|zip|rar)(\?|$)/i;
  var HEARTBEAT_RE = /(heartbeat|ping|keepalive|isticketexpired|recvindexmsgs|recvlistajax|bulletin|sockjs|__webpack_hmr|favicon\.ico)/i;

  var VENDOR_PATTERNS = [
    { name: 'jquery', re: /(?:^|\/)(?:jquery|zepto)(?:[-._][\w.-]+)?(?:\.min)?\.js$/i },
    { name: 'bootstrap', re: /(?:^|\/)bootstrap(?:[-._][\w.-]+)?(?:\.min)?\.js$/i },
    { name: 'vue', re: /(?:^|\/)(?:vue|vuex|vue-router)(?:[-._][\w.-]+)?(?:\.min)?\.js$/i },
    { name: 'react', re: /(?:^|\/)(?:react|react-dom|redux)(?:[-._][\w.-]+)?(?:\.min)?\.js$/i },
    { name: 'element-ui', re: /(?:^|\/)(?:element-ui|element-plus|iview|vant|antd)(?:[-._][\w.-]+)?(?:\.min)?\.js$/i },
    { name: 'echarts', re: /(?:^|\/)(?:echarts|highcharts|chart|d3)(?:[-._][\w.-]+)?(?:\.min)?\.js$/i },
    { name: 'lodash', re: /(?:^|\/)(?:lodash|underscore|ramda)(?:[-._][\w.-]+)?(?:\.min)?\.js$/i },
    { name: 'moment', re: /(?:^|\/)(?:moment|dayjs|date-fns)(?:[-._][\w.-]+)?(?:\.min)?\.js$/i },
    { name: 'axios', re: /(?:^|\/)(?:axios|superagent)(?:[-._][\w.-]+)?(?:\.min)?\.js$/i },
    { name: 'layui-layer', re: /(?:^|\/)(?:layui|layer|laydate|jbox|select2|ztree|easyui|datatables|wdatepicker|My97DatePicker)(?:[-._][\w.-]+)?(?:\.min)?\.js$/i },
    { name: 'chunk-vendors', re: /(?:^|\/)(?:chunk-vendors|vendors|vendor|polyfill|runtime|manifest|common-lib|lib)[.~-]?[a-f0-9]*\.js$/i },
    { name: 'ruishu-waf', re: /(?:^|\/)(?:[0-9a-f]{6,}|[A-Za-z0-9]{10,}\.[0-9a-f]{6,})\.js$/i },
  ];

  var VENDOR_HEADER_RE = /jQuery JavaScript Library|Bootstrap v\d|Vue\.js v\d|React v\d|Element UI|ECharts|Select2|jBox|My97DatePicker|lodash|Moment\.js|axios v\d|__webpack_require__.*chunk-vendors/i;
  var BIZ_KEYWORDS_RE = /(\$\.ajax|XMLHttpRequest|fetch\s*\(|resCode|resMsg|resMess|A00001|B00001|waybill|query|submit|confirm|save|update|delete|batch|export|print)/i;

  function stripQuery(url) {
    return String(url || '').split('#')[0].split('?')[0];
  }

  function pathnameOf(url) {
    try {
      return new URL(url).pathname || '/';
    } catch (e) {
      return stripQuery(url);
    }
  }

  function isStaticAsset(url, mimeType, resourceType) {
    var rt = String(resourceType || '').toLowerCase();
    if (rt === 'image' || rt === 'font' || rt === 'stylesheet' || rt === 'media') return true;
    var mime = String(mimeType || '').toLowerCase();
    if (/^(image|font|audio|video)\/|text\/css/.test(mime)) return true;
    return STATIC_EXT_RE.test(stripQuery(url));
  }

  function isHeartbeat(url) {
    return HEARTBEAT_RE.test(pathnameOf(url));
  }

  function isLikelyApiRequest(req) {
    var url = String((req && req.url) || '');
    var rt = String((req && req.resourceType) || '').toLowerCase();
    var mime = String((req && req.respMimeType) || '').toLowerCase();
    var method = String((req && req.method) || 'GET').toUpperCase();

    if (isStaticAsset(url, mime, rt)) return false;
    if (isHeartbeat(url)) return false;
    if (/\.js(\?|$)/i.test(stripQuery(url))) return false;
    if (rt === 'xhr' || rt === 'fetch') return true;

    // 兼容 HAR 未标 _resourceType 的情况：检查请求头 X-Requested-With 或 JSON/文本业务响应
    var hdrs = Array.isArray(req && req.reqHeaders) ? req.reqHeaders : [];
    for (var i = 0; i < hdrs.length; i++) {
      if (String(hdrs[i].name || '').toLowerCase() === 'x-requested-with' &&
          String(hdrs[i].value || '').toLowerCase() === 'xmlhttprequest') {
        return true;
      }
    }
    if (mime.indexOf('application/json') !== -1) return true;
    if (method === 'POST' || method === 'PUT' || method === 'DELETE' || method === 'PATCH') {
      // 排除纯表单导航页如果返回大段完整 HTML 且不含业务接口路径
      if (mime.indexOf('text/html') !== -1 && String((req && req.respBody) || '').length > 5000 &&
          /\/cas\/login/i.test(url)) {
        return false;
      }
      return true;
    }
    return false;
  }

  function classifyScript(url, content) {
    var cleanPath = pathnameOf(url);
    var text = String(content || '');

    for (var i = 0; i < VENDOR_PATTERNS.length; i++) {
      if (VENDOR_PATTERNS[i].re.test(cleanPath)) {
        return { keep: false, reason: 'vendor:' + VENDOR_PATTERNS[i].name };
      }
    }
    if (/\/(?:static|assets|public|js)\/(?:jquery|bootstrap|common|plugins?|lib|libs|vendor|third|select2|jbox|layer|layui|My97DatePicker|ztree|easyui)\//i.test(cleanPath)) {
      return { keep: false, reason: 'vendor:path_dir' };
    }
    if (VENDOR_HEADER_RE.test(text.slice(0, 1200))) {
      return { keep: false, reason: 'vendor:header_signature' };
    }
    // 检测瑞数等高混淆超长单行脚本
    if (text.indexOf('$_ts') !== -1 && text.indexOf('$_ts.nsd') !== -1) {
      return { keep: false, reason: 'waf:ruishu_loader' };
    }
    var lines = text.split(/\r?\n/);
    if (text.length > 200000 && lines.length < 15 && !BIZ_KEYWORDS_RE.test(text.slice(0, 8000))) {
      return { keep: false, reason: 'vendor:minified_bundle' };
    }
    if (!text.trim()) {
      return { keep: false, reason: 'empty_body' };
    }
    return { keep: true, reason: 'business' };
  }

  function normalizeApiPath(url) {
    var p = pathnameOf(url);
    // 剥离 ;jsessionid=...
    p = p.replace(/;jsessionid=[^/?]+/gi, '');
    // 把路径中明显纯数字长 ID / UUID 归一化为 {id}，避免接口聚类爆炸
    p = p
      .replace(/\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(?=\/|$)/gi, '/{uuid}')
      .replace(/\/\d{6,}(?=\/|$)/g, '/{id}');
    return p || '/';
  }

  return {
    stripQuery: stripQuery,
    pathnameOf: pathnameOf,
    isStaticAsset: isStaticAsset,
    isHeartbeat: isHeartbeat,
    isLikelyApiRequest: isLikelyApiRequest,
    classifyScript: classifyScript,
    normalizeApiPath: normalizeApiPath,
  };
});
