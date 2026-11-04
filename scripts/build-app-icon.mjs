// Asset regeneration only; normal packaging uses the checked-in PNG/ICO files.
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
const script = fileURLToPath(new URL('./build-app-icon.py', import.meta.url));
const result = spawnSync(process.platform === 'win32' ? 'python' : 'python3', [script, ...process.argv.slice(2)], {stdio: 'inherit', windowsHide: true});
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
