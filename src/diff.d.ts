declare module 'diff' {
	export interface ArrayChange<T> {
		value: T[];
		added?: boolean;
		removed?: boolean;
		count?: number;
	}
	export function diffArrays<T>(oldArr: T[], newArr: T[]): ArrayChange<T>[];
	export function diffArrays<T>(oldArr: T[], newArr: T[], options: {timeout?: number; maxEditLength?: number}): ArrayChange<T>[] | undefined;
}
