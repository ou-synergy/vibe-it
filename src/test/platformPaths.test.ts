import * as assert from 'assert';
import * as path from 'node:path';
import {
	getVSCodeUserDataCandidates,
	logTextContainsPath,
	normalizePathForLogComparison,
} from '../platformPaths';

suite('Cross-platform path handling', () => {
	test('builds standard Windows roaming roots', () => {
		const roots = getVSCodeUserDataCandidates(
			'win32',
			{ APPDATA: 'C:\\Users\\student\\AppData\\Roaming' },
			'C:\\Users\\student'
		);
		assert.ok(roots.includes(path.win32.join('C:\\Users\\student\\AppData\\Roaming', 'Code')));
		assert.ok(roots.includes(path.win32.join('C:\\Users\\student\\AppData\\Roaming', 'Cursor')));
	});

	test('falls back to the Windows home roaming folder when APPDATA is missing', () => {
		const roots = getVSCodeUserDataCandidates('win32', {}, 'C:\\Users\\student');
		assert.ok(roots.includes(path.win32.join('C:\\Users\\student', 'AppData', 'Roaming', 'Code')));
	});

	test('includes portable VS Code user-data layouts on Windows', () => {
		const roots = getVSCodeUserDataCandidates(
			'win32',
			{ VSCODE_PORTABLE: 'D:\\VSCodeData' },
			'C:\\Users\\student'
		);
		assert.ok(roots.includes(path.win32.join('D:\\VSCodeData', 'user-data')));
		assert.ok(roots.includes(path.win32.join('D:\\VSCodeData', 'data', 'user-data')));
	});

	test('matches Windows paths across slash style, URI form, and case', () => {
		const log = 'Changed file:///c:/Users/student/Research/project/src/app.ts successfully';
		assert.equal(logTextContainsPath(log, 'C:\\Users\\student\\Research\\project\\src\\app.ts'), true);
	});

	test('normalizes encoded file URI paths', () => {
		assert.equal(
			normalizePathForLogComparison('file:///C%3A/Users/Student/Test.ts'),
			'c:/users/student/test.ts'
		);
	});
	test('builds standard Linux XDG roots', () => {
		const roots = getVSCodeUserDataCandidates(
			'linux',
			{ XDG_CONFIG_HOME: '/home/student/.config-custom' },
			'/home/student'
		);
		assert.ok(roots.includes(path.posix.join('/home/student/.config-custom', 'Code')));
		assert.ok(roots.includes(path.posix.join('/home/student/.config-custom', 'Cursor')));
		assert.ok(roots.includes(path.posix.join('/home/student/.config-custom', 'VSCodium')));
	});

	test('falls back to ~/.config on Linux', () => {
		const roots = getVSCodeUserDataCandidates('linux', {}, '/home/student');
		assert.ok(roots.includes('/home/student/.config/Code'));
		assert.ok(roots.includes('/home/student/.config/Code - Insiders'));
	});

	test('includes common Linux Snap, Flatpak, and VS Code Server roots', () => {
		const roots = getVSCodeUserDataCandidates('linux', {}, '/home/student');
		assert.ok(roots.includes('/home/student/snap/code/common/.config/Code'));
		assert.ok(roots.includes('/home/student/snap/codium/common/.config/VSCodium'));
		assert.ok(roots.includes('/home/student/.var/app/com.visualstudio.code/config/Code'));
		assert.ok(roots.includes('/home/student/.var/app/com.vscodium.codium/config/VSCodium'));
		assert.ok(roots.includes('/home/student/.vscode-server/data'));
	});

	test('includes portable VS Code user-data layouts on Linux', () => {
		const roots = getVSCodeUserDataCandidates(
			'linux',
			{ VSCODE_PORTABLE: '/opt/vscode-portable/data' },
			'/home/student'
		);
		assert.ok(roots.includes('/opt/vscode-portable/data/user-data'));
		assert.ok(roots.includes('/opt/vscode-portable/data/data/user-data'));
	});

});
