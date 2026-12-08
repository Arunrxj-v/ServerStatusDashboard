/**
 * Headless UI verification against a running dashboard + gateway.
 * Requires seeded telemetry; see README. Usage:
 *   DASHBOARD_URL=http://127.0.0.1:8670 SHOT_DIR=/tmp/homelab-shots npm run verify:ui
 */
import { chromium } from '@playwright/test';
import fs from 'node:fs';

const base = (process.env.DASHBOARD_URL || 'http://127.0.0.1:8670').replace(/\/+$/, '');
const shots = process.env.SHOT_DIR || '/tmp/homelab-web/shots';
fs.mkdirSync(shots, { recursive: true });

const browser = await chromium.launch({ headless: true });
const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
const page = await context.newPage();
const consoleErrors = [];
const badResponses = [];
page.on('console', (msg) => {
  if (msg.type() === 'error') consoleErrors.push(msg.text());
});
page.on('response', (res) => {
  if (res.status() >= 500) badResponses.push(`${res.status()} ${res.url()}`);
});

await page.goto(`${base}/`, { waitUntil: 'networkidle' });
await page.getByRole('button', { name: /Connect to gateway/i }).click();
await page.locator('#main').getByRole('heading', { name: 'Overview' }).first().waitFor({ timeout: 15000 });
await page.getByText('live updates').first().waitFor({ timeout: 15000 });
await page.waitForTimeout(1200);
await page.screenshot({ path: `${shots}/overview-desktop.png`, fullPage: true });

const checks = {
  homeServer: await page.getByText('Home Server').first().isVisible(),
  hpLaptop: await page.getByText('HP Laptop').first().isVisible(),
  liveUpdates: await page.getByText('live updates').first().isVisible(),
  charts: (await page.locator('.recharts-responsive-container').count()) >= 3,
  noHorizontalOverflow: !(await page.evaluate(
    () => document.documentElement.scrollWidth > document.documentElement.clientWidth + 1,
  )),
  noConsoleErrors: consoleErrors.length === 0,
  noBadResponses: badResponses.length === 0,
};

for (const [route, heading] of [
  ['Machines', 'Machines'],
  ['Analytics', 'Analytics'],
  ['Processes', 'Processes'],
  ['Docker', 'Docker'],
  ['Alerts', 'Alerts'],
  ['Settings', 'Settings'],
]) {
  await page.getByRole('link', { name: route }).click();
  await page.locator('#main').getByRole('heading', { name: heading }).first().waitFor();
  await page.waitForTimeout(300);
  await page.screenshot({ path: `${shots}/${route.toLowerCase()}-desktop.png`, fullPage: true });
}

await page.setViewportSize({ width: 390, height: 844 });
await page.goto(`${base}/`, { waitUntil: 'networkidle' });
await page.locator('#main').getByRole('heading', { name: 'Overview' }).first().waitFor();
await page.waitForTimeout(1000);
await page.screenshot({ path: `${shots}/overview-mobile.png`, fullPage: true });
checks.mobileNoOverflow = !(await page.evaluate(
  () => document.documentElement.scrollWidth > document.documentElement.clientWidth + 1,
));
await page.getByRole('button', { name: 'Open navigation' }).click();
checks.mobileDrawer = await page.getByRole('link', { name: 'Machines' }).isVisible();

const sessionCookie = (await context.cookies()).find((cookie) =>
  cookie.name.includes('homelab_dashboard_session'),
);
checks.sessionCookieHttpOnly = sessionCookie?.httpOnly === true;
checks.sessionCookieSameSiteStrict = sessionCookie?.sameSite === 'Strict';
checks.noTokensInBrowserStorage = await page.evaluate(() => {
  const dump = `${JSON.stringify(localStorage)} ${JSON.stringify(sessionStorage)}`;
  return !/access_token|refresh_token|client_secret|HOMELAB_WEB_CLIENT_SECRET/.test(dump);
});
checks.sessionCookieNotReadableByJs = !(await page.evaluate(() => document.cookie)).includes(
  'homelab_dashboard_session',
);

const cookieReport = sessionCookie
  ? {
      name: sessionCookie.name,
      httpOnly: sessionCookie.httpOnly,
      sameSite: sessionCookie.sameSite,
      secure: sessionCookie.secure,
      path: sessionCookie.path,
    }
  : null;
console.log(JSON.stringify({ base, checks, consoleErrors, badResponses, sessionCookie: cookieReport }, null, 2));
await browser.close();
if (Object.values(checks).some((value) => value !== true)) process.exit(1);
