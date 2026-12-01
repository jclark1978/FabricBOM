#!/usr/bin/env node
// Load the built page in Chromium, open every configurator, and fail on any
// page error not in KNOWN_UPSTREAM (errors the original upstream page throws
// on its own too). Also checks every inline on* handler in every configurator
// still calls functions that exist after the builder's renaming.
// Usage: node smoke-test.js <built.html>
const { chromium } = require('playwright');
const path = require('path');

const KNOWN_UPSTREAM = [
  // products/fortiweb-bomgen.html calls onHwChange() before `const ADDONS` is
  // declared; the standalone upstream page throws this too.
  "Cannot access 'ADDONS' before initialization",
];

(async () => {
  const file = path.resolve(process.argv[2] || 'dist/fabricbom-artifact.html');
  const browser = await chromium.launch();
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  const failedLoads = [];
  page.on('requestfailed', r => failedLoads.push(r.url().split('/').slice(-2).join('/')));
  await page.goto('file://' + file);
  await page.waitForTimeout(1500);

  const result = await page.evaluate(async () => {
    const out = { products: 0, empty: [], missingHandlers: [] };
    const pf = document.getElementById('pf');
    pf.style.display = 'block';
    const builtins = new Set(['if', 'return', 'function', 'typeof', 'alert', 'confirm', 'event', 'this', 'document', 'window', 'parseInt', 'parseFloat', 'Number', 'String', 'Math', 'setTimeout', 'encodeURIComponent']);
    for (const key of Object.keys(window.PRODUCTS)) {
      out.products++;
      loadConfigurator(pf, key);
      await new Promise(r => setTimeout(r, 150)); // let the product's own short timers finish, as a real click would
      const node = pf.firstElementChild;
      if (!node || node.innerText.trim().length < 50) out.empty.push(key);
      for (const el of node ? node.querySelectorAll('*') : []) {
        for (const attr of el.getAttributeNames().filter(a => /^on/.test(a))) {
          const code = el.getAttribute(attr);
          for (const m of code.matchAll(/(?<![.\w$])([A-Za-z_$][\w$]*)\s*\(/g)) {
            if (!builtins.has(m[1]) && typeof window[m[1]] !== 'function') out.missingHandlers.push(`${key}: ${attr}="${code}" -> ${m[1]}`);
          }
        }
      }
    }
    return out;
  });

  // end to end: configure a FortiGate, generate, add to the Project BOM
  const e2e = await page.evaluate(async () => {
    const pf = document.getElementById('pf');
    loadConfigurator(pf, 'products/fortigate-bomgen.html');
    const before = cart.length;
    const fn = n => window[n + '__fortigate'] || window[n];
    fn('selectModel')('90G');
    const bundle = document.getElementById('f-bundle');
    bundle.value = [...bundle.options].map(o => o.value).find(v => v) || '';
    bundle.dispatchEvent(new Event('change'));
    fn('addToProjectBOM')();
    await new Promise(r => setTimeout(r, 300));
    const added = cart[cart.length - 1];
    return { added: cart.length - before, product: added && added.product, rows: added && added.rows && added.rows.length };
  });
  console.log('e2e FortiGate 90G add:', JSON.stringify(e2e));
  await page.waitForTimeout(500);
  await browser.close();

  const unexpected = errors.filter(e => !KNOWN_UPSTREAM.some(k => e.includes(k)));
  const missing = [...new Set(result.missingHandlers)];
  console.log(`opened ${result.products} configurators; empty: ${result.empty.length}; page errors: ${errors.length} (${unexpected.length} unexpected); missing handlers: ${missing.length}`);
  const fails = [
    ...(e2e.added === 1 && e2e.product === 'FortiGate' && e2e.rows > 0 ? [] : ['FortiGate 90G did not reach the Project BOM: ' + JSON.stringify(e2e)]),
    ...failedLoads.map(u => 'resource failed to load: ' + u),
    ...result.empty.map(k => 'configurator rendered empty: ' + k),
    ...unexpected.map(e => 'page error: ' + e),
    ...missing.slice(0, 20).map(m => 'handler not found: ' + m),
  ];
  if (fails.length) { console.error('SMOKE TEST FAILED:\n- ' + fails.join('\n- ')); process.exit(3); }
  console.log('smoke test passed');
})().catch(e => { console.error(e); process.exit(4); });
