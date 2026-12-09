// Renders the five carousel slides to out/ as 2160 x 2160 PNG and JPG (quality 92).
// Run from the project folder: node marketing/carousel/render.mjs
import { chromium } from '@playwright/test';
import { mkdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const out = join(here, 'out');
const page = pathToFileURL(join(here, 'index.html')).href;

await mkdir(out, { recursive: true });
const browser = await chromium.launch();
const missing = new Set();
try {
  for (let n = 1; n <= 5; n += 1) {
    // a fresh page for each slide, so nothing carries over between them
    const tab = await browser.newPage({ viewport: { width: 1080, height: 1080 }, deviceScaleFactor: 2 });
    await tab.goto(`${page}?slide=${n}`, { waitUntil: 'load' });
    await tab.evaluate(() => window.carouselReady);
    const fontsOk = await tab.evaluate(() => ['Geist', 'Geist Mono', 'Geist Serif'].every((f) => document.fonts.check(`16px "${f}"`)));
    if (!fontsOk) throw new Error(`Slide ${n}: a font did not load`);
    for (const src of await tab.evaluate(() => [...document.querySelectorAll('.is-shown .photo.missing img')].map((i) => i.getAttribute('src')))) missing.add(src);
    const slide = tab.locator(`#slide-${n}`);
    await slide.screenshot({ path: join(out, `trackoja-carousel-${n}.png`) });
    await slide.screenshot({ path: join(out, `trackoja-carousel-${n}.jpg`), type: 'jpeg', quality: 92 });
    await tab.close();
    console.log(`slide ${n} rendered`);
  }
} finally {
  await browser.close();
}
if (missing.size) console.warn(`Missing images (flagged on the slides): ${[...missing].join(', ')}`);
