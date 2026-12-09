import fs from 'fs';
import path from 'path';

function walk(dir, acc = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (['node_modules', 'dist', '.git', 'scripts', '__tests__'].includes(entry.name)) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, acc);
    else if (/\.tsx$/.test(entry.name)) acc.push(full);
  }
  return acc;
}

const names = new Set();
for (const file of walk('.')) {
  const text = fs.readFileSync(file, 'utf8');
  for (const match of text.matchAll(/material-symbols-outlined[^>\n]*>\s*([a-z][a-z0-9_]*)/g)) names.add(match[1]);
  for (const match of text.matchAll(/\bicon:\s*'([a-z][a-z0-9_]*)'/g)) names.add(match[1]);
  for (const match of text.matchAll(/\bicon="([a-z][a-z0-9_]*)"/g)) names.add(match[1]);
  for (const line of text.split('\n')) {
    if (!/material-symbols|Icon |icon:|icon=/.test(line)) continue;
    for (const match of line.matchAll(/['"]([a-z][a-z0-9_]*)['"]/g)) names.add(match[1]);
  }
}

const list = [...names].sort();
console.log(list.join(','));
console.error('COUNT', list.length);
