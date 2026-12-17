// Selenium WebDriver smoke suite. Runs the same checks in every browser that works on this machine.
// Uses the real Vite dev server with FAKE Supabase/backend URLs (nothing live is reachable).
import { Builder, By, until } from 'selenium-webdriver';
import chrome from 'selenium-webdriver/chrome.js';
import firefox from 'selenium-webdriver/firefox.js';
import fs from 'node:fs';
import { startDev, waitUp, URL_ } from './devserver.mjs';

const BROWSERS = (process.env.QA_BROWSERS || 'chrome,firefox,safari').split(',');
const results = [];

// The app shows a ~2.3 s splash overlay on every full page load; wait for it to go before clicking.
const splashGone = (d) => d.wait(async () => (await d.findElements(By.css('.splash'))).length === 0, 10000);

const checks = [
  ['Landing: hero headline visible', async (d) => {
    await d.get(URL_ + '/');
    const h = await d.wait(until.elementLocated(By.xpath("//h2[contains(., 'Win real cash')]")), 15000);
    if (!(await h.isDisplayed())) throw new Error('hero not displayed');
  }],
  ['Landing: Play now CTA present', async (d) => {
    await d.wait(until.elementLocated(By.xpath("//button[contains(., 'Play now')]")), 10000);
  }],
  ['Landing: Poker/Rummy tiles disabled (coming soon)', async (d) => {
    const games = await d.findElements(By.css('button.game.soon'));
    if (games.length !== 2) throw new Error(`expected 2 coming-soon games, got ${games.length}`);
    for (const g of games) if (await g.isEnabled()) throw new Error('coming-soon game is clickable');
  }],
  ['Auth: /auth shows sign-in form', async (d) => {
    await d.get(URL_ + '/auth');
    await d.wait(until.elementLocated(By.xpath("//h1[contains(., 'Welcome back')]")), 15000);
    await d.findElement(By.id('phone')); await d.findElement(By.id('password'));
  }],
  ['Auth: empty submit shows validation', async (d) => {
    await splashGone(d);
    await d.findElement(By.css('button[type=submit]')).click();
    await d.wait(until.elementLocated(By.xpath("//*[contains(., 'Enter a valid 10-digit mobile number')]")), 5000);
  }],
  ['Auth: sign-up tab switches heading', async (d) => {
    await splashGone(d);
    await d.findElement(By.xpath("//button[@role='tab' and contains(., 'Sign up')]")).click();
    await d.wait(until.elementLocated(By.xpath("//h1[contains(., 'Create your account')]")), 5000);
  }],
  ['Guard: /wallet redirects anonymous user to /auth', async (d) => {
    await d.get(URL_ + '/wallet');
    await d.wait(until.urlContains('/auth'), 15000);
  }],
  ['Guard: unknown route falls back to home', async (d) => {
    await d.get(URL_ + '/no-such-page');
    await d.wait(async () => new URL(await d.getCurrentUrl()).pathname === '/', 10000);
  }],
];

function build(name) {
  const b = new Builder().forBrowser(name);
  if (name === 'chrome') b.setChromeOptions(new chrome.Options().addArguments('--headless=new', '--window-size=1280,800'));
  if (name === 'firefox') b.setFirefoxOptions(new firefox.Options().addArguments('-headless'));
  return b.build();
}

const dev = startDev();
try {
  await waitUp();
  for (const name of BROWSERS) {
    let d;
    try { d = await build(name); } catch (e) {
      results.push({ browser: name, status: 'SKIPPED', note: String(e.message).split('\n')[0] });
      console.log(`[${name}] SKIPPED: ${String(e.message).split('\n')[0]}`); continue;
    }
    let pass = 0; const fails = [];
    for (const [title, fn] of checks) {
      try { await fn(d); pass += 1; console.log(`[${name}] ✓ ${title}`); }
      catch (e) { fails.push(title); console.log(`[${name}] ✗ ${title}: ${String(e.message).split('\n')[0]}`); }
    }
    await d.quit();
    results.push({ browser: name, status: fails.length ? 'FAILED' : 'PASSED', pass, total: checks.length, fails });
  }
} finally { dev.kill(); }
fs.writeFileSync(new URL('../selenium/last-run.json', import.meta.url), JSON.stringify(results, null, 2));
console.log(JSON.stringify(results));
process.exit(results.some((r) => r.status === 'FAILED') ? 1 : 0);
