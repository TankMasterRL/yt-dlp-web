// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { sequenceHeaderObu } from '../../../tests/helpers/av1';
import { av1Config, parseSequenceHeader, readObus, stripForIsobmff } from './av1';

/** The first key chunk Chromium's VideoEncoder made for 64×36 'av01.0.08M.08' (truncated). */
const CHROMIUM_KEY = Uint8Array.from([
	18, 0, 10, 12, 0, 0, 0, 2, 175, 241, 128, 52, 64, 67, 64, 97, 50, 29, 16, 72, 0, 4, 16, 65
]);
const SEQUENCE_HEADER = CHROMIUM_KEY.subarray(2, 16);

/** OBU: header byte (type, has_size_field), leb128 size, payload. */
function obu(type: number, payload: number[]): number[] {
	return [(type << 3) | 0b10, payload.length, ...payload];
}

describe('AV1 OBUs', () => {
	it('splits a temporal unit into its OBUs', () => {
		// The frame OBU says it holds 29 bytes; 6 are kept here.
		const unit = Uint8Array.from([...CHROMIUM_KEY, ...Array(23).fill(0)]);
		expect(readObus(unit).map((o) => [o.type, o.size])).toEqual([
			[2, 0],
			[1, 12],
			[6, 29]
		]);
	});

	it('drops temporal delimiters and padding, as samples in MP4 and AVIF must', () => {
		const unit = Uint8Array.from([
			...obu(2, []),
			...obu(1, [7, 7]),
			...obu(15, [0, 0]),
			...obu(6, [9])
		]);
		expect([...stripForIsobmff(unit)]).toEqual([...obu(1, [7, 7]), ...obu(6, [9])]);
	});

	it('refuses OBUs that run past their bytes, rather than copy what is not there', () => {
		// A frame OBU that says it holds 100 bytes, and holds 3.
		const cut = Uint8Array.from([...obu(1, [7, 7]), (6 << 3) | 0b10, 100, 1, 2, 3]);
		expect(() => stripForIsobmff(cut)).toThrow('An AV1 OBU runs past the end of its data');
		expect(() => readObus(CHROMIUM_KEY)).toThrow('An AV1 OBU runs past the end of its data');
		expect(() => parseSequenceHeader(SEQUENCE_HEADER.subarray(0, 10))).toThrow(
			'An AV1 OBU runs past the end of its data'
		);
		// A size field longer than leb128's eight bytes.
		const long = Uint8Array.from([(6 << 3) | 0b10, ...Array(8).fill(0x80), 1, 0]);
		expect(() => readObus(long)).toThrow('An AV1 OBU size takes more than 8 bytes');
	});

	it('reads a real sequence header: profile, level, tier and colour format', () => {
		// libaom states the level the stream needs (2.0 for 64×36), not the codec string's.
		expect(parseSequenceHeader(SEQUENCE_HEADER)).toMatchObject({
			profile: 0,
			level: 0,
			tier: 0,
			highBitdepth: false,
			twelveBit: false,
			monochrome: false,
			subsamplingX: 1,
			subsamplingY: 1
		});
	});

	it('reads colour description and timing info when present', () => {
		// BT.709 primaries, sRGB transfer, BT.709 matrix, full range (see the helper).
		expect(parseSequenceHeader(sequenceHeaderObu())).toMatchObject({
			level: 5,
			tier: 0,
			colorDescription: { primaries: 1, transfer: 13, matrix: 1 },
			fullRange: true,
			subsamplingX: 1,
			subsamplingY: 1,
			chromaSamplePosition: 2
		});
	});

	it('reads the ticks per picture as uvlc, of any length', () => {
		const header = parseSequenceHeader(sequenceHeaderObu());
		expect(parseSequenceHeader(sequenceHeaderObu({ ticksPerPictureMinus1: 6 }))).toEqual(header);
		expect(parseSequenceHeader(sequenceHeaderObu({ ticksPerPictureMinus1: 2 ** 32 - 2 }))).toEqual(
			header
		);
	});

	it('refuses 2³² − 1 ticks per picture as dav1d does, after 32 leading zeros and no more', () => {
		const max = sequenceHeaderObu({ ticksPerPictureMinus1: 'max' });
		expect(() => parseSequenceHeader(max)).toThrow(/dav1d refuses/);
		// Its timing info and 32 zeros, then zeros to the end: read on to the next 1,
		// the header would end first.
		const zeros = Uint8Array.from([max[0], 113, ...max.subarray(2, 15), ...Array(100).fill(0)]);
		expect(() => parseSequenceHeader(zeros)).toThrow(/dav1d refuses/);
	});

	it('reads a colour config with no colour description: unspecified, and the range bit', () => {
		expect(
			parseSequenceHeader(sequenceHeaderObu({ colorDescription: null, fullRange: false }))
		).toMatchObject({ colorDescription: null, fullRange: false });
	});

	it('builds the av1C configuration from the sequence header', () => {
		const config = av1Config(SEQUENCE_HEADER);
		// marker + version 1; profile 0, level 0; tier 0, 8-bit, 4:2:0, unknown sample position; no delay.
		expect([...config.subarray(0, 4)]).toEqual([0x81, 0x00, 0b0000_1100, 0]);
		expect([...config.subarray(4)]).toEqual([...SEQUENCE_HEADER]);
	});
});
