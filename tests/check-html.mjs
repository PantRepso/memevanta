import fs from 'node:fs';
import vm from 'node:vm';
const html = fs.readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
const scripts = [...html.matchAll(/<script(?:\s[^>]*)?>([\s\S]*?)<\/script>/gi)].map(m => m[1]).filter(x => x.trim());
if (!scripts.length) throw new Error('No inline scripts found in public/index.html');
for (let i = 0; i < scripts.length; i++) new vm.Script(scripts[i], { filename: `public/index.html:inline-script-${i + 1}` });
console.log(`HTML inline JavaScript syntax passed (${scripts.length} scripts).`);
