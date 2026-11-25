// Admin arayüzü CSS'ini Tailwind CLI ile derler ve Worker'ın import
// edebileceği bir TS modülüne yazar: src/admin/ui/styles.generated.ts
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const input = join(root, 'src/admin/ui/tailadmin.css');
const output = join(root, 'src/admin/ui/styles.generated.ts');
const tmp = mkdtempSync(join(tmpdir(), 'admin-css-'));
const cssFile = join(tmp, 'admin.css');

try {
	execFileSync(join(root, 'node_modules/.bin/tailwindcss'), ['-i', input, '-o', cssFile, '--minify'], {
		cwd: root,
		stdio: ['ignore', 'inherit', 'inherit'],
	});
	const css = readFileSync(cssFile, 'utf8');
	writeFileSync(
		output,
		`// OTOMATİK ÜRETİLDİ: npm run build:css. Elle düzenlemeyin.\n// Kaynak: src/admin/ui/tailadmin.css (TailAdmin, MIT).\nexport default ${JSON.stringify(css)};\n`,
	);
	console.log(`styles.generated.ts yazıldı (${(css.length / 1024).toFixed(1)} KiB)`);
} finally {
	rmSync(tmp, { recursive: true, force: true });
}
