import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.dirname(fileURLToPath(import.meta.url));
const coreFiles = [
  'core/redactor.js',
  'core/filter.js',
  'core/html_slimmer.js',
  'core/zip_store.js',
  'core/compiler.js',
  'phase1-har/har_adapter.js',
];

function escapeInlineScript(code) {
  return String(code).replace(/<\/script/gi, '<\\/script');
}

export function buildSingleFileHtml() {
  const tplPath = path.join(root, 'phase1-har', 'har2aipack.template.html');
  const snippetPath = path.join(root, 'phase1-har', 'dom_snap_snippet.js');
  const distDir = path.join(root, 'dist');
  const outPath = path.join(distDir, 'har2aipack.html');

  const tpl = fs.readFileSync(tplPath, 'utf8');
  const snippet = fs.readFileSync(snippetPath, 'utf8');

  const scriptBlocks = coreFiles.map((rel) => {
    const code = fs.readFileSync(path.join(root, rel), 'utf8');
    return `<!-- ${rel} -->\n<script>\n${escapeInlineScript(code)}\n</script>`;
  });

  const html = tpl
    .replace('<!--__INLINED_CORE_SCRIPTS__-->', scriptBlocks.join('\n'))
    .replace('/*__DOM_SNAP_SNIPPET_JSON__*/""', escapeInlineScript(JSON.stringify(snippet)));

  fs.mkdirSync(distDir, { recursive: true });
  fs.writeFileSync(outPath, html, 'utf8');
  console.log(`Built ${outPath} (${(Buffer.byteLength(html, 'utf8') / 1024).toFixed(1)} KB)`);
  return outPath;
}

buildSingleFileHtml();
