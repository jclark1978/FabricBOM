#!/usr/bin/env node
// Repack the FabricBOM static site into ONE self-contained index.html
// that runs inside a FortiAgent artifact frame (no iframes, no network,
// no storage).
// Usage: node build-artifact.js <repoDir> <outFile> [--commit <upstreamSha>]
// Builds, then runs every release check. Exits non-zero (and names the
// failed check) if any fails. On success it also writes BUILD_INFO.json and
// <outFile>.sha256 next to <outFile>.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const vm = require('vm');
const argv = process.argv.slice(2);
const ci = argv.indexOf('--commit');
const upstreamCommit = ci >= 0 ? argv.splice(ci, 2)[1] : 'unknown';
const [repoDir, outFile] = argv;
if (!repoDir || !outFile) { console.error('usage: node build-artifact.js <repoDir> <outFile> [--commit <sha>]'); process.exit(1); }
const read = p => fs.readFileSync(path.join(repoDir, p), 'utf8');

let html = read('index.html');
const xlsx = read('js/xlsx.mini.min.js');

// top-level const/let/class names in the shell; product scripts sharing the window
// must not redeclare these (SyntaxError at append time)
const shellJs = [...html.matchAll(/<script(?![^>]*src)[^>]*>([\s\S]*?)<\/script>/gi)].map(m => m[1]).join('\n');
const shellTop = new Set();
// (filled after topNames is defined)

// ---- sidebar product icons: inline the forti-icons SVGs as data URIs ----
const iconDir = path.join(repoDir, 'forti-icons');
const icons = {};
if (fs.existsSync(iconDir)) for (const f of fs.readdirSync(iconDir).filter(f => f.endsWith('-white.svg')))
  icons[f.replace(/-white\.svg$/, '')] = 'data:image/svg+xml;base64,' + fs.readFileSync(path.join(iconDir, f)).toString('base64');
const iconByLower = Object.fromEntries(Object.entries(icons).map(([k, v]) => [k.toLowerCase(), v]));
// configurator CSS/HTML point at ../forti-icons/<Name>-white.svg (any case)
let iconMisses = [];
const inlineIcons = text => text.replace(/(?:\.\.\/)?forti-icons\/([^'")\s][^'")]*?)-white\.svg/g, (m, name) => {
  const hit = iconByLower[name.toLowerCase()] || iconByLower[name.split(' ')[0].toLowerCase()];
  if (!hit) { iconMisses.push(name); return m; }
  return hit;
});

// ---- extract products ----
const catalog = [...html.matchAll(/\{\s*file:\s*'([^']+)'/g)].map(m => m[1]);
const unique = [...new Set(catalog)].filter(f => fs.existsSync(path.join(repoDir, 'products', f)));
console.log('products found:', unique.length);
// top-level declared names, including every name in `let a = 1, b = 2;`
function topNames(code) {
  const names = new Set();
  for (const m of code.matchAll(/(?:^|\n)(class|function\*?|async\s+function)\s+([A-Za-z_$][\w$]*)/g)) names.add(m[2]);
  for (const m of code.matchAll(/(?:^|\n)(?:const|let|var)\s+/g)) {
    let i = m.index + m[0].length, depth = 0, expectName = true;
    while (i < code.length) {
      const c = code[i];
      if (c === '"' || c === "'" || c === '`') { const q = c; i++; while (i < code.length && code[i] !== q) { if (code[i] === '\\') i++; i++; } i++; continue; }
      if (c === '/' && code[i + 1] === '/') { while (i < code.length && code[i] !== '\n') i++; continue; }
      if (c === '/' && code[i + 1] === '*') { i = code.indexOf('*/', i + 2); if (i < 0) break; i += 2; continue; }
      if ('([{'.includes(c)) depth++;
      else if (')]}'.includes(c)) depth--;
      else if (depth === 0 && c === ';') break;
      else if (depth === 0 && c === ',') { expectName = true; i++; continue; }
      if (expectName && depth === 0 && /[A-Za-z_$]/.test(c)) {
        const id = code.slice(i).match(/^[A-Za-z_$][\w$]*/)[0];
        names.add(id); i += id.length; expectName = false; continue;
      }
      if (expectName && !/\s/.test(c)) expectName = false; // destructuring etc.: leave alone
      i++;
    }
  }
  return names;
}
const productJs = f => [...read('products/' + f).matchAll(/<script(?![^>]*(?:type|src))[^>]*>([\s\S]*?)<\/script>/gi)].map(m => m[1]).join('\n');
for (const n of topNames(shellJs)) shellTop.add(n);
const nameCount = {};
for (const f of unique) for (const n of topNames(productJs(f))) nameCount[n] = (nameCount[n] || 0) + 1;
let renamed = 0;
const products = {};
for (const f of unique) {
  const src = read('products/' + f);
  const css = [...src.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/gi)].map(m => m[1]).join('\n');
  const js  = [...src.matchAll(/<script(?![^>]*(?:type|src))[^>]*>([\s\S]*?)<\/script>/gi)].map(m => m[1]);
  let body  = (src.match(/<body[^>]*>([\s\S]*?)<\/body>/i) || [,''])[1];
  body = body.replace(/<script(?![^>]*type)[^>]*>[\s\S]*?<\/script>/gi, '').replace(/<script[^>]*src[^>]*>[\s\S]*?<\/script>/gi, '').replace(/<style[\s\S]*?<\/style>/gi, '');
  // products that keep their fabricbom-page-meta JSON in <head> still need it in the DOM
  const head = (src.match(/<head[^>]*>([\s\S]*?)<\/head>/i) || [,''])[1];
  for (const m of head.matchAll(/<script[^>]*type=["']application\/json["'][^>]*>[\s\S]*?<\/script>/gi)) {
    const id = (m[0].match(/id=["']([^"']+)["']/) || [])[1];
    if (id && !body.includes('id="' + id + '"') && !body.includes("id='" + id + "'")) body = m[0] + '\n' + body;
  }
  // rename top-level names that collide with the shell or with another
  // product: all configurators share one window, so a second product would
  // otherwise throw 'already declared' or silently replace the first one's
  // functions. Renamed in the code and in inline on* handlers only.
  const clashes = [...topNames(js.join('\n'))].filter(n => shellTop.has(n) || nameCount[n] > 1);
  if (clashes.length) {
    const sfx = '__' + f.replace(/-bomgen.*|\.html$/g, '').replace(/[^\w]/g, '_');
    for (const name of clashes) {
      const re = new RegExp('(?<![.\\w$])' + name.replace(/\$/g, '\\$') + '(?![\\w$])', 'g');
      // leave a name alone when it is a whole string literal ('MODELS'), not code
      const sub = (m, off, str) => (/['"`]/.test(str[off - 1] || '') && str[off - 1] === str[off + m.length]) ? m : name + sfx;
      for (let i = 0; i < js.length; i++) js[i] = js[i].replace(re, sub);
      body = body.replace(/(\son\w+\s*=\s*)("[^"]*"|'[^']*')/gi, (m, a, v) => a + v.replace(re, (mm, off) => name + sfx));
    }
    renamed += clashes.length;
  }
  // products now share the shell's window: they are always 'embedded', and
  // the parent's objects are this window's (the shell's `let cart` is a
  // global binding, not a window property, so name it directly)
  for (let i = 0; i < js.length; i++) js[i] = js[i]
    .replace(/(?:window\.parent\s*&&\s*)?window\.parent\s*!==\s*window\b/g, 'true')
    .replace(/window\.self\s*!==\s*window\.top/g, 'true')
    .replace(/window\.parent\.cart\b/g, 'cart')
    .replace(/window\.parent\.postMessage/g, 'window.postMessage');
  products['products/' + f] = { css: inlineIcons(css), html: inlineIcons(body), js: js.map(inlineIcons) };
}

// ---- scope product CSS to .pbody-<i> wrappers ----
function scopeCSS(css, scope) {
  css = css.replace(/\/\*[\s\S]*?\*\//g, '');
  let out = '';
  function processBlock(text) {
    let pos = 0;
    while (pos < text.length) {
      const brace = text.indexOf('{', pos);
      if (brace === -1) { out += text.slice(pos); return; }
      const selector = text.slice(pos, brace).trim();
      let depth = 1, j = brace + 1;
      while (j < text.length && depth) { if (text[j] === '{') depth++; else if (text[j] === '}') depth--; j++; }
      const bodyText = text.slice(brace + 1, j - 1);
      if (/^@(media|supports|document|layer)/i.test(selector)) {
        out += selector + '{'; processBlock(bodyText); out += '}';
      } else if (selector.startsWith('@')) {
        out += selector + '{' + bodyText + '}';
      } else {
        const scoped = selector.split(',').map(s => {
          s = s.trim();
          if (!s) return s;
          if (s.includes(scope)) return s;
          s = s.replace(/:root/g, scope).replace(/(^|[\s>+~,])body(?![\w-])/, '$1' + scope);
          return s.startsWith(scope) ? s : scope + ' ' + s;
        }).join(', ');
        out += scoped + '{' + bodyText + '}';
      }
      pos = j;
    }
  }
  processBlock(css);
  return out;
}
console.log('renamed', renamed, 'shared top-level names across products');
const productEntries = Object.entries(products);
productEntries.forEach(([key, doc], i) => { doc.css = scopeCSS(doc.css, '.pbody-' + i); doc.scope = 'pbody-' + i; });

// ---- shim: storage, indexedDB, fetch, parent.postMessage ----
const shim = `<script>
(function () {
  function memStorage() {
    const m = new Map();
    return { getItem: k => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)),
      removeItem: k => m.delete(k), clear: () => m.clear(), key: i => [...m.keys()][i] ?? null,
      get length() { return m.size; } };
  }
  try { Object.defineProperty(window, 'localStorage', { value: memStorage(), configurable: true }); } catch (_) {}
  try { Object.defineProperty(window, 'sessionStorage', { value: memStorage(), configurable: true }); } catch (_) {}
  const stores = { datasets: new Map() };
  function req(resultFn) {
    const r = { onsuccess: null, onerror: null, onupgradeneeded: null, result: null, error: null };
    setTimeout(() => {
      try { if (r.onupgradeneeded) r.onupgradeneeded({ target: { result: fakeDb } }); r.result = resultFn(); r.onsuccess && r.onsuccess({ target: r }); }
      catch (e) { r.error = e; r.onerror && r.onerror({ target: r }); }
    }, 0);
    return r;
  }
  const fakeStore = {
    get: k => req(() => stores.datasets.get(k)),
    put: rec => req(() => { stores.datasets.set(rec.key, rec); return rec.key; }),
    delete: k => req(() => { stores.datasets.delete(k); }),
    getAll: () => req(() => [...stores.datasets.values()])
  };
  const fakeDb = {
    objectStoreNames: { contains: n => n === 'datasets' },
    createObjectStore: () => fakeStore, deleteObjectStore: () => {},
    transaction: () => ({ objectStore: () => fakeStore, set oncomplete(f) { setTimeout(f, 0); }, set onerror(_) {} })
  };
  window.__idb = { open: () => req(() => fakeDb) };
  try { window.indexedDB = window.__idb; } catch (_) {}
  window.fetch = async () => ({ ok: true, status: 200, json: async () => null, text: async () => '', headers: { get: () => null } });
})();
window.PRODUCTS = ${JSON.stringify(products).replace(/<\/script/gi, '<\\/script')};
const _productCache = {};
function loadConfigurator(container, pathKey) {
  let node = _productCache[pathKey];
  if (!node) {
    const doc = window.PRODUCTS[pathKey];
    node = document.createElement('div');
    node.className = 'pbody ' + (doc ? doc.scope : 'pbody-missing');
    node.innerHTML = doc ? doc.html : '<div style="padding:24px;color:#C0392B;">This configurator is not in the bundled copy.</div>';
    container.replaceChildren(node);
    _productCache[pathKey] = node;
    if (doc) {
      if (!document.getElementById('pcss-' + doc.scope)) {
        const st = document.createElement('style');
        st.id = 'pcss-' + doc.scope; st.textContent = doc.css; document.head.appendChild(st);
      }
      // the page's load events fired long ago: collect the product's
      // DOMContentLoaded/load handlers while its scripts run, then call them
      const later = [], wAdd = window.addEventListener, dAdd = document.addEventListener;
      const grab = orig => function (type, fn, opts) {
        if (type === 'DOMContentLoaded' || type === 'load') { later.push(fn); return; }
        return orig.call(this, type, fn, opts);
      };
      window.addEventListener = grab(wAdd); document.addEventListener = grab(dAdd);
      try {
        for (const code of doc.js) {
          const s = document.createElement('script');
          s.textContent = code;
          document.body.appendChild(s);
        }
      } finally { window.addEventListener = wAdd; document.addEventListener = dAdd; }
      for (const fn of later) { try { fn.call(window, new Event('load')); } catch (e) { setTimeout(() => { throw e; }); } }
    }
  }
  // only the open configurator stays in the document: products reuse element
  // ids, so a hidden one would answer the open one's getElementById calls
  if (container.firstElementChild !== node) container.replaceChildren(node);
  node.style.display = 'block';
  container.dataset.loaded = pathKey;
}
</script>`;

const iconPathBefore = 'src="forti-icons/${name}-white.svg"';
const iconPathAfter = 'src="${(window.__ICONS || {})[name] || \'\'}"';
const iconRewrite = html.includes(iconPathBefore);
html = html.split(iconPathBefore).join(iconPathAfter);
html = html.replace(/<head>/i, () => '<head>\n<script>window.__ICONS = ' + JSON.stringify(icons) + ';</script>');

// ---- patch shell ----
html = html.replace('<script src="js/xlsx.mini.min.js"></script>', () => '<script>\n' + xlsx + '\n</script>');
html = html.replace(/<head>/i, () => '<head>\n' + shim);
html = html.replace(/<iframe id="pf"[^>]*><\/iframe>/i, () => '<div id="pf" style="display:none;" title="Product BOM Generator"></div>');
html = html.replace(/<iframe id="sku-frame"[^>]*><\/iframe>/i, () => '<div id="sku-frame" title="Add Custom SKU"></div>');
html = html.split("'serviceWorker' in navigator").join('false');
html = html.split('indexedDB.open').join('(window.__idb||window.indexedDB).open');
html = html.replace(/<link rel="(icon|apple-touch-icon|manifest|alternate)"[^>]*>\n?/g, '');
// artifact frames: letting the configurator panes scroll (iframes used to scroll on their own)
html = html.replace('#pf{border:none;width:100%;flex:1;}', '#pf{border:none;width:100%;flex:1;overflow:auto;min-height:0;}');
html = html.replace('#sku-box iframe{flex:1;border:none;width:100%;display:block;}', '#sku-box iframe,#sku-frame{flex:1;border:none;width:100%;display:block;overflow:auto;min-height:0;}');
html = html.replace('f.src = path;', 'loadConfigurator(f, path);');
html = html.replace(/frame\.src\.includes\(/g, "(frame.dataset.loaded||'').includes(");
html = html.split("frame.src = 'products/custom-sku-bomgen-mobile.html';").join("loadConfigurator(frame, 'products/custom-sku-bomgen-mobile.html');");
html = html.replace("frame.addEventListener('load', function onLoad() { frame.removeEventListener('load', onLoad); doLoad(); });", "doLoad();");
html = html.replace(/frame\.contentWindow\./g, 'window.');

// ---- release checks: fail loudly rather than ship a gutted app ----
const fails = [];
const check = (ok, msg) => { if (!ok) fails.push(msg); };
const MIN_PRODUCTS = 30, MIN_BYTES = 1500000, MAX_BYTES = 4 * 1024 * 1024;
check(unique.length >= MIN_PRODUCTS, `products found ${unique.length} < ${MIN_PRODUCTS}: upstream catalog layout changed`);
check(html.length >= MIN_BYTES, `output ${html.length} bytes < ${MIN_BYTES}: build looks gutted`);
check(Buffer.byteLength(html) <= MAX_BYTES, 'output exceeds the 4 MiB artifact file limit');
check(!/<iframe/i.test(html), 'an <iframe> survived: update the #pf / #sku-frame regexes');
check(!html.includes("'serviceWorker' in navigator"), 'serviceWorker probe rewrite missing');
check(html.includes('(window.__idb||window.indexedDB).open'), 'indexedDB.open rewrite missing');
check(html.includes('loadConfigurator(f, path);'), "shell 'f.src = path;' rewrite missing");
check(!iconMisses.length, 'configurator icons with no matching forti-icons file: ' + [...new Set(iconMisses)].join(', '));
check(iconRewrite && Object.keys(icons).length >= 20, `product icons not inlined (${Object.keys(icons).length} found, path rewrite ${iconRewrite ? 'ok' : 'missing'})`);
check(!/<script[^>]+src=/i.test(html), 'an external <script src> remains');
check(!/@import\s+url\(/i.test(html), 'a CSS @import remains (artifact save refuses it)');
// every inline shell script must parse
const inline = [...html.matchAll(/<script(?![^>]*(?:src|type=["']application\/json))[^>]*>([\s\S]*?)<\/script>/gi)].map(m => m[1]);
inline.forEach((code, i) => { try { new vm.Script(code, { filename: 'inline-' + i }); } catch (e) { fails.push(`inline script ${i} does not parse: ${e.message}`); } });
// product scripts only run on click, so parse them here; they must carry no
// JSON data, and products that read fabricbom-page-meta need it in their DOM
for (const [key, doc] of Object.entries(products)) {
  doc.js.forEach((code, i) => {
    if (/^\s*\{\s*"/.test(code)) { fails.push(`${key} script ${i} is JSON data, not code`); return; }
    try { new vm.Script(code, { filename: key + '#' + i }); } catch (e) { fails.push(`${key} script ${i} does not parse: ${e.message}`); }
  });
  if (doc.js.some(c => /window\.parent\b|(?<![.\w])parent\.postMessage/.test(c))) fails.push(`${key} still references window.parent: add a rewrite for the new pattern`);
  if (doc.js.some(c => /['"]fabricbom-page-meta['"]/.test(c)))
    check(/id=["']fabricbom-page-meta["']/.test(doc.html), `${key} reads fabricbom-page-meta but the block is not in its html`);
}
if (fails.length) { console.error('BUILD FAILED, ' + fails.length + ' check(s):\n- ' + fails.join('\n- ')); process.exit(2); }

fs.writeFileSync(outFile, html);
const sha256 = crypto.createHash('sha256').update(html).digest('hex');
const outDir = path.dirname(outFile), base = path.basename(outFile);
fs.writeFileSync(path.join(outDir, base + '.sha256'), `${sha256}  ${base}\n`);
const info = { upstream_repo: 'msalty/FabricBOM', upstream_commit: upstreamCommit,
  built_at: new Date().toISOString(), products: unique.length, bytes: Buffer.byteLength(html), sha256 };
fs.writeFileSync(path.join(outDir, 'BUILD_INFO.json'), JSON.stringify(info, null, 2) + '\n');
console.log('all checks passed; wrote', outFile, info.bytes, 'bytes, sha256', sha256);
