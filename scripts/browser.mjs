// Launch Playwright's windowless headless shell. Never use the system Chrome: even in
// headless mode it can appear on the user's display.
import { chromium } from 'playwright-core';
import { existsSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

function headlessShell() {
  const root = join(homedir(), 'Library/Caches/ms-playwright');
  if (!existsSync(root)) return undefined;
  for (const d of readdirSync(root).filter((x) => x.startsWith('chromium_headless_shell-')).sort().reverse()) {
    for (const sub of readdirSync(join(root, d))) {
      const exe = join(root, d, sub, 'chrome-headless-shell');
      if (existsSync(exe)) return exe;
    }
  }
  return undefined;
}

export const launch = () => chromium.launch({ headless: true, executablePath: headlessShell() });
