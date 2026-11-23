// Copia as fontes da marca (DM Serif Display + Inter) para dentro do app,
// para a tela "sem conexão" usar a tipografia da The Bag Room mesmo offline.
import { mkdirSync, copyFileSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const out = join(root, 'www', 'fonts');
mkdirSync(out, { recursive: true });

const fonts = [
  ['@fontsource/dm-serif-display/files/dm-serif-display-latin-400-normal.woff2', 'dm-serif-display-400.woff2'],
  ['@fontsource/inter/files/inter-latin-400-normal.woff2', 'inter-400.woff2'],
  ['@fontsource/inter/files/inter-latin-500-normal.woff2', 'inter-500.woff2'],
];

for (const [src, dest] of fonts) {
  const from = join(root, 'node_modules', src);
  if (existsSync(from)) {
    copyFileSync(from, join(out, dest));
    console.log(`fonte copiada: ${dest}`);
  } else {
    console.warn(`aviso: ${src} não encontrada — a tela offline usará Georgia/Arial`);
  }
}
