// Renders build/icon.svg to build/icon.png (1024x1024, transparent corners) with Playwright's Chromium.
// Usage: node scripts/render-icon.mjs   (needs the playwright package and an installed chromium)
import { createRequire } from 'node:module';
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');

const here = dirname(fileURLToPath(import.meta.url));
const buildDir = join(here, '..', 'build');
const svg = await readFile(join(buildDir, 'icon.svg'), 'utf8');

const browser = await chromium.launch();
try {
  const page = await browser.newPage({ viewport: { width: 1024, height: 1024 }, deviceScaleFactor: 1 });
  await page.setContent(`<!doctype html><html><head><style>html,body{margin:0;background:transparent}svg{display:block;width:1024px;height:1024px}</style></head><body>${svg}</body></html>`);
  await page.screenshot({ path: join(buildDir, 'icon.png'), omitBackground: true, clip: { x: 0, y: 0, width: 1024, height: 1024 } });
} finally {
  await browser.close();
}
console.log(join(buildDir, 'icon.png'));
