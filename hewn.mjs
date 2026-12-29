#!/usr/bin/env node
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { compile } from './src/compile.mjs';
import { page } from './src/page.mjs';
import { reference } from './src/reference.mjs';

const ROOT = dirname(fileURLToPath(import.meta.url));
const [command, file, ...rest] = process.argv.slice(2);
const json = rest.includes('--json');
const opt = (k, d) => (rest.includes(k) ? rest[rest.indexOf(k) + 1] : d);

const HELP = `hewn check <scene.hewn>   find problems, build nothing
hewn build <scene.hewn>   write out/<scene>.html, one file that opens in any browser
hewn look  <scene.hewn>   build, then take pictures from several sides
                          (--eye x,y,z --target x,y,z adds a close-up)
hewn bench <scene.hewn>   build, then time it (--gpu fast | low | none, --size 1920x1080)
hewn reference            list everything the language has
Add --json for machine-readable output.`;

function show(result) {
  for (const p of result.problems) {
    console.error(`${file}:${p.line}:${p.column} ${p.severity} ${p.code}: ${p.message}${p.fix ? `\n    ${p.fix}` : ''}`);
  }
  if (!result.report) return;
  const r = result.report;
  console.log(`${r.title}: ${r.triangles.toLocaleString('en')} triangles, ${r.draws} draws, ${r.objects} objects, ${r.downloadKB} KB, compiled in ${(r.compileMs / 1000).toFixed(1)} s`);
  console.table(r.shapes.map((s) => ({ shape: s.shape, copies: s.copies, 'in view': s.triangles, 'levels of detail': s.levels.join(' > '), 'before simplify': s.beforeSimplify, detail: s.detail, size: s.size.join(' x ') })));
}

async function main() {
  if (command === 'reference') return console.log(reference());
  if (!['check', 'build', 'look', 'bench'].includes(command) || !file) {
    console.log(HELP);
    process.exitCode = command ? 1 : 0;
    return;
  }
  const result = await compile(readFileSync(file, 'utf8'), { cacheDir: join(ROOT, '.hewn-cache') });
  const out = { ok: result.ok, problems: result.problems, report: result.report };
  if (!json) show(result);
  if (!result.ok) process.exitCode = 1;
  else if (command !== 'check') {
    const name = basename(file).replace(/\.hewn$/, '');
    const dir = resolve('out');
    const html = join(dir, `${name}.html`);
    mkdirSync(dir, { recursive: true });
    writeFileSync(html, page(result));
    out.html = html;
    if (!json) console.log(html);
    const { withPage } = await import('./src/chrome.mjs');
    if (command === 'look') {
      out.pictures = await withPage(html, { width: 1280, height: 720 }, async ({ evaluate, screenshot }) => {
        const home = result.data.camera, b = result.report.bounds;
        const d = home.eye.map((v, i) => v - home.target[i]);
        const turn = (deg) => {
          const a = (deg * Math.PI) / 180;
          return [home.target[0] + d[0] * Math.cos(a) + d[2] * Math.sin(a), home.eye[1], home.target[2] + d[2] * Math.cos(a) - d[0] * Math.sin(a)];
        };
        const mid = [(b[0] + b[3]) / 2, 0, (b[2] + b[5]) / 2], span = Math.max(b[3] - b[0], b[5] - b[2]);
        const views = [['camera', home.eye, home.target], ['right', turn(90), home.target], ['back', turn(180), home.target], ['above', [mid[0], b[4] + span * 1.3, mid[2] + 0.01], mid]];
        if (opt('--eye')) views.push(['close', opt('--eye').split(',').map(Number), opt('--target', '0,0,0').split(',').map(Number)]);
        const files = [];
        for (const [n, eye, target] of views) {
          await evaluate(`document.querySelector('#hud').hidden = true, hewn.shot(${JSON.stringify(eye)}, ${JSON.stringify(target)})`);
          const f = join(dir, `${name}-${n}.png`);
          writeFileSync(f, await screenshot());
          files.push(f);
          if (!json) console.log(f);
        }
        return files;
      });
    }
    if (command === 'bench') {
      const [w, h] = opt('--size', '1920x1080').split('x').map(Number);
      const gpu = opt('--gpu', 'fast');
      out.bench = await withPage(html, { gpu, width: 1280, height: 720 }, ({ evaluate }) => evaluate(`hewn.bench(${w}, ${h}, ${gpu === 'none' ? 40 : 240})`));
      if (!json) console.log(out.bench);
    }
  }
  if (json) console.log(JSON.stringify(out, null, 1));
}

await main();
