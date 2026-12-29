// The reference is printed from the same tables the compiler checks against,
// so it cannot drift away from what the language really accepts.

import { COMBINERS, METHODS, PRIMITIVES } from './solid.mjs';
import { MATH_NAMES, SETTINGS } from './evaluate.mjs';
import { SURFACES } from './surfaces.js';

const sig = (name, params) =>
  `${name}(${params.map((p) => (p.many ? `${p.name}...` : p.def !== undefined ? `${p.name} = ${p.def}` : p.name)).join(', ')})`;
const table = (defs, dot = '') =>
  Object.entries(defs).map(([n, d]) => `| \`${dot}${sig(n, d.params)}\` | ${d.help} |`).join('\n');
const shown = (d) => (d === undefined ? '**required**' : d === null ? 'off' : Array.isArray(d) ? (Math.abs(d[1]) > 1e8 ? 'any' : `(${d.join(', ')})`) : String(d));

export function reference() {
  const settings = Object.entries(SETTINGS).map(([block, keys]) =>
    `**${block}**\n\n| setting | type | default | allowed |\n|---|---|---|---|\n${Object.entries(keys).map(([k, [type, def, min, max]]) =>
      `| \`${k}\` | ${type} | ${shown(def)} | ${type === 'choice' ? (min.length > 5 ? 'see Surfaces' : min.join(', ')) : min === undefined || Math.abs(min) > 1e8 ? '' : `${min}..${max}`} |`).join('\n')}`).join('\n\n');
  return `### Primitives

| call | what it is |
|---|---|
${table(PRIMITIVES)}

### Combining

| call | what it does |
|---|---|
${table(COMBINERS)}

### Methods on a solid

| call | what it does |
|---|---|
${table(METHODS, '.')}

### Maths

\`+ - * /\` and ${MATH_NAMES.map((n) => `\`${n}\``).join(', ')}. Angles are in degrees. \`random(n)\` gives the same number from 0 to 1 every time for the same n.

### Surfaces

| name | metres per tile | what it is |
|---|---|---|
${Object.entries(SURFACES).map(([n, s]) => `| \`${n}\` | ${s.size} | ${s.help} |`).join('\n')}

### Settings

${settings}
`;
}
