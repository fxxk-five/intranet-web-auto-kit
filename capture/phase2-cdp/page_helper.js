// 注入到内网页的轻量辅助脚本（只读被动监听 + 页内悬浮大按钮条）
// 安全红线：绝不 Hook XMLHttpRequest / fetch / Function.prototype，不干扰瑞数等前端 WAF；
// 绝不采集密码或输入框明文值，仅采集控件形态（valueShape）。
(function () {
  'use strict';
  if (window.__AIPACK_HELPER_INSTALLED__) return;
  window.__AIPACK_HELPER_INSTALLED__ = true;

  var HOST_ID = '__aipack_rec_host__';

  function sendSignal(payload) {
    try {
      if (typeof window.__aipackRecorderSignal === 'function') {
        window.__aipackRecorderSignal(JSON.stringify(payload));
      }
    } catch (e) {}
  }

  function isInsideRecBar(node) {
    try {
      var cur = node;
      while (cur) {
        if (cur.id === HOST_ID) return true;
        if (cur.getRootNode && cur.getRootNode() && cur.getRootNode().host && cur.getRootNode().host.id === HOST_ID) {
          return true;
        }
        cur = cur.parentNode;
      }
    } catch (e) {}
    return false;
  }

  function cleanLabel(str) {
    var s = String(str || '').replace(/\s+/g, ' ').trim();
    if (!s) return '';
    // 提前遮蔽疑似长数字/手机号/证件号，避免按钮或表格行文本携带原始编号
    s = s.replace(/\d{6,}/g, '<NUM>');
    if (s.length > 28) s = s.slice(0, 28) + '...';
    return s;
  }

  function describeElement(el) {
    if (!el || !el.tagName) return '';
    var tag = el.tagName.toLowerCase();
    var parts = [tag];
    if (el.id) parts.push('#' + String(el.id).slice(0, 32));
    if (el.name) parts.push('[name=' + String(el.name).slice(0, 32) + ']');
    if (tag === 'input' && el.type) parts.push('[type=' + String(el.type).toLowerCase() + ']');
    var label = '';
    if (tag === 'button' || tag === 'a' || el.getAttribute('role') === 'button') {
      label = cleanLabel(el.innerText || el.textContent || el.value || el.title);
    } else if (tag === 'input' && (el.type === 'submit' || el.type === 'button' || el.type === 'reset')) {
      label = cleanLabel(el.value || el.title);
    } else if (tag === 'label' || tag === 'span' || tag === 'li' || tag === 'td') {
      label = cleanLabel(el.innerText || el.textContent);
    }
    if (label) parts.push('"' + label + '"');
    return parts.join('');
  }

  function classifyValueShape(el) {
    if (!el || !el.tagName) return 'unknown';
    var tag = el.tagName.toLowerCase();
    var type = tag === 'input' ? String(el.type || 'text').toLowerCase() : tag;
    if (type === 'password') {
      return el.value ? 'password(masked)' : 'password(empty)';
    }
    if (type === 'checkbox' || type === 'radio') {
      return type + '(' + (el.checked ? 'checked' : 'unchecked') + ')';
    }
    if (type === 'file') {
      var cnt = (el.files && el.files.length) || 0;
      return 'file(count=' + cnt + ')';
    }
    if (tag === 'select') {
      var optCount = (el.options && el.options.length) || 0;
      var selIdx = typeof el.selectedIndex === 'number' ? el.selectedIndex : -1;
      return 'select(index=' + selIdx + ',options=' + optCount + ')';
    }
    var val = String(el.value == null ? '' : el.value).trim();
    if (!val) return 'empty';
    if (/^\d{4}[-/]\d{1,2}[-/]\d{1,2}/.test(val)) return 'date(len=' + val.length + ')';
    if (/^\d+$/.test(val)) return 'digits(len=' + val.length + ')';
    if (/^[A-Za-z0-9_-]+$/.test(val)) return 'alnum(len=' + val.length + ')';
    if (/^[\u4e00-\u9fa5]+$/.test(val)) return 'chinese(len=' + val.length + ')';
    if (val.indexOf('\n') !== -1) {
      var lines = val.split(/\r?\n/).filter(Boolean).length;
      return 'multiline(lines=' + lines + ',len=' + val.length + ')';
    }
    return 'text(len=' + val.length + ')';
  }

  // 被动监听用户点击与表单变更（绝不阻止原页面事件）
  document.addEventListener('click', function (ev) {
    try {
      var t = ev.target;
      if (!t || isInsideRecBar(t)) return;
      var interactive = t.closest ? t.closest('button,a,input,select,label,[role="button"],[onclick]') : null;
      var targetDesc = describeElement(interactive || t);
      if (!targetDesc) return;
      sendSignal({
        type: 'event',
        event: {
          kind: 'click',
          frameUrl: String(location.href || ''),
          target: targetDesc,
        },
      });
    } catch (e) {}
  }, true);

  document.addEventListener('change', function (ev) {
    try {
      var t = ev.target;
      if (!t || isInsideRecBar(t)) return;
      var tag = (t.tagName || '').toLowerCase();
      if (tag !== 'input' && tag !== 'select' && tag !== 'textarea') return;
      sendSignal({
        type: 'event',
        event: {
          kind: 'input_change',
          frameUrl: String(location.href || ''),
          target: describeElement(t),
          valueShape: classifyValueShape(t),
        },
      });
    } catch (e) {}
  }, true);

  // 仅在顶层 http/https 业务页挂载极简大按钮悬浮条（不污染 iframe，不污染录制控制台自身）
  var isTopHttp = false;
  try {
    isTopHttp = (window === window.top) && /^https?:$/i.test(location.protocol || '');
  } catch (e) {}

  if (!isTopHttp) return;

  var barState = {
    recording: true,
    paused: false,
    finishing: false,
    stepCount: 0,
    collapsed: false,
  };

  var refs = null;

  function renderBarState() {
    if (!refs) return;
    if (barState.finishing) {
      refs.dot.style.background = '#f59e0b';
      refs.dot.style.animation = 'none';
      refs.statusText.textContent = '正在安全脱敏打包，请稍候...';
      refs.finishBtn.disabled = true;
      refs.finishBtn.textContent = '⏳ 正在生成文件...';
      refs.pauseBtn.style.display = 'none';
      return;
    }
    if (barState.paused) {
      refs.dot.style.background = '#94a3b8';
      refs.dot.style.animation = 'none';
      refs.statusText.textContent = '已暂停录制（已记 ' + barState.stepCount + ' 步）';
      refs.pauseBtn.textContent = '▶ 继续';
    } else {
      refs.dot.style.background = '#ef4444';
      refs.dot.style.animation = 'aipackPulse 1.4s infinite';
      refs.statusText.textContent = '正在录制（已记 ' + barState.stepCount + ' 步）';
      refs.pauseBtn.textContent = '⏸ 暂停';
    }
    refs.finishBtn.disabled = false;
    refs.finishBtn.textContent = '✅ 我操作完了，点这里生成文件';
    refs.pauseBtn.style.display = barState.collapsed ? 'none' : 'inline-flex';
    refs.finishBtn.style.display = barState.collapsed ? 'none' : 'inline-flex';
    refs.collapseBtn.textContent = barState.collapsed ? '展开' : '收起';
  }

  function mountBar() {
    if (document.getElementById(HOST_ID)) return;
    var rootTarget = document.documentElement || document.body;
    if (!rootTarget) return;

    var host = document.createElement('div');
    host.id = HOST_ID;
    host.setAttribute('data-aipack-internal', '1');
    host.style.cssText = 'all:initial;position:fixed;right:20px;bottom:20px;z-index:2147483647;font-family:"Microsoft YaHei","PingFang SC",sans-serif;';

    var shadow = host.attachShadow ? host.attachShadow({ mode: 'open' }) : host;
    var style = document.createElement('style');
    style.textContent = [
      '@keyframes aipackPulse{0%,100%{opacity:1;transform:scale(1)}50%{opacity:.4;transform:scale(.82)}}',
      '.wrap{display:flex;flex-direction:column;gap:8px;background:#0f172a;color:#fff;padding:12px 14px;border-radius:14px;box-shadow:0 10px 30px rgba(15,23,42,.38);border:2px solid #38bdf8;min-width:250px;user-select:none;box-sizing:border-box;}',
      '.top{display:flex;align-items:center;justify-content:space-between;gap:10px;cursor:move;}',
      '.status{display:flex;align-items:center;gap:8px;font-size:14px;font-weight:700;color:#f8fafc;}',
      '.dot{width:11px;height:11px;border-radius:50%;background:#ef4444;flex-shrink:0;animation:aipackPulse 1.4s infinite;}',
      '.mini-actions{display:flex;align-items:center;gap:6px;}',
      '.mini-btn{background:#334155;color:#e2e8f0;border:none;border-radius:6px;padding:4px 8px;font-size:12px;cursor:pointer;font-family:inherit;}',
      '.mini-btn:hover{background:#475569;}',
      '.finish-btn{display:inline-flex;align-items:center;justify-content:center;width:100%;background:#16a34a;color:#fff;border:none;border-radius:10px;padding:11px 16px;font-size:15px;font-weight:700;cursor:pointer;font-family:inherit;box-shadow:0 4px 12px rgba(22,163,74,.35);}',
      '.finish-btn:hover{background:#15803d;}',
      '.finish-btn:disabled{opacity:.7;cursor:wait;}',
      '.tip{font-size:11px;color:#94a3b8;text-align:center;}',
    ].join('');

    var wrap = document.createElement('div');
    wrap.className = 'wrap';
    wrap.innerHTML = [
      '<div class="top" title="按住这里可以拖动位置">',
      '  <div class="status"><span class="dot"></span><span class="stxt">正在录制（已记 0 步）</span></div>',
      '  <div class="mini-actions">',
      '    <button type="button" class="mini-btn pause-btn">⏸ 暂停</button>',
      '    <button type="button" class="mini-btn collapse-btn">收起</button>',
      '  </div>',
      '</div>',
      '<button type="button" class="finish-btn">✅ 我操作完了，点这里生成文件</button>',
      '<div class="tip">可按住顶部拖动 · 不会影响业务操作</div>',
    ].join('');

    shadow.appendChild(style);
    shadow.appendChild(wrap);
    rootTarget.appendChild(host);

    refs = {
      host: host,
      wrap: wrap,
      top: wrap.querySelector('.top'),
      dot: wrap.querySelector('.dot'),
      statusText: wrap.querySelector('.stxt'),
      pauseBtn: wrap.querySelector('.pause-btn'),
      collapseBtn: wrap.querySelector('.collapse-btn'),
      finishBtn: wrap.querySelector('.finish-btn'),
    };

    refs.finishBtn.addEventListener('click', function (e) {
      e.stopPropagation();
      if (barState.finishing) return;
      barState.finishing = true;
      renderBarState();
      sendSignal({ type: 'cmd', cmd: 'finish' });
    });

    refs.pauseBtn.addEventListener('click', function (e) {
      e.stopPropagation();
      barState.paused = !barState.paused;
      renderBarState();
      sendSignal({ type: 'cmd', cmd: barState.paused ? 'pause' : 'resume' });
    });

    refs.collapseBtn.addEventListener('click', function (e) {
      e.stopPropagation();
      barState.collapsed = !barState.collapsed;
      renderBarState();
    });

    // 支持员工拖动悬浮条，避免遮挡页面右下角按钮
    var dragging = false;
    var startX = 0;
    var startY = 0;
    var origRight = 20;
    var origBottom = 20;
    refs.top.addEventListener('mousedown', function (e) {
      if (e.target && e.target.tagName === 'BUTTON') return;
      dragging = true;
      startX = e.clientX;
      startY = e.clientY;
      origRight = parseInt(host.style.right, 10) || 20;
      origBottom = parseInt(host.style.bottom, 10) || 20;
      e.preventDefault();
    });
    window.addEventListener('mousemove', function (e) {
      if (!dragging) return;
      var dx = e.clientX - startX;
      var dy = e.clientY - startY;
      host.style.right = Math.max(8, origRight - dx) + 'px';
      host.style.bottom = Math.max(8, origBottom - dy) + 'px';
    });
    window.addEventListener('mouseup', function () {
      dragging = false;
    });

    renderBarState();
  }

  window.__aipackUpdateBar = function (next) {
    try {
      if (!next || typeof next !== 'object') return;
      if (typeof next.paused === 'boolean') barState.paused = next.paused;
      if (typeof next.finishing === 'boolean') barState.finishing = next.finishing;
      if (typeof next.stepCount === 'number') barState.stepCount = next.stepCount;
      mountBar();
      renderBarState();
    } catch (e) {}
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', mountBar, { once: true });
    setTimeout(mountBar, 600);
  } else {
    mountBar();
  }
})();
