import * as os from 'node:os';

const REDACTED = '[REDACTED]';

// Files that usually hold secrets. They are never logged or exported.
const SECRET_FILE_PATTERNS: RegExp[] = [
	/^\.env(\..*)?$/i,
	/\.(pem|key|p12|pfx|keystore|jks)$/i,
	/^id_(rsa|dsa|ecdsa|ed25519)(\.pub)?$/i,
	/^\.(npmrc|pypirc|netrc|git-credentials)$/i,
	// credentials.json, client_secret.json, secrets.yaml, ... but not secret_santa.py
	/^(.*[-_.])?(credentials?|secrets?)(\.(json|ya?ml|toml|ini|txt|env|cfg|conf|properties|xml))?$/i,
];

// Text that looks like a key, token or password is blanked before it is written.
const SECRET_TEXT_PATTERNS: Array<[RegExp, string]> = [
	[/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g, REDACTED],
	[/\bAKIA[0-9A-Z]{16}\b/g, REDACTED],
	[/\bgh[pousr]_[A-Za-z0-9]{36,}/g, REDACTED],
	[/\bgithub_pat_[A-Za-z0-9_]{20,}/g, REDACTED],
	[/\bsk-[A-Za-z0-9_-]{20,}/g, REDACTED],
	[/\bxox[abprs]-[A-Za-z0-9-]{10,}/g, REDACTED],
	[/\bAIza[0-9A-Za-z_-]{35}/g, REDACTED],
	[/\b[rs]k_(?:live|test)_[A-Za-z0-9]{16,}/g, REDACTED],
	[/\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g, REDACTED],
	// password = "...", "apiKey": "...", client_secret: '...'
	[/((?:password|passwd|pwd|secret|token|api[_-]?key|access[_-]?key|private[_-]?key|client[_-]?secret)\w*["']?\s*[:=]\s*)(["'`])[^"'`\n]{4,}\2/gi, `$1$2${REDACTED}$2`],
	// PASSWORD=... and API_KEY=... lines in env-style files
	[/^(\s*(?:export\s+)?\w*(?:PASSWORD|SECRET|TOKEN|API_KEY|APIKEY|ACCESS_KEY)\w*\s*=\s*)\S+/gm, `$1${REDACTED}`],
	// user:password@host in connection strings
	[/(\b[a-z][a-z0-9+.-]*:\/\/[^\s:@/]+:)[^\s@/]+@/gi, `$1${REDACTED}@`],
];

export function isSecretFileName(name: string): boolean {
	return SECRET_FILE_PATTERNS.some((pattern) => pattern.test(name));
}

function escapeRegExp(text: string): string {
	return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Matches the home folder as code, prompts and logs may spell it: as is, with forward
 * slashes, with doubled backslashes (inside strings) and inside a file URI. Windows
 * paths match ignoring case. A longer folder name that starts the same doesn't match.
 */
export function homeFolderPattern(home: string, platform: NodeJS.Platform): RegExp | undefined {
	const trimmed = home.replace(/[\\/]+$/, '');
	if (trimmed.length < 3) {return undefined;}

	const forwardSlashes = trimmed.replace(/\\/g, '/');
	const spellings = new Set([
		trimmed,
		forwardSlashes,
		trimmed.replace(/\\/g, '\\\\'),
		forwardSlashes.replace(/^([A-Za-z]):/, '$1%3A'),
	]);
	const alternatives = [...spellings].sort((left, right) => right.length - left.length).map(escapeRegExp);
	return new RegExp(`(?:${alternatives.join('|')})(?![A-Za-z0-9_.-])`, platform === 'win32' ? 'gi' : 'g');
}

const HOME_FOLDER = homeFolderPattern(os.homedir(), process.platform);

/** Replaces the home folder, which usually names the user, with ~. */
export function blankHomeFolder(text: string, pattern: RegExp | undefined = HOME_FOLDER): string {
	return pattern ? text.replace(pattern, '~') : text;
}

/** Blanks keys, tokens and passwords, and the home folder. */
export function redactText(text: string): string {
	let result = blankHomeFolder(text);
	for (const [pattern, replacement] of SECRET_TEXT_PATTERNS) {
		result = result.replace(pattern, replacement);
	}
	return result;
}

export function redactValue(value: unknown): unknown {
	if (typeof value === 'string') {return redactText(value);}
	if (Array.isArray(value)) {return value.map(redactValue);}
	if (value && typeof value === 'object') {
		return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, redactValue(item)]));
	}
	return value;
}
