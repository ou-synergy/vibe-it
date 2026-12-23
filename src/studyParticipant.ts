import * as vscode from 'vscode';
import { randomInt } from 'node:crypto';

// Digits and capitals without look-alikes (0/O, 1/I/L), so IDs are easy to type into a survey.
const PARTICIPANT_ID_ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';
const PARTICIPANT_ID_LENGTH = 6;
const PARTICIPANT_ID_KEY = 'sourcedoc.study.participantId';

export function generateParticipantId(random: (max: number) => number = randomInt): string {
	let suffix = '';
	for (let index = 0; index < PARTICIPANT_ID_LENGTH; index += 1) {
		suffix += PARTICIPANT_ID_ALPHABET[random(PARTICIPANT_ID_ALPHABET.length)];
	}
	return `SD-${suffix}`;
}

/** The participant ID, or undefined until the participant has created one. */
export function getParticipantId(globalState: vscode.Memento): string | undefined {
	const stored = globalState.get<string>(PARTICIPANT_ID_KEY);
	return typeof stored === 'string' && stored ? stored : undefined;
}

/** Creates the participant ID on first use; later calls return the same ID. */
export async function getOrCreateParticipantId(
	globalState: vscode.Memento
): Promise<{ participantId: string; created: boolean }> {
	const existing = getParticipantId(globalState);
	if (existing) { return { participantId: existing, created: false }; }

	const participantId = generateParticipantId();
	await globalState.update(PARTICIPANT_ID_KEY, participantId);
	return { participantId, created: true };
}
