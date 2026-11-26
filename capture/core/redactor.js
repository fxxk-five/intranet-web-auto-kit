(function (root, factory) {
  'use strict';
  var api = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.AiPackRedactor = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  var HEADER_CRED_RE = /(?:^|-)(cookie|set-cookie|authorization|proxy-authorization|x-auth|x-token|x-csrf|x-xsrf|x-session|x-api-key|x-secret|x-sign|token|secret|ticket)/i;
  var KEY_CRED_RE = /(pass|pwd|secret|token|auth|cookie|session|jsessionid|ticket|^st$|tgc|csrf|xsrf|private[_-]?key|access[_-]?key|app[_-]?secret|bearer|jwt|signature)/i;
  var KEY_MOBILE_RE = /(mobile|phone|tel|cell|contact[_-]?num|fixtel|safetycode)/i;
  var KEY_IDCARD_RE = /(id[_-]?card|cert[_-]?no|identity|signpersonid|sfz|身份证)/i;
  var KEY_STAFFID_RE = /(staff[_-]?id|emp[_-]?id|emp[_-]?no|user[_-]?id|user[_-]?code|login[_-]?name|account|operator[_-]?id|dlvperson[_-]?no|dlvpersonid|工号)/i;
  var KEY_ADDR_RE = /(addr|address|street|detail[_-]?loc|withdrawaladdr|地址)/i;
  var KEY_WAYBILL_RE = /(waybill|mail[_-]?no|track[_-]?no|order[_-]?no|bill[_-]?no|express[_-]?no|maillist|运单|单号)/i;
  var KEY_PERSON_RE = /((user|staff|emp|dlv|deliver|sign|sender|receiver|cust|real|true|nick|oper|create|update|contact|link).*(name|linker)|^name$|^namecn$|^cnname$|姓名|投递员|签收人|收件人|寄件人)/i;
  var KEY_PERSON_ALLOW_RE = /(roadseg|template|model|file|org|dept|product|type|city|province|district|brand|class|tag|btn|menu|carline|exchange|stack|warehouse|system|host|server|app|page|module|bizproduct|baseproduct)/i;
  var KEY_TS_RE = /(time|date|ts|timestamp|gmt|created|modified|occur|_datetime)/i;

  function createSessionRedactor() {
    var maps = Object.create(null);
    var counters = Object.create(null);
    var stats = {
      credentials: 0,
      headers: 0,
      phones: 0,
      idCards: 0,
      persons: 0,
      staffIds: 0,
      addresses: 0,
      waybills: 0,
      localPaths: 0,
      binaries: 0,
    };

    function bump(k) {
      stats[k] = (stats[k] || 0) + 1;
    }

    function mapToken(category, raw, formatter) {
      var s = String(raw == null ? '' : raw).trim();
      if (!s) return s;
      if (!maps[category]) {
        maps[category] = Object.create(null);
        counters[category] = 0;
      }
      if (!Object.prototype.hasOwnProperty.call(maps[category], s)) {
        counters[category] += 1;
        maps[category][s] = formatter(counters[category], s);
      }
      return maps[category][s];
    }

    function isAlreadyPlaceholder(s) {
      return /^<[A-Z_]+(?:_\d+)?(?::[^>]*)?>$/.test(s) || /^130\*{4}\d{4}$/.test(s);
    }

    function isLikelyMsTimestamp(s, keyName) {
      if (!/^1[6-9]\d{11}$/.test(s)) return false;
      if (keyName && KEY_WAYBILL_RE.test(keyName)) return false;
      return true;
    }

    function maskPhone(raw) {
      var s = String(raw || '').trim();
      if (!s || isAlreadyPlaceholder(s)) return s;
      bump('phones');
      return mapToken('phone', s, function (idx) {
        return '130****' + String(idx).padStart(4, '0');
      });
    }

    function maskWaybill(raw) {
      var s = String(raw || '').trim();
      if (!s || isAlreadyPlaceholder(s)) return s;
      bump('waybills');
      var fmt = /^\d+$/.test(s) ? 'digits' : 'alnum';
      return mapToken('waybill', s, function (idx) {
        return '<WAYBILL_' + idx + ':len=' + s.length + ',fmt=' + fmt + '>';
      });
    }

    function maskPerson(raw) {
      var s = String(raw || '').trim();
      if (!s || isAlreadyPlaceholder(s)) return s;
      if (/^(-?请选择-?|全部|无|null|undefined)$/i.test(s)) return s;
      bump('persons');
      // 兼容 "姓名-工号" 格式（如 张三-7100...）
      var pair = s.match(/^([^\d\-]{1,12})-(\d{5,20})$/);
      if (pair) {
        var pName = mapToken('person', pair[1], function (idx) { return '<PERSON_' + idx + '>'; });
        bump('staffIds');
        var pId = mapToken('staffId', pair[2], function (idx) { return '<STAFFID_' + idx + ':len=' + pair[2].length + '>'; });
        return pName + '-' + pId;
      }
      return mapToken('person', s, function (idx) { return '<PERSON_' + idx + '>'; });
    }

    function maskStaffId(raw) {
      var s = String(raw || '').trim();
      if (!s || isAlreadyPlaceholder(s)) return s;
      bump('staffIds');
      return mapToken('staffId', s, function (idx) {
        return '<STAFFID_' + idx + ':len=' + s.length + '>';
      });
    }

    function maskIdCard(raw) {
      var s = String(raw || '').trim();
      if (!s || isAlreadyPlaceholder(s)) return s;
      bump('idCards');
      return mapToken('idCard', s, function (idx) {
        return '<IDCARD_' + idx + ':len=' + s.length + '>';
      });
    }

    function maskAddr(raw) {
      var s = String(raw || '').trim();
      if (!s || isAlreadyPlaceholder(s)) return s;
      bump('addresses');
      return mapToken('addr', s, function (idx) {
        return '<ADDR_' + idx + ':len=' + s.length + '>';
      });
    }

    function maskCred(raw) {
      var s = String(raw == null ? '' : raw);
      if (!s || isAlreadyPlaceholder(s)) return s;
      bump('credentials');
      return '<CRED:len=' + s.length + '>';
    }

    function redactCookieHeader(val, isSetCookie) {
      var s = String(val || '');
      if (!s) return s;
      bump('headers');
      if (isSetCookie) {
        var parts = s.split(';');
        var first = parts[0] || '';
        var eq = first.indexOf('=');
        if (eq > 0) {
          var ckName = first.slice(0, eq).trim();
          var ckVal = first.slice(eq + 1).trim();
          parts[0] = ckName + '=<REDACTED:' + ckVal.length + '>';
        } else {
          parts[0] = '<REDACTED>';
        }
        return parts.join(';');
      }
      return s
        .split(';')
        .map(function (seg) {
          var t = seg.trim();
          if (!t) return '';
          var eq = t.indexOf('=');
          if (eq <= 0) return '<REDACTED>';
          var k = t.slice(0, eq).trim();
          var v = t.slice(eq + 1).trim();
          return k + '=<REDACTED:' + v.length + '>';
        })
        .filter(Boolean)
        .join('; ');
    }

    function redactUrl(urlStr) {
      var s = String(urlStr || '');
      if (!s) return s;
      // 处理 ;jsessionid=xxx 路径参数
      s = s.replace(/(;jsessionid=)([^;?\s"'<>]+)/gi, function (_, pfx, v) {
        bump('credentials');
        return pfx + '<CRED:len=' + v.length + '>';
      });
      var qIdx = s.indexOf('?');
      if (qIdx === -1) return s;
      var base = s.slice(0, qIdx);
      var query = s.slice(qIdx + 1);
      var pairs = query.split('&').map(function (pair) {
        if (!pair) return '';
        var eq = pair.indexOf('=');
        if (eq === -1) return pair;
        var rawK = pair.slice(0, eq);
        var rawV = pair.slice(eq + 1);
        var k = safeDecode(rawK);
        var v = safeDecode(rawV);
        if (KEY_CRED_RE.test(k)) {
          return rawK + '=' + encodeURIComponent(maskCred(v));
        }
        if (KEY_MOBILE_RE.test(k)) {
          return rawK + '=' + encodeURIComponent(maskPhone(v));
        }
        if (KEY_WAYBILL_RE.test(k)) {
          return rawK + '=' + encodeURIComponent(redactCommaList(v, maskWaybill));
        }
        if (KEY_PERSON_RE.test(k) && !KEY_PERSON_ALLOW_RE.test(k)) {
          return rawK + '=' + encodeURIComponent(maskPerson(v));
        }
        // 保留瑞数动态参数名但打码超长动态令牌
        if (v.length >= 24 && /^[A-Za-z0-9._~+\/-]+$/.test(v) && !/^https?:\/\//i.test(v)) {
          return rawK + '=' + encodeURIComponent('<WAF_OR_SIG:len=' + v.length + '>');
        }
        return rawK + '=' + encodeURIComponent(redactText(v, k));
      });
      return base + '?' + pairs.join('&');
    }

    function safeDecode(s) {
      try {
        return decodeURIComponent(String(s).replace(/\+/g, ' '));
      } catch (e) {
        return String(s);
      }
    }

    function redactCommaList(val, fn) {
      var s = String(val || '');
      if (s.indexOf(',') === -1) return fn(s);
      return s
        .split(',')
        .map(function (item) {
          var t = item.trim();
          return t ? fn(t) : '';
        })
        .join(',');
    }

    function redactHeaders(headersList) {
      if (!Array.isArray(headersList)) return [];
      return headersList.map(function (h) {
        var name = String((h && h.name) || '');
        var val = String((h && h.value) || '');
        var lower = name.toLowerCase();
        if (lower === 'cookie') {
          return { name: name, value: redactCookieHeader(val, false) };
        }
        if (lower === 'set-cookie') {
          return { name: name, value: redactCookieHeader(val, true) };
        }
        if (lower === 'location' || lower === 'referer') {
          return { name: name, value: redactUrl(val) };
        }
        if (HEADER_CRED_RE.test(lower)) {
          bump('headers');
          return { name: name, value: '<CRED:len=' + val.length + '>' };
        }
        return { name: name, value: redactText(val, lower) };
      });
    }

    function redactText(text, keyHint) {
      var s = String(text == null ? '' : text);
      if (!s || isAlreadyPlaceholder(s)) return s;

      // 1. JWT
      s = s.replace(/\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g, function (m) {
        bump('credentials');
        return '<JWT:len=' + m.length + '>';
      });

      // 2. Bearer / Basic Auth
      s = s.replace(/\b(Bearer|Basic)\s+([A-Za-z0-9._~+/=-]{8,})/gi, function (_, scheme, tok) {
        bump('credentials');
        return scheme + ' <CRED:len=' + tok.length + '>';
      });

      // 3. URL 内 CAS ticket / jsessionid
      s = s.replace(/(;jsessionid=)([^;?\s"'<>]+)/gi, function (_, p, v) {
        bump('credentials');
        return p + '<CRED:len=' + v.length + '>';
      });
      s = s.replace(/([?&](?:ticket|ST|token|access_token)=)([^&\s"'<>]+)/gi, function (_, p, v) {
        bump('credentials');
        return p + '<CRED:len=' + v.length + '>';
      });

      // 4. 18 位中国身份证号
      s = s.replace(/(^|[^\d])([1-9]\d{5}(?:19|20)\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])\d{3}[\dXx])(?=$|[^\d])/g, function (_, pfx, id) {
        return pfx + maskIdCard(id);
      });

      // 5. 已部分脱敏的手机号或完整 11 位手机号（避免切中 13 位时间戳）
      s = s.replace(/(^|[^\d])(1[3-9]\d\*{4}\d{4}|\*{6,8}\d{4})(?=$|[^\d])/g, function (_, pfx, ph) {
        if (/^130\*{4}\d{4}$/.test(ph)) return pfx + ph;
        return pfx + maskPhone(ph);
      });
      if (!keyHint || !KEY_TS_RE.test(keyHint)) {
        s = s.replace(/(^|[^\d])(1[3-9]\d{9})(?=$|[^\d])/g, function (_, pfx, ph) {
          return pfx + maskPhone(ph);
        });
      }

      // 6. 典型中文用户信息上下文（必须在通用长数字替换前执行，并兼容 HTML 内夹杂标签与 &nbsp;）
      s = s.replace(/(投递员|当前用户|操作员|登录用户|欢迎您?)(\s*[:：]?(?:\s|<[^>]+>|&nbsp;)*)(\d{5,20})((?:\s|&nbsp;)+)([\u4e00-\u9fa5]{2,4})(?=$|[\s<,，。;；）)])/g, function (_, lbl, sep, id, sp, name) {
        return lbl + sep + maskStaffId(id) + sp + maskPerson(name);
      });
      s = s.replace(/(投递员|当前用户|操作员|登录用户|欢迎您?|收件人|寄件人|签收人|联系人|客户姓名|姓名|经办人|审批人|申请人|提交人|制单人)(\s*[:：]?(?:\s|<[^>]+>|&nbsp;)*)([\u4e00-\u9fa5]{2,4})(?=$|[\s<,，。;；）)])/g, function (_, lbl, sep, name) {
        return lbl + sep + maskPerson(name);
      });
      s = s.replace(/([\u4e00-\u9fa5]{2,4})-([\d*]{6,20})(?=$|[^A-Za-z0-9*])/g, function (_, name, id) {
        var pName = mapToken('person', name, function (idx) { bump('persons'); return '<PERSON_' + idx + '>'; });
        var pId = mapToken('staffId', id, function (idx) { bump('staffIds'); return '<STAFFID_' + idx + ':len=' + id.length + '>'; });
        return pName + '-' + pId;
      });

      // 6.5 自由文本中文详细地址（覆盖 HTML 表格与非标准/截断文本）
      s = s.replace(/[\u4e00-\u9fa5]{2,8}(?:省|自治区|市)[\u4e00-\u9fa5]{1,8}(?:市|区|县|旗)[\u4e00-\u9fa5A-Za-z0-9*（）()-]{3,60}(?:路|街|道|巷|村|园|大厦|广场|小区|号|楼|室|云仓|仓)[\u4e00-\u9fa5A-Za-z0-9*#（）()-]{0,40}/g, function (addr) {
        return maskAddr(addr);
      });

      // 7. 字母数字混合运单号（EMS/顺丰/京东等）
      s = s.replace(/\b(?:[A-Z]{2}\d{9,14}[A-Z]{0,2}|(?:SF|JD|YT|ZT|ST|YD)\d{10,15})\b/g, function (wb) {
        return maskWaybill(wb);
      });

      // 8. 11~16 位纯数字（显式保护 13 位毫秒时间戳 1[6-9]\d{11}）
      s = s.replace(/(^|[^\d])(\d{11,16})(?=$|[^\d])/g, function (_, pfx, num) {
        if (isLikelyMsTimestamp(num, keyHint)) return pfx + num;
        if (keyHint && KEY_TS_RE.test(keyHint)) return pfx + num;
        return pfx + maskWaybill(num);
      });

      // 9. 本机 Windows 绝对路径
      s = s.replace(/[A-Za-z]:\\(?:[^\s"'<>|*?]+\\)+[^\s"'<>|*?]+/g, function () {
        bump('localPaths');
        return '<LOCAL_PATH>';
      });

      return s;
    }

    function redactValueByKey(key, val) {
      if (val === null || val === undefined) return val;
      if (typeof val === 'boolean') return val;
      if (typeof val === 'number') {
        var ns = String(val);
        if (isLikelyMsTimestamp(ns, key)) return val;
        if (KEY_MOBILE_RE.test(key) && /^1[3-9]\d{9}$/.test(ns)) return maskPhone(ns);
        if (KEY_STAFFID_RE.test(key) && ns.length >= 5) return maskStaffId(ns);
        if (KEY_WAYBILL_RE.test(key) && ns.length >= 8) return maskWaybill(ns);
        return val;
      }
      if (Array.isArray(val)) {
        return val.map(function (item) {
          return redactValueByKey(key, item);
        });
      }
      if (typeof val === 'object') {
        return redactJson(val);
      }

      var s = String(val);
      if (!s) return s;

      // 嵌套 JSON 字符串（如 form 字段 maillist="[...]"）
      var trimmed = s.trim();
      if ((trimmed.charAt(0) === '{' && trimmed.charAt(trimmed.length - 1) === '}') ||
          (trimmed.charAt(0) === '[' && trimmed.charAt(trimmed.length - 1) === ']')) {
        try {
          var parsedNested = JSON.parse(trimmed);
          if (parsedNested && typeof parsedNested === 'object') {
            return JSON.stringify(redactJson(parsedNested));
          }
        } catch (e) {}
      }

      if (KEY_CRED_RE.test(key)) return maskCred(s);
      if (KEY_IDCARD_RE.test(key)) return maskIdCard(s);
      if (KEY_MOBILE_RE.test(key)) return maskPhone(s);
      if (KEY_STAFFID_RE.test(key)) return maskStaffId(s);
      if (KEY_ADDR_RE.test(key)) return maskAddr(s);
      if (KEY_WAYBILL_RE.test(key)) return redactCommaList(s, maskWaybill);
      if (KEY_PERSON_RE.test(key) && !KEY_PERSON_ALLOW_RE.test(key)) {
        return redactCommaList(s, maskPerson);
      }
      return redactText(s, key);
    }

    function redactJson(obj) {
      if (obj === null || obj === undefined || typeof obj !== 'object') {
        return typeof obj === 'string' ? redactText(obj) : obj;
      }
      if (Array.isArray(obj)) {
        return obj.map(function (el) { return redactJson(el); });
      }
      var out = {};
      var keys = Object.keys(obj);
      for (var i = 0; i < keys.length; i++) {
        var k = keys[i];
        var v = obj[k];
        // 若对象键本身是长单号（如 {"9800000000001": "1"} 这种以单号为键的批量结果字典）
        var outKey = /^(?:\d{11,16}|[A-Z]{2}\d{9,14}[A-Z]{0,2})$/.test(k) && !isLikelyMsTimestamp(k)
          ? maskWaybill(k)
          : k;
        out[outKey] = redactValueByKey(k, v);
      }
      return out;
    }

    function parseAndRedactForm(rawBody) {
      var s = String(rawBody || '');
      if (!s) return { params: {}, encoded: '' };
      var params = {};
      var outPairs = [];
      var parts = s.split('&');
      for (var i = 0; i < parts.length; i++) {
        if (!parts[i]) continue;
        var eq = parts[i].indexOf('=');
        var rawK = eq === -1 ? parts[i] : parts[i].slice(0, eq);
        var rawV = eq === -1 ? '' : parts[i].slice(eq + 1);
        var k = safeDecode(rawK);
        var v = safeDecode(rawV);
        var cleanV = redactValueByKey(k, v);
        params[k] = cleanV;
        outPairs.push(encodeURIComponent(k) + '=' + encodeURIComponent(String(cleanV)));
      }
      return { params: params, encoded: outPairs.join('&') };
    }

    function redactMultipart(rawBody, contentType) {
      var m = String(contentType || '').match(/boundary=([^;\s"]+|"[^"]+")/i);
      if (!m) {
        bump('binaries');
        return '<MULTIPART_OMITTED:len=' + String(rawBody || '').length + '>';
      }
      var boundary = m[1].replace(/^"|"$/g, '');
      var parts = String(rawBody || '').split('--' + boundary);
      var out = [];
      for (var i = 0; i < parts.length; i++) {
        var part = parts[i];
        if (!part || part.trim() === '--') continue;
        var sepIdx = part.indexOf('\r\n\r\n');
        var sepLen = 4;
        if (sepIdx === -1) {
          sepIdx = part.indexOf('\n\n');
          sepLen = 2;
        }
        if (sepIdx === -1) continue;
        var hdr = part.slice(0, sepIdx);
        var val = part.slice(sepIdx + sepLen).replace(/\r?\n$/, '');
        var nameM = hdr.match(/name="([^"]+)"/i);
        var fileM = hdr.match(/filename="([^"]*)"/i);
        var name = nameM ? nameM[1] : 'field_' + i;
        if (fileM) {
          bump('binaries');
          out.push(name + '=<FILE_OMITTED:len=' + val.length + '>');
        } else {
          out.push(name + '=' + String(redactValueByKey(name, val)));
        }
      }
      return out.join('\n');
    }

    function redactBody(rawBody, contentType) {
      if (rawBody === null || rawBody === undefined) return { kind: 'empty', value: '' };
      var s = String(rawBody);
      if (!s) return { kind: 'empty', value: '' };
      var ct = String(contentType || '').toLowerCase();

      if (ct.indexOf('multipart/form-data') !== -1) {
        return { kind: 'multipart', value: redactMultipart(s, ct) };
      }

      if (ct.indexOf('application/x-www-form-urlencoded') !== -1 ||
          (!ct && s.indexOf('=') !== -1 && s.trim().charAt(0) !== '{' && s.trim().charAt(0) !== '[' && s.trim().charAt(0) !== '<')) {
        var f = parseAndRedactForm(s);
        return { kind: 'form', params: f.params, value: f.encoded };
      }

      var trimmed = s.trim();
      if (ct.indexOf('json') !== -1 || trimmed.charAt(0) === '{' || trimmed.charAt(0) === '[' ||
          (trimmed.charAt(0) === '"' && trimmed.charAt(trimmed.length - 1) === '"')) {
        try {
          var parsed = JSON.parse(trimmed);
          if (parsed !== null && typeof parsed === 'object') {
            return { kind: 'json', value: redactJson(parsed) };
          }
          if (typeof parsed === 'string') {
            return { kind: 'json_string', value: redactText(parsed) };
          }
        } catch (e) {}
      }

      return { kind: 'text', value: redactText(s) };
    }

    return {
      redactUrl: redactUrl,
      redactHeaders: redactHeaders,
      redactText: redactText,
      redactJson: redactJson,
      redactValueByKey: redactValueByKey,
      parseAndRedactForm: parseAndRedactForm,
      redactBody: redactBody,
      maskPerson: maskPerson,
      maskStaffId: maskStaffId,
      maskPhone: maskPhone,
      maskWaybill: maskWaybill,
      maskIdCard: maskIdCard,
      maskAddr: maskAddr,
      getStats: function () { return Object.assign({}, stats); },
    };
  }

  // 第 5 层：导出前独立硬门禁（扫描所有待输出文件，拦截任何未脱敏高危残留）
  var HARD_GATE_RULES = [
    { kind: 'JWT', re: /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g },
    { kind: 'RAW_COOKIE', re: /"(?:cookie|set-cookie)"\s*:\s*"[^"]*(?:JSESSIONID|TGC|SESSION|FSSBB)[^"=]*=(?!<REDACTED)[^";\s]{6,}/gi },
    { kind: 'CAS_TICKET', re: /[?&](?:ticket|ST)=(?!<CRED)ST-[A-Za-z0-9._-]{8,}/gi },
    { kind: 'RAW_PASSWORD', re: /(?:^|[&{,\s"])(?:password|passwd|pwd)(?:"\s*:\s*"|=)(?!<CRED|<REDACTED)[^&"\s,}{]{4,}/gi },
    { kind: 'IDCARD', re: /(?:^|[^\d])([1-9]\d{5}(?:19|20)\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])\d{3}[\dXx])(?=$|[^\d])/g },
    { kind: 'RAW_MOBILE', re: /(?:^|[^\d])(1[3-9]\d{9})(?=$|[^\d])/g },
    { kind: 'LOCAL_PATH', re: /[A-Za-z]:\\(?:Users|Documents|Desktop|code)\\[^\s"'<>]+/gi },
  ];

  // 对业务 JS 仅扫描高置信凭据（不因正常代码里的常量数字阻断）
  var SCRIPT_SECRET_RULES = [
    { kind: 'JWT', re: /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g },
    { kind: 'HARDCODED_SECRET', re: /(?:secretKey|appSecret|privateKey|accessKeySecret|Authorization)\s*[:=]\s*["'][A-Za-z0-9+/=_-]{16,}["']/gi },
  ];

  function auditFiles(filesMap) {
    var blockers = [];
    var scriptWarnings = [];
    filesMap.forEach(function (content, relPath) {
      if (typeof content !== 'string') return;
      if (relPath === '00-MANIFEST.json') return;
      var isBizScript = relPath.indexOf('04-BIZ-SCRIPTS/') === 0 && relPath.slice(-3) === '.js';
      var rules = isBizScript ? SCRIPT_SECRET_RULES : HARD_GATE_RULES;
      var lines = content.split(/\r?\n/);
      for (var i = 0; i < lines.length; i++) {
        var line = lines[i];
        for (var r = 0; r < rules.length; r++) {
          var rule = rules[r];
          rule.re.lastIndex = 0;
          var m = rule.re.exec(line);
          if (m) {
            var hit = {
              file: relPath,
              line: i + 1,
              kind: rule.kind,
              snippet: m[0].slice(0, 60),
            };
            if (isBizScript) {
              if (scriptWarnings.length < 30) scriptWarnings.push(hit);
            } else {
              if (blockers.length < 50) blockers.push(hit);
            }
          }
        }
      }
    });
    return {
      passed: blockers.length === 0,
      blockers: blockers,
      scriptWarnings: scriptWarnings,
    };
  }

  function scrubBlockersInFiles(filesMap) {
    var r = createSessionRedactor();
    filesMap.forEach(function (content, relPath) {
      if (typeof content !== 'string') return;
      if (relPath === '00-MANIFEST.json' || (relPath.indexOf('04-BIZ-SCRIPTS/') === 0 && relPath.slice(-3) === '.js')) return;
      var cleaned = r.redactText(content);
      cleaned = cleaned.replace(/(password|passwd|pwd)([=:]\s*"?)(?!<CRED)([^&"\s,}{]{4,})/gi, '$1$2<CRED>');
      filesMap.set(relPath, cleaned);
    });
    return auditFiles(filesMap);
  }

  return {
    createSessionRedactor: createSessionRedactor,
    auditFiles: auditFiles,
    scrubBlockersInFiles: scrubBlockersInFiles,
  };
});
