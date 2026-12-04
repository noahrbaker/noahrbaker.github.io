// End-to-end smoke test against a running preview server (npm run build && npx vite preview --port 4173).
//   node scripts/smoke.mjs [outdir]
import { launch } from './browser.mjs';
const out = process.argv[2] ?? '.';
const base = 'http://localhost:4173';
const browser = await launch(); // windowless headless shell (see browser.mjs)
const page = await browser.newPage({ viewport: { width: 1500, height: 1300 }, colorScheme: 'light' });
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));

await page.goto(`${base}/tools/daggl/`);
await page.waitForSelector('table.metrics', { timeout: 20000 });
const crude = await page.locator('table.metrics tbody tr').first().innerText();
console.log('no adjustment, first row:', crude.replace(/\s+/g, ' '));
await page.screenshot({ path: `${out}/lab-confounding.png`, fullPage: true });

// Apply the minimal sufficient set {L} by clicking the chip, wait for re-run.
await page.getByTitle('Apply this adjustment set').filter({ hasText: '{L}' }).click();
await page.waitForSelector('.verdict.ok');
await page.waitForFunction(() => !document.querySelector('.stale-note') && !document.querySelector('.progress'), null, { timeout: 20000 });
await page.waitForTimeout(300);
console.log('adjusted for L:', (await page.locator('table.metrics tbody').innerText()).replace(/\t/g, ' | '));

// Click-and-hold opens the node menu; right-click too; Escape closes it.
const nodeL = page.locator('svg.dag-canvas g.node', { hasText: 'L' });
const nb = await nodeL.boundingBox();
await page.mouse.move(nb.x + nb.width / 2, nb.y + nb.height / 2);
await page.mouse.down();
await page.waitForTimeout(700);
await page.mouse.up();
console.log('hold opens menu:', await page.locator('.node-pop').isVisible());
await page.screenshot({ path: `${out}/lab-hold.png` });
await page.keyboard.press('Escape');
console.log('escape closes menu:', !(await page.locator('.node-pop').isVisible()));
await nodeL.click({ button: 'right' });
console.log('right-click opens menu:', await page.locator('.node-pop').isVisible());
await page.keyboard.press('Escape');
await nodeL.click();
console.log('quick click does not open menu:', !(await page.locator('.node-pop').isVisible()));

// Arrows: right-click opens a menu with an exact odds-ratio box.
const edgeAY = page.locator('svg.dag-canvas g.edge', { hasText: 'OR 1.5' });
await edgeAY.locator('.edge-hit').click({ button: 'right', force: true });
console.log('arrow right-click opens menu:', await page.locator('.node-pop').isVisible(), '|', await page.locator('.node-pop-h b').innerText());
const orBox = page.locator('.node-pop input.num-box');
await orBox.fill('2.37');
await orBox.press('Enter');
console.log('typed OR 2.37 -> edge label:', await page.locator('svg.dag-canvas text.edge-label', { hasText: '2.37' }).count() === 1);
await page.screenshot({ path: `${out}/lab-edge-menu.png` });
await page.keyboard.press('Escape');
// Arrow click-and-hold.
const eb = await page.locator('svg.dag-canvas g.edge', { hasText: 'OR 2.37' }).locator('.edge-hit').boundingBox();
await page.mouse.move(eb.x + eb.width * 0.3, eb.y + eb.height / 2);
await page.mouse.down(); await page.waitForTimeout(700); await page.mouse.up();
console.log('arrow hold opens menu:', await page.locator('.node-pop').isVisible());
await page.keyboard.press('Escape');

// Collapsible scenario card persists across reloads.
await page.locator('.card-toggle', { hasText: 'Confounding' }).click();
await page.reload();
await page.waitForSelector('svg.dag-canvas');
console.log('scenario card stays collapsed after reload:', await page.locator('.collapsible.scenario.closed').count() === 1);
await page.locator('.card-toggle', { hasText: 'Confounding' }).click();

// Arrow labels follow the types of both ends: make L continuous.
await page.locator('svg.dag-canvas g.node', { hasText: 'L' }).click({ button: 'right' });
await page.locator('.node-pop').getByRole('button', { name: 'Continuous' }).click();
await page.keyboard.press('Escape');
const labels = await page.locator('svg.dag-canvas text.edge-label').allTextContents();
console.log('edge labels after L -> continuous:', labels.join(' | '));
await page.locator('svg.dag-canvas g.node', { hasText: 'Y' }).click({ button: 'right' });
await page.locator('.node-pop').getByRole('button', { name: 'Continuous' }).click();
await page.keyboard.press('Escape');
console.log('edge labels after Y -> continuous:', (await page.locator('svg.dag-canvas text.edge-label').allTextContents()).join(' | '));
await page.screenshot({ path: `${out}/lab-types.png` });
await page.selectOption('.scenario-pick select', 'confounding');

// Collapse both side panels.
const widthBefore = (await page.locator('svg.dag-canvas').boundingBox()).width;
await page.locator('.panel-toggle.left').click();
await page.locator('.panel-toggle.right').click();
const widthAfter = (await page.locator('svg.dag-canvas').boundingBox()).width;
console.log(`canvas width ${Math.round(widthBefore)} -> ${Math.round(widthAfter)} with panels hidden`);
await page.screenshot({ path: `${out}/lab-collapsed.png` });
await page.locator('.panel-toggle.left').click();
await page.locator('.panel-toggle.right').click();

// Advanced mode + non-collapsibility preset.
await page.getByRole('button', { name: 'Advanced' }).click();
await page.selectOption('.scenario-pick select', 'noncollapse');
await page.getByRole('button', { name: '∅ (no adjustment)' }).waitFor();
await page.locator('svg.dag-canvas g.node', { hasText: 'L' }).click();
await page.getByLabel('Adjust for').check();
await page.waitForTimeout(600);
await page.waitForFunction(() => !document.querySelector('.stale-note') && !document.querySelector('.progress') && document.querySelector('table.metrics'), null, { timeout: 20000 });
await page.getByLabel('Effect scale', { exact: true }).getByRole('button', { name: 'OR', exact: true }).click();
console.log('noncollapse OR:', (await page.locator('table.metrics').innerText()).replace(/\t/g, ' | '));
await page.screenshot({ path: `${out}/lab-noncollapse-adv.png`, fullPage: true });

// Build a DAG by hand: blank canvas, add node via double-click, connect.
await page.selectOption('.scenario-pick select', 'blank');
const canvas = page.locator('svg.dag-canvas');
const box = await canvas.boundingBox();
await canvas.dblclick({ position: { x: box.width / 2, y: box.height * 0.15 } });
await page.getByRole('button', { name: 'Connect' }).click();
const nodes = page.locator('svg.dag-canvas g.node');
console.log('node count after dblclick:', await nodes.count());
await nodes.nth(2).click(); await nodes.nth(0).click();   // V3 → A
await nodes.nth(2).click(); await nodes.nth(1).click();   // V3 → Y
await nodes.nth(1).click(); await nodes.nth(2).click();   // Y → V3 would be a cycle
console.log('toast:', await page.locator('.toast').innerText().catch(() => '(none)'));
console.log('verdict:', (await page.locator('.verdict').innerText()).split('\n').slice(0, 2).join(' '));
console.log('minimal sets:', await page.locator('.chips').innerText());

// Scenario picker: Blank canvas comes before the Foundations group.
console.log('picker first entries:', await page.evaluate(() => {
  const sel = document.querySelector('.scenario-pick select');
  return [...sel.children].slice(0, 3).map((c) => (c.tagName === 'OPTGROUP' ? `[${c.label}]` : c.textContent)).join(' | ');
}));
// Grouped problems and panel order on a many-path diagram.
await page.selectOption('.scenario-pick select', 'butterfly');
await page.waitForSelector('.verdict.bad');
console.log('problems:', (await page.locator('.problems > li').allInnerTexts()).map((t) => t.split('\n')[0]).join(' || '));
console.log('right-panel headings:', (await page.locator('.col-right .card-toggle h2').allInnerTexts()).map((t) => t.replace(/\s*\(.*\)$/, '')).join(' > '));
await page.screenshot({ path: `${out}/lab-light.png`, fullPage: false });
// Theme toggle.
await page.locator('.theme-toggle').getByRole('button', { name: 'Dark' }).click();
console.log('theme attr:', await page.evaluate(() => document.documentElement.dataset.theme), 'bg:', await page.evaluate(() => getComputedStyle(document.body).backgroundColor));
await page.screenshot({ path: `${out}/lab-dark.png`, fullPage: false });
await page.reload();
console.log('theme after reload:', await page.evaluate(() => document.documentElement.dataset.theme));
await page.locator('.theme-toggle').getByRole('button', { name: 'Light' }).click();

// Undo / redo: delete a node, undo brings it back, redo removes it again; Ctrl+Z works too.
await page.selectOption('.scenario-pick select', 'confounding');
const count = () => page.locator('svg.dag-canvas g.node').count();
const before = await count();
await page.locator('svg.dag-canvas g.node', { hasText: 'L' }).click();
await page.keyboard.press('Delete');
const afterDelete = await count();
await page.getByRole('button', { name: 'Undo', exact: true }).click();
const afterUndo = await count();
await page.getByRole('button', { name: 'Redo', exact: true }).click();
const afterRedo = await count();
await page.keyboard.press('Control+z');
console.log(`undo/redo node counts: ${before} -> delete ${afterDelete} -> undo ${afterUndo} -> redo ${afterRedo} -> ctrl+z ${await count()}`);
// A drag is one undo step.
const nb2 = await page.locator('svg.dag-canvas g.node', { hasText: 'L' }).boundingBox();
const xBefore = nb2.x;
await page.mouse.move(nb2.x + nb2.width / 2, nb2.y + nb2.height / 2);
await page.mouse.down();
for (let k = 1; k <= 10; k++) await page.mouse.move(nb2.x + nb2.width / 2 + 8 * k, nb2.y + nb2.height / 2, { steps: 1 });
await page.mouse.up();
await page.keyboard.press('Escape');
await page.getByRole('button', { name: 'Undo', exact: true }).click();
console.log('drag undone in one step:', Math.abs((await page.locator('svg.dag-canvas g.node', { hasText: 'L' }).boundingBox()).x - xBefore) < 1);

// Share / Export menu and DAGitty round trip.
await page.getByRole('button', { name: /Share \/ Export/ }).click();
console.log('menu items:', (await page.locator('.menu [role=menuitem]').allInnerTexts()).join(' | '));
await page.getByRole('menuitem', { name: 'Export to DAGitty' }).click();
const code = await page.locator('.dagitty-code').inputValue();
console.log('dagitty export:', code.replace(/\s+/g, ' '));
await page.getByRole('button', { name: 'Close' }).click();
await page.getByRole('button', { name: /Share \/ Export/ }).click();
await page.getByRole('menuitem', { name: 'Import from DAGitty' }).click();
await page.locator('.dagitty-code').fill('dag { E [exposure] D [outcome] C [adjusted] U [latent] C -> E C -> D U -> C U -> D E -> D }');
await page.getByRole('button', { name: 'Import', exact: true }).click();
await page.waitForTimeout(300);
console.log('imported nodes:', (await page.locator('svg.dag-canvas g.node text.node-label').allTextContents()).join(','), '| verdict:', (await page.locator('.verdict').innerText()).split('\n').slice(0, 2).join(' '));
await page.locator('.toast').waitFor();
console.log('import toast:', await page.locator('.toast').innerText());
await page.getByRole('button', { name: /Share \/ Export/ }).click();
await page.getByRole('menuitem', { name: 'Import from DAGitty' }).click();
await page.locator('.dagitty-code').fill('dag { A -> B -> A }');
await page.getByRole('button', { name: 'Import', exact: true }).click();
console.log('bad import error:', await page.locator('.dagitty-modal [role=alert]').innerText());
await page.screenshot({ path: `${out}/lab-dagitty.png` });
await page.getByRole('button', { name: 'Close' }).click();
await page.keyboard.press('Control+z');
console.log('undo import restores scenario:', (await page.locator('svg.dag-canvas g.node text.node-label').allTextContents()).join(','));

// No-adjustment and bootstrap notes.
await page.selectOption('.scenario-pick select', 'confounding');
await page.waitForSelector('table.metrics', { timeout: 20000 });
await page.waitForFunction(() => !document.querySelector('.progress'), null, { timeout: 20000 });
console.log('notes:', (await page.locator('.result-body p.small.muted').allInnerTexts()).slice(0, 2).join(' || '));
console.log('canvas tip removed:', (await page.locator('.canvas-tip').count()) === 0);

// Mobile layout
const m = await browser.newPage({ viewport: { width: 390, height: 844 }, colorScheme: 'light' });
await m.goto(`${base}/tools/daggl/`);
await m.waitForSelector('table.metrics', { timeout: 20000 });
const overflow = await m.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
console.log('mobile horizontal overflow px:', overflow);
await m.screenshot({ path: `${out}/lab-mobile.png`, fullPage: false });
const h = await browser.newPage({ viewport: { width: 1300, height: 1000 }, colorScheme: 'light' });
await h.goto(base + '/');
await h.screenshot({ path: `${out}/hub.png`, fullPage: true });
await h.goto(base + '/glossary/#restriction');
await h.waitForSelector('.gloss-entry');
console.log('glossary entries:', await h.locator('.gloss-entry').count(), 'target:', await h.evaluate(() => document.querySelector('.gloss-entry.is-target')?.id));
await h.fill('.gloss-search input', 'collider');
console.log('glossary search "collider":', await h.locator('.gloss-entry').count());
await h.fill('.gloss-search input', '');
await h.screenshot({ path: `${out}/glossary.png`, fullPage: false });
console.log('errors:', errors.length ? errors : 'none');
await browser.close();
