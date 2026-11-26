import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.dirname(fileURLToPath(import.meta.url));
const sharedCoreFiles = [
  'core/redactor.js',
  'core/filter.js',
  'core/html_slimmer.js',
  'core/zip_store.js',
  'core/compiler.js',
];

function escapeInlineScript(code) {
  return String(code).replace(/<\/script/gi, '<\\/script');
}

function toCrlf(text) {
  return String(text).replace(/\r?\n/g, '\r\n');
}

function inlineScripts(relFiles) {
  return relFiles
    .map((rel) => {
      const code = fs.readFileSync(path.join(root, rel), 'utf8');
      return `<!-- ${rel} -->\n<script>\n${escapeInlineScript(code)}\n</script>`;
    })
    .join('\n');
}

// 1. 主方案：面向普通内网员工的傻瓜式一键双击录制包（capture/dist/intranet-recorder/）
export function buildOneClickRecorderPackage() {
  const pkgDir = path.join(root, 'dist', 'intranet-recorder');
  const internalDir = path.join(pkgDir, '_internal');
  fs.mkdirSync(internalDir, { recursive: true });

  const tpl = fs.readFileSync(path.join(root, 'phase2-cdp', 'recorder.template.html'), 'utf8');
  const helper = fs.readFileSync(path.join(root, 'phase2-cdp', 'page_helper.js'), 'utf8');
  const scriptsHtml = inlineScripts([...sharedCoreFiles, 'phase2-cdp/cdp_recorder.js']);

  const recorderHtml = tpl
    .replace('<!--__INLINED_CORE_SCRIPTS__-->', scriptsHtml)
    .replace('/*__PAGE_HELPER_JSON__*/""', escapeInlineScript(JSON.stringify(helper)));

  const recorderOut = path.join(internalDir, 'recorder.html');
  fs.writeFileSync(recorderOut, recorderHtml, 'utf8');

  // .bat 纯 ASCII + CRLF（避免中文 Windows CMD 编码乱码）
  const batSrc = fs.readFileSync(path.join(root, 'phase2-cdp', 'launcher', 'start_recorder.bat'), 'utf8');
  fs.writeFileSync(path.join(pkgDir, '点我开始录制.bat'), toCrlf(batSrc), 'ascii');

  // .ps1 与 网址配置.txt 必须带 UTF-8 BOM + CRLF（确保 Win10/Win11 PowerShell 5.1 与记事本中文零乱码）
  const ps1Src = fs.readFileSync(path.join(root, 'phase2-cdp', 'launcher', 'launch.ps1'), 'utf8').replace(/^\uFEFF/, '');
  fs.writeFileSync(path.join(internalDir, 'launch.ps1'), '\uFEFF' + toCrlf(ps1Src), 'utf8');

  const cfgSrc = fs.readFileSync(path.join(root, 'phase2-cdp', 'launcher', 'url_config.txt'), 'utf8').replace(/^\uFEFF/, '');
  fs.writeFileSync(path.join(pkgDir, '网址配置.txt'), '\uFEFF' + toCrlf(cfgSrc), 'utf8');

  console.log(`Built one-click recorder package -> ${pkgDir} (recorder.html ${(Buffer.byteLength(recorderHtml, 'utf8') / 1024).toFixed(1)} KB)`);
  return pkgDir;
}

// 2. 备用方案：给技术人员远程操作或极严禁脚本电脑用的单文件离线 HAR 脱敏工具（capture/dist/har2aipack.html）
export function buildHarFallbackHtml() {
  const tplPath = path.join(root, 'phase1-har', 'har2aipack.template.html');
  const snippetPath = path.join(root, 'phase1-har', 'dom_snap_snippet.js');
  const distDir = path.join(root, 'dist');
  const outPath = path.join(distDir, 'har2aipack.html');

  const tpl = fs.readFileSync(tplPath, 'utf8');
  const snippet = fs.readFileSync(snippetPath, 'utf8');
  const scriptsHtml = inlineScripts([...sharedCoreFiles, 'phase1-har/har_adapter.js']);

  const html = tpl
    .replace('<!--__INLINED_CORE_SCRIPTS__-->', scriptsHtml)
    .replace('/*__DOM_SNAP_SNIPPET_JSON__*/""', escapeInlineScript(JSON.stringify(snippet)));

  fs.mkdirSync(distDir, { recursive: true });
  fs.writeFileSync(outPath, html, 'utf8');
  console.log(`Built fallback HAR sanitizer -> ${outPath} (${(Buffer.byteLength(html, 'utf8') / 1024).toFixed(1)} KB)`);
  return outPath;
}

buildOneClickRecorderPackage();
buildHarFallbackHtml();
