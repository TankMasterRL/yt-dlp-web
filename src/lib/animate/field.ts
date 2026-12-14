/**
 * `value`, if an unsigned field of `bits` bits can say it; otherwise a RangeError. A typed array
 * or DataView keeps a value's low bits, so a width of 65536 written in 16 bits says 0: a file
 * that says something else than what was made, read as that by every decoder.
 */
export function unsigned<T extends number | bigint>(bits: number, value: T): T {
	const fits =
		typeof value === 'bigint'
			? value >= 0n && value < 1n << BigInt(bits)
			: Number.isInteger(value) && value >= 0 && value < 2 ** bits;
	if (!fits) throw new RangeError(`${value} does not fit ${bits} bits`);
	return value;
}
