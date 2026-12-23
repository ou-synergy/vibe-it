import * as path from 'node:path';

/**
 * Build likely VS Code-family user-data roots without touching the filesystem.
 * Keeping this pure makes the Windows/macOS/Linux path logic regression-testable.
 */
export function getVSCodeUserDataCandidates(
	platform: NodeJS.Platform,
	env: NodeJS.ProcessEnv,
	home: string
): string[] {
	const roots: string[] = [];
	const pathApi = platform === 'win32' ? path.win32 : path.posix;
	const productFolders = ['Code', 'Code - Insiders', 'Cursor', 'VSCodium', 'Code - OSS'];

	if (platform === 'win32') {
		// Standard VS Code/User Installer and System Installer user data.
		const roaming = env.APPDATA?.trim() || pathApi.join(home, 'AppData', 'Roaming');
		for (const product of productFolders) {
			roots.push(pathApi.join(roaming, product));
		}

		// Portable VS Code stores user data below the portable data directory.
		// VSCODE_PORTABLE normally points at that data directory, but include a
		// second layout as a defensive fallback for custom launcher scripts.
		const portable = env.VSCODE_PORTABLE?.trim();
		if (portable) {
			roots.push(pathApi.join(portable, 'user-data'));
			roots.push(pathApi.join(portable, 'data', 'user-data'));
			roots.push(portable);
		}
	} else if (platform === 'darwin') {
		const support = pathApi.join(home, 'Library', 'Application Support');
		for (const product of productFolders) {
			roots.push(pathApi.join(support, product));
		}
	} else {
		// Standard Linux desktop installs (deb/rpm/tar/AppImage) follow XDG.
		const configHome = env.XDG_CONFIG_HOME?.trim() || pathApi.join(home, '.config');
		for (const product of productFolders) {
			roots.push(pathApi.join(configHome, product));
		}

		// Common Snap layouts. Snap can remap HOME for confined applications, but
		// when SourceDoc runs from a normal VS Code installation we still want to
		// correlate logs/history written by a Snap-installed VS Code-family app.
		const snapProducts: Array<[string, string]> = [
			['code', 'Code'],
			['code-insiders', 'Code - Insiders'],
			['cursor', 'Cursor'],
			['codium', 'VSCodium'],
		];
		for (const [snapName, product] of snapProducts) {
			roots.push(pathApi.join(home, 'snap', snapName, 'common', '.config', product));
		}

		// Common Flatpak layouts.
		const flatpakProducts: Array<[string, string]> = [
			['com.visualstudio.code', 'Code'],
			['com.visualstudio.code-insiders', 'Code - Insiders'],
			['com.vscodium.codium', 'VSCodium'],
		];
		for (const [appId, product] of flatpakProducts) {
			roots.push(pathApi.join(home, '.var', 'app', appId, 'config', product));
		}

		// Remote Linux extension hosts (SSH / WSL / dev containers) may keep
		// extension/user state under a VS Code Server data directory.
		roots.push(pathApi.join(home, '.vscode-server', 'data'));
		roots.push(pathApi.join(home, '.vscode-server-insiders', 'data'));
	}

	// VS Code portable mode also exists on Linux. Keep these candidates outside
	// the OS branches so custom launchers behave consistently on every platform.
	if (platform !== 'win32') {
		const portable = env.VSCODE_PORTABLE?.trim();
		if (portable) {
			roots.push(pathApi.join(portable, 'user-data'));
			roots.push(pathApi.join(portable, 'data', 'user-data'));
			roots.push(portable);
		}
	}

	return [...new Set(roots)];
}

function safeDecode(value: string): string {
	try {
		return decodeURIComponent(value);
	} catch {
		return value;
	}
}

/**
 * Normalize a path-like value for log correlation only. This is deliberately
 * separate from filesystem access: Windows logs may use C:\\x, C:/x, or a
 * file:///c:/x URI for the same file.
 */
export function normalizePathForLogComparison(value: string): string {
	let normalized = safeDecode(String(value || '').trim())
		.replace(/\\/g, '/')
		.replace(/^file:\/+/i, '');

	// file:///C:/x becomes C:/x after the prefix is removed. Collapse duplicate
	// separators while preserving a leading UNC-style // when it is present.
	const isUnc = normalized.startsWith('//');
	normalized = normalized.replace(/\/{2,}/g, '/');
	if (isUnc && !normalized.startsWith('//')) {
		normalized = '/' + normalized;
	}

	// Log correlation should be tolerant of Windows drive/path casing. Using
	// lower case everywhere is also harmless for basename/relative-path hints.
	return normalized.toLowerCase();
}

export function logTextContainsPath(logText: string, candidatePath: string | undefined): boolean {
	if (!candidatePath) { return false; }
	const needle = normalizePathForLogComparison(candidatePath);
	if (!needle) { return false; }
	return normalizePathForLogComparison(logText).includes(needle);
}
