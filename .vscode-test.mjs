import * as os from 'node:os';
import * as path from 'node:path';
import { defineConfig } from '@vscode/test-cli';

export default defineConfig({
	files: 'out/test/**/*.test.js',
	// The default user data dir sits under this repo, which is nested deeply enough
	// that VS Code's IPC socket path exceeds the 103-character macOS limit.
	launchArgs: [`--user-data-dir=${path.join(os.tmpdir(), 'sourcedoc-test-user-data')}`],
});
