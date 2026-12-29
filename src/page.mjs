import { readFileSync } from 'node:fs';

// Pasted into the page in this order. They are ordinary modules, so tests can import them too.
const PARTS = ['surfaces.js', 'water.js', 'shaders.js', 'runtime.js'].map((f) => new URL(`./${f}`, import.meta.url));
const source = () => PARTS.map((f) => readFileSync(f, 'utf8').replace(/^export /gm, '')).join('\n');
const text = (s) => s.replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c]);

/** One self-contained HTML file: scene, renderer and all. */
export function page({ data, blob }) {
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${text(data.title)}</title>
<style>
html, body { margin: 0; height: 100%; overflow: hidden; background: #11151b; }
canvas { display: block; width: 100vw; height: 100vh; touch-action: none; cursor: grab; }
canvas:active { cursor: grabbing; }
#hud { position: fixed; left: 12px; bottom: 10px; font: 12px/1.4 ui-monospace, Consolas, monospace; color: #fff; text-shadow: 0 1px 3px #000c; pointer-events: none; white-space: pre-wrap; }
#hud[hidden] { display: none; }
</style>
</head>
<body>
<canvas tabindex="0" aria-label="${text(data.title).replace(/"/g, '&quot;')}, a 3D scene. Drag or use the arrow keys to look around, scroll to zoom."></canvas>
<div id="hud"></div>
<script>
const S = ${JSON.stringify(data).replace(/</g, '\\u003c')};
const BLOB = "${blob.toString('base64')}";
${source()}
</script>
</body>
</html>
`;
}
