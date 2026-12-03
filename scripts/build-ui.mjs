import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import esbuild from 'esbuild';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..');

const entryJs = path.join(root, 'ui', 'src', 'main.js');
const cssPath = path.join(root, 'ui', 'src', 'styles.css');
const tplPath = path.join(root, 'ui', 'src', 'template.html');
const distDir = path.join(root, 'ui', 'dist');
const outHtml = path.join(distDir, 'app.html');

const result = await esbuild.build({
  entryPoints: [entryJs],
  bundle: true,
  write: false,
  format: 'iife',
  platform: 'browser',
  target: ['es2022'],
  minify: true,
  define: {
    'process.env.NODE_ENV': '"production"',
  },
});

const jsCode = result.outputFiles[0].text;
const cssCode = fs.readFileSync(cssPath, 'utf8');
const template = fs.readFileSync(tplPath, 'utf8');

const html = template
  .replace('/*__INLINE_CSS__*/', () => cssCode)
  .replace('/*__INLINE_JS__*/', () => jsCode.replace(/<\/script>/gi, '<\\/script>'));

fs.mkdirSync(distDir, { recursive: true });
fs.writeFileSync(outHtml, html, 'utf8');
console.log(`Built ${outHtml} (${(Buffer.byteLength(html, 'utf8') / 1024).toFixed(1)} KiB)`);
