// Drives a hidden Chrome or Edge over its debugging socket. Used to take
// pictures of a scene and to time it. No packages needed.

import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const env = process.env;
const PLACES = [
  env.HEWN_BROWSER,
  `${env.ProgramFiles}\\Google\\Chrome\\Application\\chrome.exe`,
  `${env['ProgramFiles(x86)']}\\Microsoft\\Edge\\Application\\msedge.exe`,
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser',
];

const FLAGS = {
  fast: ['--force_high_performance_gpu'],
  low: ['--force_low_power_gpu'],
  none: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
};

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

/** Opens `file`, runs fn({ evaluate, screenshot }) and always closes the browser again. */
export async function withPage(file, { gpu = 'fast', width = 1280, height = 720 }, fn) {
  const exe = PLACES.find((p) => p && existsSync(p));
  if (!exe) throw new Error('No Chrome or Edge found. Set HEWN_BROWSER to its full path.');
  const profile = mkdtempSync(join(tmpdir(), 'hewn-'));
  const child = spawn(exe, [
    '--headless=new', '--remote-debugging-port=0', `--user-data-dir=${profile}`, '--no-first-run', '--no-default-browser-check',
    `--window-size=${width},${height}`, '--hide-scrollbars', '--force-device-scale-factor=1', ...FLAGS[gpu], 'about:blank',
  ], { stdio: 'ignore' });
  const exited = new Promise((r) => child.once('exit', r));
  let ws;
  try {
    const portFile = join(profile, 'DevToolsActivePort');
    for (let i = 0; i < 100 && !existsSync(portFile); i++) await wait(100);
    await wait(100);
    const port = readFileSync(portFile, 'utf8').split('\n')[0];
    const tabs = await (await fetch(`http://127.0.0.1:${port}/json`)).json();
    ws = new WebSocket(tabs.find((t) => t.type === 'page').webSocketDebuggerUrl);
    await new Promise((ok, no) => { ws.onopen = ok; ws.onerror = no; });
    let id = 0;
    const pending = new Map();
    ws.onmessage = (m) => {
      const r = JSON.parse(m.data);
      const p = pending.get(r.id);
      if (!p) return;
      pending.delete(r.id);
      r.error ? p.no(new Error(r.error.message)) : p.ok(r.result);
    };
    const send = (method, params = {}) => new Promise((ok, no) => {
      pending.set(++id, { ok, no });
      ws.send(JSON.stringify({ id, method, params }));
    });
    const evaluate = async (expression) => {
      const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
      if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
      return r.result.value;
    };
    await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
    await send('Page.navigate', { url: `${pathToFileURL(file)}${gpu === 'low' ? '?gpu=low' : ''}` });
    for (let i = 0; ; i++) {
      await wait(100);
      const s = await evaluate('window.hewnError ?? (window.hewn ? "ok" : "")');
      if (s === 'ok') break;
      if (s) throw new Error(`The page failed: ${s}`);
      if (i > 300) throw new Error('The page did not start within 30 seconds');
    }
    const screenshot = async () => Buffer.from((await send('Page.captureScreenshot', { format: 'png' })).data, 'base64');
    const result = await fn({ evaluate, screenshot });
    await send('Browser.close').catch(() => {});
    return result;
  } finally {
    ws?.close();
    if (child.exitCode === null) {
      await Promise.race([exited, wait(3000)]);
      if (child.exitCode === null) child.kill();
    }
    try { rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch {}
  }
}
