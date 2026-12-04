import { launch } from './browser.mjs';
const S = process.argv[2];
const b = await launch();
const p = await b.newPage({ viewport: { width: 1500, height: 1100 } });
const e = []; p.on('pageerror', (x) => e.push(x.message)); p.on('console', (m) => m.type() === 'error' && e.push(m.text()));
const node = (t) => p.locator('svg.dag-canvas g.node').filter({ has: p.locator('text.node-label', { hasText: new RegExp(`^${t.replace('*', '\\*')}$`) }) });
const labels = async () => (await p.locator('svg.dag-canvas text.edge-label').allTextContents()).join(' | ');
const done = () => p.waitForFunction(() => !document.querySelector('.progress') && !document.querySelector('.stale-note') && document.querySelector('.truth-line'), null, { timeout: 90000 });
await p.goto('http://localhost:4173/tools/daggl/'); await p.waitForSelector('svg.dag-canvas');
// Effect modification
await p.selectOption('.scenario-pick select', 'modification'); await p.waitForTimeout(300);
await p.getByRole('button', { name: 'Run simulation' }).click(); await done();
console.log('modifier table:', (await p.locator('.modifier').innerText()).replace(/\s+/g, ' '));
console.log('working models:', (await p.locator('.model-check').innerText()).replace(/\s+/g, ' '));
await p.locator('.modifier').scrollIntoViewIfNeeded(); await p.screenshot({ path: `${S}/n-mod.png` });
// Add an interaction to Y
await node('Y').click();
await p.locator('.interactions select').selectOption({ index: 1 }); await p.waitForTimeout(200);
await p.locator('.inter-row input.num-box').fill('0.15'); await p.locator('.inter-row input.num-box').press('Enter'); await p.waitForTimeout(200);
console.log('equation:', await p.locator('.inspector .eq').innerText());
await p.locator('.interactions').scrollIntoViewIfNeeded(); await p.screenshot({ path: `${S}/n-inter.png`, clip: { x: 0, y: 0, width: 360, height: 1100 } });
await p.getByRole('button', { name: 'Run simulation' }).click(); await done();
console.log('modifier after interaction:', (await p.locator('.modifier table').innerText()).replace(/\s+/g, ' '));
// Saturated models
await p.getByRole('button', { name: 'Advanced', exact: true }).click();
await p.locator('select').filter({ hasText: 'Saturated' }).selectOption('saturated');
await p.getByRole('button', { name: 'Run simulation' }).click(); await done();
console.log('working models (saturated):', (await p.locator('.model-check').innerText()).replace(/\s+/g, ' '));
// Mismeasured confounder
await p.selectOption('.scenario-pick select', 'mismeasured'); await p.waitForTimeout(300);
console.log('mismeasured labels:', await labels());
await p.getByRole('button', { name: 'Run simulation' }).click(); await done();
console.log('proxy note:', (await p.locator('.explain').first().innerText()).replace(/\s+/g, ' '));
await node('L*').click();
console.log('measurement panel:', (await p.locator('.inspector .measurement').innerText()).replace(/\s+/g, ' '));
const se = p.locator('.inspector .measurement input.num-box').first();
await se.fill('1'); await se.press('Enter');
const sp = p.locator('.inspector .measurement input.num-box').nth(1);
await sp.fill('1'); await sp.press('Enter'); await p.waitForTimeout(200);
console.log('labels after Se=Sp=1:', await labels());
await p.screenshot({ path: `${S}/n-meas.png`, clip: { x: 0, y: 0, width: 360, height: 1100 } });
// Add a mismeasured copy in the confounding scenario, and try an extra arrow into it
await p.selectOption('.scenario-pick select', 'confounding'); await p.waitForTimeout(300);
await p.getByRole('button', { name: 'Basic', exact: true }).click();
await node('L').click();
await p.getByRole('button', { name: /Add a mismeasured version/ }).click(); await p.waitForTimeout(300);
console.log('toast:', await p.locator('.toast').innerText().catch(() => 'none'));
console.log('labels:', await labels(), '| nodes:', (await p.locator('svg.dag-canvas text.node-label').allTextContents()).join(','));
console.log('errors', e);
await b.close();
