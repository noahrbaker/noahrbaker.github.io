// Headless smoke test of the sustained-strategies panel (needs `npx vite preview --port 4173`).
//   node scripts/smoke_tv.mjs [outdir]
import { launch } from './browser.mjs';
const S = process.argv[2] ?? '.';
const b = await launch();
const p = await b.newPage({ viewport: { width: 1500, height: 1300 } });
const e = []; p.on('pageerror', (x) => e.push(x.message)); p.on('console', (m) => m.type() === 'error' && e.push(m.text()));
const node = (t) => p.locator('svg.dag-canvas g.node').filter({ has: p.locator('text.node-label', { hasText: new RegExp(`^${t}$`) }) });
const tv = p.locator('.tv');
const runTV = async () => {
  await tv.getByRole('button', { name: /Run simulation|Run again/ }).click();
  await p.waitForFunction(() => { const el = document.querySelector('.tv'); return el && el.querySelector('table.metrics:not(.strategies)') && !el.textContent.includes('Simulating'); }, null, { timeout: 120000 });
};
const rows = async () => (await tv.locator('table.metrics:not(.strategies) tbody').innerText()).replace(/\t/g, ' | ');
await p.goto('http://localhost:4173/tools/daggl/'); await p.waitForSelector('svg.dag-canvas');

await p.selectOption('.scenario-pick select', 'timevarying'); await p.waitForTimeout(300);
console.log('verdict:', (await tv.locator('.verdict').innerText()).replace(/\s+/g, ' '));
await runTV();
console.log('truth line:', (await tv.locator('p.small', { hasText: 'True' }).first().innerText()).replace(/\s+/g, ' '));
console.log('RR rows:\n' + await rows());
await p.getByRole('button', { name: 'RR', exact: true }).first().click();
console.log('after RR click:\n' + await rows());
await tv.screenshot({ path: `${S}/tv-classic.png` });

// Dynamic strategy via the editor.
await p.selectOption('.scenario-pick select', 'dynamic'); await p.waitForTimeout(300);
await p.getByLabel('Strategy 1 at A0').selectOption('0');
await p.getByLabel('Strategy 1 at A1').selectOption({ label: 'treat if L1 = 1' });
await p.getByLabel('Strategy 1 at A2').selectOption({ label: 'treat if L2 = 1' });
console.log('strategy names:', (await tv.locator('p.small').first().innerText()).replace(/\s+/g, ' '));
await runTV();
console.log('dynamic rows:\n' + await rows());

// Survival: events and censoring.
await p.selectOption('.scenario-pick select', 'survival'); await p.waitForTimeout(300);
console.log('survival verdict:', (await tv.locator('.verdict').innerText()).replace(/\s+/g, ' '));
await runTV();
console.log('survival rows:\n' + await rows());
await p.evaluate(() => window.scrollTo(0, 0)); await node('D1').click(); await p.waitForTimeout(200);
await p.getByLabel(/Earlier occurrence of Y/).uncheck(); await p.waitForTimeout(300);
console.log('after unticking D1:', (await tv.locator('.verdict').innerText()).replace(/\s+/g, ' '));
await p.selectOption('.scenario-pick select', 'dynamic'); await p.selectOption('.scenario-pick select', 'survival'); await p.waitForTimeout(300);
await p.evaluate(() => window.scrollTo(0, 0)); await node('Y').click(); await p.waitForTimeout(200);
console.log('equation:', await p.locator('.inspector .eq').innerText());

// Menu exports appear.
await p.getByRole('button', { name: /Share \/ Export/ }).click();
console.log('menu:', (await p.locator('[role=menuitem]').allTextContents()).join(' | '));
await tv.screenshot({ path: `${S}/tv-survival.png` });
console.log('errors:', e.length ? e.join(' || ') : 'none');
await b.close();
