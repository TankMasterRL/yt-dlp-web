// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { unsigned } from './field';

describe('unsigned', () => {
	it('gives back a value that fits its field', () => {
		expect(unsigned(16, 0)).toBe(0);
		expect(unsigned(16, 65535)).toBe(65535);
		expect(unsigned(32, 2 ** 32 - 1)).toBe(2 ** 32 - 1);
		expect(unsigned(64, 2n ** 64n - 1n)).toBe(2n ** 64n - 1n);
	});

	it('refuses one a field cannot say, which the field would cut to its low bits', () => {
		expect(() => unsigned(16, 65536)).toThrow(new RangeError('65536 does not fit 16 bits'));
		expect(() => unsigned(24, -1)).toThrow(RangeError);
		expect(() => unsigned(32, 1.5)).toThrow(RangeError);
		expect(() => unsigned(32, NaN)).toThrow(RangeError);
		expect(() => unsigned(64, 2n ** 64n)).toThrow(RangeError);
		expect(() => unsigned(64, -1n)).toThrow(RangeError);
	});
});
