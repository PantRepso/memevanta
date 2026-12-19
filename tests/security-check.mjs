import fs from 'node:fs';
import path from 'node:path';
const root = path.resolve(new URL('..', import.meta.url).pathname);
const publicDir = path.join(root, 'public');
const walk = dir => fs.readdirSync(dir, { withFileTypes: true }).flatMap(e => e.isDirectory() ? walk(path.join(dir, e.name)) : [path.join(dir, e.name)]);
const files = [...walk(publicDir), ...walk(path.join(root, 'functions')), ...walk(path.join(root, 'src'))].filter(f => /\.(html|js|json|css|txt)$/i.test(f));
const secretPatterns = [
  /sk_live_[A-Za-z0-9]{16,}/,
  /-----BEGIN (?:RSA |EC )?PRIVATE KEY-----/,
  /(?:HELIUS_API_KEY|JUPITER_API_KEY|GOPLUS_ACCESS_TOKEN)\s*=\s*['"](?!['"])[A-Za-z0-9_-]{12,}/,
  /api-key=[A-Za-z0-9_-]{24,}/i,
  /Bearer\s+[A-Za-z0-9._-]{24,}/i
];
for (const file of files) {
  const text = fs.readFileSync(file, 'utf8');
  for (const pattern of secretPatterns) if (pattern.test(text)) throw new Error(`Possible credential pattern in ${path.relative(root, file)}: ${pattern}`);
}
const html = fs.readFileSync(path.join(publicDir, 'index.html'), 'utf8');
if (!html.includes('MEMEVANTA_LOCAL_BACKUP') || !html.includes('Import &amp; merge backup')) throw new Error('Backup and restore UI is missing.');
const headers = fs.readFileSync(path.join(publicDir, '_headers'), 'utf8');
if (!headers.includes("frame-ancestors 'none'") || !headers.includes("X-Content-Type-Options: nosniff") || !headers.includes("Strict-Transport-Security")) throw new Error("Expected browser security headers are missing.");
const gitignore = fs.readFileSync(path.join(root, '.gitignore'), 'utf8');
for (const entry of ['.dev.vars', '.env', '.wrangler/', 'node_modules/']) if (!gitignore.includes(entry)) throw new Error(`Sensitive/local path is not ignored: ${entry}`);
if (/(?:eval\s*\(|new Function\s*\()/i.test(html)) throw new Error('Dynamic code execution primitive found in frontend.');
console.log(`Public bundle secret scan passed (${files.length} files).`);
