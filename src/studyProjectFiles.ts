import * as fs from 'node:fs';
import * as path from 'node:path';
import ignore = require('ignore');
import { isSecretFileName, redactText } from './studyRedaction';

export const MAX_PROJECT_FILE_BYTES = 1024 * 1024;
const DEPENDENCY_FOLDERS = new Set(['node_modules', 'bower_components', 'jspm_packages', 'venv', '.venv', 'Pods', '.pnpm-store']);
// Same heuristic as git: a NUL byte near the start means binary.
const BINARY_SNIFF_BYTES = 8000;

export interface ProjectFile {
	/** Path inside the project, with forward slashes. */
	path: string;
	content: string;
}

export interface SkippedCounts {
	gitignored: number;
	dependencyFolders: number;
	secret: number;
	binary: number;
	tooLarge: number;
	symlinks: number;
}

export interface ProjectFileCollection {
	files: ProjectFile[];
	skipped: SkippedCounts;
}

interface GitignoreRules {
	/** Folder the .gitignore sits in, relative to the project root ('' for the root). */
	base: string;
	rules: ignore.Ignore;
}

async function readTextIfExists(filePath: string): Promise<string | undefined> {
	try {
		return await fs.promises.readFile(filePath, 'utf8');
	} catch {
		return undefined;
	}
}

function isGitignored(relativePath: string, isFolder: boolean, gitignores: readonly GitignoreRules[]): boolean {
	return gitignores.some(({ base, rules }) => {
		const pathFromBase = base ? relativePath.slice(base.length + 1) : relativePath;
		return rules.ignores(isFolder ? `${pathFromBase}/` : pathFromBase);
	});
}

/**
 * The project's text files for the study export, with keys and passwords blanked.
 * Leaves out .git, dependency folders, .gitignore'd paths, secret files, binary files,
 * files over 1 MB and symlinks.
 */
export async function collectProjectFiles(root: string): Promise<ProjectFileCollection> {
	const files: ProjectFile[] = [];
	const skipped: SkippedCounts = { gitignored: 0, dependencyFolders: 0, secret: 0, binary: 0, tooLarge: 0, symlinks: 0 };

	async function visit(relativeFolder: string, inherited: readonly GitignoreRules[]): Promise<void> {
		const folder = path.join(root, relativeFolder);
		const gitignores = [...inherited];
		const gitignoreText = await readTextIfExists(path.join(folder, '.gitignore'));
		if (gitignoreText !== undefined) {
			gitignores.push({ base: relativeFolder, rules: ignore().add(gitignoreText) });
		}

		for (const entry of await fs.promises.readdir(folder, { withFileTypes: true })) {
			const relativePath = relativeFolder ? `${relativeFolder}/${entry.name}` : entry.name;

			if (entry.name === '.git') {continue;}
			if (entry.isSymbolicLink()) {skipped.symlinks += 1; continue;}

			if (entry.isDirectory()) {
				if (DEPENDENCY_FOLDERS.has(entry.name)) {skipped.dependencyFolders += 1; continue;}
				if (isGitignored(relativePath, true, gitignores)) {skipped.gitignored += 1; continue;}
				await visit(relativePath, gitignores);
				continue;
			}

			if (!entry.isFile()) {continue;}
			if (isGitignored(relativePath, false, gitignores)) {skipped.gitignored += 1; continue;}
			if (isSecretFileName(entry.name)) {skipped.secret += 1; continue;}

			const fullPath = path.join(folder, entry.name);
			if ((await fs.promises.stat(fullPath)).size > MAX_PROJECT_FILE_BYTES) {skipped.tooLarge += 1; continue;}

			const bytes = await fs.promises.readFile(fullPath);
			if (bytes.subarray(0, BINARY_SNIFF_BYTES).includes(0)) {skipped.binary += 1; continue;}

			files.push({ path: relativePath, content: redactText(bytes.toString('utf8')) });
		}
	}

	await visit('', []);
	files.sort((left, right) => (left.path < right.path ? -1 : left.path > right.path ? 1 : 0));
	return { files, skipped };
}
