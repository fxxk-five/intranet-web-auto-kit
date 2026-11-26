(function (root, factory) {
  'use strict';
  var api = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.AiPackHtmlSlimmer = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  function foldLongTbody(html) {
    return html.replace(/(<tbody\b[^>]*>)([\s\S]*?)(<\/tbody>)/gi, function (_, open, inner, close) {
      var rows = inner.match(/<tr\b[\s\S]*?<\/tr>/gi);
      if (!rows || rows.length <= 5) return open + inner + close;
      var kept = rows.slice(0, 3).join('\n');
      return open + '\n' + kept + '\n<!-- omitted ' + (rows.length - 3) + ' table rows -->\n' + close;
    });
  }

  function foldLongSelect(html) {
    return html.replace(/(<select\b[^>]*>)([\s\S]*?)(<\/select>)/gi, function (_, open, inner, close) {
      var opts = inner.match(/<option\b[\s\S]*?<\/option>/gi);
      if (!opts || opts.length <= 30) return open + inner + close;
      var kept = [];
      var seen = Object.create(null);
      for (var i = 0; i < opts.length; i++) {
        var keep = i < 10 || i === opts.length - 1 || /\bselected\b/i.test(opts[i]);
        if (keep && !seen[i]) {
          seen[i] = true;
          kept.push(opts[i]);
        }
      }
      var omitted = opts.length - kept.length;
      return open + '\n' + kept.join('\n') + '\n<!-- omitted ' + omitted + ' options -->\n' + close;
    });
  }

  function redactInputValues(html, redactor) {
    return html.replace(/<input\b[^>]*>/gi, function (tag) {
      var typeM = tag.match(/\btype\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i);
      var inputType = (typeM ? (typeM[1] || typeM[2] || typeM[3] || '') : 'text').toLowerCase();
      if (inputType === 'button' || inputType === 'submit' || inputType === 'reset' || inputType === 'checkbox' || inputType === 'radio') {
        return tag;
      }
      var nameM = tag.match(/\b(?:name|id)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i);
      var keyHint = nameM ? (nameM[1] || nameM[2] || nameM[3] || '') : '';
      return tag.replace(/\bvalue\s*=\s*(?:"([^"]*)"|'([^']*)')/i, function (full, v1, v2) {
        var val = v1 !== undefined ? v1 : v2;
        if (!val) return full;
        if (inputType === 'password') {
          return 'value="<CRED:len=' + val.length + '>"';
        }
        var clean = redactor ? String(redactor.redactValueByKey(keyHint || 'input_val', val)) : val;
        return 'value="' + clean.replace(/"/g, '&quot;') + '"';
      });
    });
  }

  function redactDataAttributes(html, redactor) {
    if (!redactor) return html;
    return html.replace(/\bdata-([a-z0-9_-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/gi, function (full, rawKey, v1, v2) {
      var val = v1 !== undefined ? v1 : v2;
      if (!val) return full;
      var normKey = String(rawKey).replace(/-/g, '_');
      var clean = String(redactor.redactValueByKey(normKey, val));
      return 'data-' + rawKey + '="' + clean.replace(/"/g, '&quot;') + '"';
    });
  }

  function extractInlineScripts(html) {
    var out = [];
    var re = /<script\b([^>]*)>([\s\S]*?)<\/script>/gi;
    var m;
    var idx = 0;
    while ((m = re.exec(String(html || ''))) !== null) {
      var attrs = m[1] || '';
      if (/\bsrc\s*=/i.test(attrs)) continue;
      var code = (m[2] || '').trim();
      if (code.length < 16) continue;
      // 排除明显瑞数内联混淆块
      if (code.indexOf('$_ts=') !== -1 || code.indexOf('$_ts.nsd') !== -1) continue;
      idx += 1;
      out.push({ index: idx, content: code });
    }
    return out;
  }

  function slimHtml(rawHtml, redactor, maxBytes) {
    var limit = maxBytes || 80000;
    var s = String(rawHtml || '');
    if (!s) return { html: '', truncated: false };

    // 1. 剥离 <script> / <style> / <svg> / HTML 注释
    s = s
      .replace(/<!--[\s\S]*?-->/g, '')
      .replace(/<script\b[\s\S]*?<\/script>/gi, '')
      .replace(/<style\b[\s\S]*?<\/style>/gi, '')
      .replace(/<svg\b[\s\S]*?<\/svg>/gi, '<!-- svg omitted -->')
      .replace(/\s+style\s*=\s*(?:"[^"]*"|'[^']*')/gi, '')
      .replace(/\s+data-v-[a-z0-9]+(?:="[^"]*")?/gi, '')
      .replace(/data:image\/[a-z0-9+.-]+;base64,[A-Za-z0-9+/=]+/gi, '<DATA_IMAGE_OMITTED>');

    // 2. 折叠长表格与超长下拉框
    s = foldLongTbody(s);
    s = foldLongSelect(s);

    // 3. 脱敏表单输入框值、data-* 属性与正文 PII
    if (redactor) {
      s = redactInputValues(s, redactor);
      s = redactDataAttributes(s, redactor);
      s = redactor.redactText(s, 'html_body');
    }

    // 4. 压缩多余空白行
    s = s.replace(/[ \t]+\r?\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();

    // 5. 按标签边界软截断，避免破损 HTML
    var truncated = false;
    if (s.length > limit) {
      truncated = true;
      var cut = s.lastIndexOf('>', limit);
      if (cut < limit * 0.5) cut = limit;
      s = s.slice(0, cut + 1) + '\n<!-- TRUNCATED: original length ' + String(rawHtml || '').length + ' chars -->';
    }

    return { html: s, truncated: truncated };
  }

  return {
    slimHtml: slimHtml,
    extractInlineScripts: extractInlineScripts,
  };
});
