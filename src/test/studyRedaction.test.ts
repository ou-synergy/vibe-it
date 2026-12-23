import * as assert from 'assert';
import { blankHomeFolder, homeFolderPattern } from '../studyRedaction';

suite('Study redaction of the home folder', () => {
	test('blanks every common spelling of a Windows home folder', () => {
		const pattern = homeFolderPattern('C:\\Users\\student', 'win32');
		const cases: Array<[string, string]> = [
			['C:\\Users\\student\\project\\main.go', '~\\project\\main.go'],
			['C:/Users/student/project/main.go', '~/project/main.go'],
			['c:\\users\\STUDENT\\project', '~\\project'],
			['"C:\\\\Users\\\\student\\\\project"', '"~\\\\project"'],
			['file:///c%3A/Users/student/project', 'file:///~/project'],
			['C:\\Users\\studentname\\project', 'C:\\Users\\studentname\\project'],
		];
		for (const [input, expected] of cases) {
			assert.strictEqual(blankHomeFolder(input, pattern), expected, input);
		}
	});
});
