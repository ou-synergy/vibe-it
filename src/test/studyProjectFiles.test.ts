import * as assert from 'assert';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { collectProjectFiles } from '../studyProjectFiles';

const createdDirs: string[] = [];

function makeProject(files: Record<string, string | Buffer>): string {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sd-project-'));
	createdDirs.push(root);
	for (const [relative, content] of Object.entries(files)) {
		const full = path.join(root, relative);
		fs.mkdirSync(path.dirname(full), { recursive: true });
		fs.writeFileSync(full, content);
	}
	return root;
}

async function includedPaths(root: string): Promise<string[]> {
	return (await collectProjectFiles(root)).files.map((file) => file.path);
}

suite('Study project files export', () => {
	teardown(() => {
		while (createdDirs.length) {fs.rmSync(createdDirs.pop()!, { recursive: true, force: true });}
	});

	test('includes ordinary files with paths relative to the project', async () => {
		const root = makeProject({ 'README.md': '# HW3\n', 'src/main.go': 'package main\n' });
		const { files } = await collectProjectFiles(root);
		assert.deepStrictEqual(files, [
			{ path: 'README.md', content: '# HW3\n' },
			{ path: 'src/main.go', content: 'package main\n' },
		]);
	});

	test('leaves out .git and dependency folders', async () => {
		const root = makeProject({
			'.git/config': '[core]\n',
			'node_modules/left-pad/index.js': 'module.exports = 1;\n',
			'venv/lib/site.py': 'x = 1\n',
			'.venv/lib/site.py': 'x = 1\n',
			'bower_components/jquery/jquery.js': 'x\n',
			'Pods/AFNetworking/a.m': 'x\n',
			'src/app.js': 'console.log(1);\n',
		});
		assert.deepStrictEqual(await includedPaths(root), ['src/app.js']);
	});

	test('leaves out files matched by .gitignore, including nested .gitignore files', async () => {
		const root = makeProject({
			'.gitignore': 'dist/\n*.log\n',
			'dist/bundle.js': 'x\n',
			'debug.log': 'x\n',
			'src/.gitignore': 'generated.ts\n',
			'src/generated.ts': 'x\n',
			'src/app.ts': 'export {};\n',
			'tests/generated.ts': 'kept: the nested rule only applies inside src\n',
		});
		assert.deepStrictEqual(await includedPaths(root), ['.gitignore', 'src/.gitignore', 'src/app.ts', 'tests/generated.ts']);
	});

	test('leaves out binary files and files over 1 MB', async () => {
		const root = makeProject({
			'logo.png': Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x01]),
			'data/big.csv': 'a'.repeat(1024 * 1024 + 1),
			'data/small.csv': 'a,b\n',
			'src/app.js': 'console.log(1);\n',
		});
		assert.deepStrictEqual(await includedPaths(root), ['data/small.csv', 'src/app.js']);
	});

	test('leaves out symlinks', async function () {
		const root = makeProject({ 'src/app.js': 'console.log(1);\n' });
		try {
			fs.symlinkSync(path.join(root, 'src', 'app.js'), path.join(root, 'link.js'));
		} catch (error) {
			// Windows only allows symlinks with admin rights or Developer Mode.
			if ((error as NodeJS.ErrnoException).code === 'EPERM') {this.skip();}
			throw error;
		}
		assert.deepStrictEqual(await includedPaths(root), ['src/app.js']);
	});

	test('leaves out secret files but keeps files that only look similar', async () => {
		const root = makeProject({
			'.env': 'API_KEY=abc\n',
			'.env.local': 'API_KEY=abc\n',
			'id_rsa': 'key\n',
			'config/credentials.json': '{}\n',
			'secret_santa.py': 'print("hi")\n',
		});
		assert.deepStrictEqual(await includedPaths(root), ['secret_santa.py']);
	});

	test('blanks keys and passwords inside included files', async () => {
		const root = makeProject({ 'config.js': 'const apiKey = "abcd1234efgh5678";\nconst port = 3000;\n' });
		const { files } = await collectProjectFiles(root);
		assert.strictEqual(files[0].content, 'const apiKey = "[REDACTED]";\nconst port = 3000;\n');
	});

	test('counts what was left out and why', async () => {
		const root = makeProject({
			'.gitignore': '*.log\n',
			'debug.log': 'x\n',
			'node_modules/a.js': 'x\n',
			'.env': 'X=1\n',
			'logo.png': Buffer.from([0x00]),
			'big.txt': 'a'.repeat(1024 * 1024 + 1),
			'src/app.js': 'x\n',
		});
		const { skipped } = await collectProjectFiles(root);
		assert.deepStrictEqual(skipped, { gitignored: 1, dependencyFolders: 1, secret: 1, binary: 1, tooLarge: 1, symlinks: 0 });
	});
});
