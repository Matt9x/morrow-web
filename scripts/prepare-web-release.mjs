import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('./release-source.py', import.meta.url));
const interpreters = process.platform === 'win32'
  ? [['py', '-3'], ['python'], ['python3']]
  : [['python3'], ['python']];

for (const [executable, ...prefix] of interpreters) {
  const result = spawnSync(executable, [...prefix, '-I', script, ...process.argv.slice(2)], { stdio: 'inherit' });
  if (result.error?.code === 'ENOENT') continue;
  if (result.error) throw result.error;
  process.exit(result.status ?? 1);
}
console.error('Building the portable source archive requires Python 3.9 or later.');
process.exit(1);
