/**
 * RFC 8785 (JCS) conformance of src/shared/canonicalV2.ts: one executable test per row of docs/enterprise/CANONICAL_JSON_JCS_CONFORMANCE_R77.md.
 * Appendix B number vectors are RECALLED from the RFC (the RFC text could not be fetched in this environment: the network proxy refuses rfc-editor.org); each vector is checked against the
 * ECMAScript Number-to-String output that JCS mandates, so a mis-recalled row would fail here. Rows are marked in the table as RECALLED, not verified against the RFC text.
 */
import { describe, it, expect } from 'vitest';
import { canonicalJsonV2, parseStrictJson } from '../../src/shared/canonicalV2';

const dbl = (hex: string): number => { const b = Buffer.from(hex, 'hex'); return new DataView(b.buffer, b.byteOffset, 8).getFloat64(0, false); };
const num = (n: number): string => canonicalJsonV2(n);

describe('numbers (JCS 3.2.2.3; Appendix B vectors recalled)', () => {
  const V: Array<[string, string]> = [
    ['0000000000000000', '0'], ['8000000000000000', '0'], ['0000000000000001', '5e-324'], ['8000000000000001', '-5e-324'],
    ['7fefffffffffffff', '1.7976931348623157e+308'], ['ffefffffffffffff', '-1.7976931348623157e+308'],
    ['4340000000000000', '9007199254740992'], ['c340000000000000', '-9007199254740992'], ['4430000000000000', '295147905179352830000'],
    ['44b52d02c7e14af5', '9.999999999999997e+22'], ['44b52d02c7e14af6', '1e+23'], ['44b52d02c7e14af7', '1.0000000000000001e+23'],
    ['444b1ae4d6e2ef4e', '999999999999999700000'], ['444b1ae4d6e2ef4f', '999999999999999900000'], ['444b1ae4d6e2ef50', '1e+21'],
    ['3eb0c6f7a0b5ed8c', '9.999999999999997e-7'], ['3eb0c6f7a0b5ed8d', '0.000001'],
    ['41b3de4355555553', '333333333.3333332'], ['41b3de4355555554', '333333333.33333325'], ['41b3de4355555555', '333333333.3333333'], ['41b3de4355555556', '333333333.3333334'], ['41b3de4355555557', '333333333.33333343'],
    ['becbf647612f3696', '-0.0000033333333333333333'], ['43143ff3c1cb0959', '1424953923781206.2'],
  ];
  for (const [hex, want] of V) it(`IEEE ${hex} -> ${want}`, () => expect(num(dbl(hex))).toBe(want));
  it('edge numbers: 1e21, 5e-7, -0, 1e-7, 123456789012345680000', () => {
    expect(num(1e21)).toBe('1e+21'); expect(num(5e-7)).toBe('5e-7'); expect(num(-0)).toBe('0'); expect(num(1e-7)).toBe('1e-7'); expect(num(123456789012345680000)).toBe('123456789012345680000');
  });
  it('integers beyond 2^53 are IEEE doubles (JCS has no integer type): the parsed value is rounded BEFORE canonicalisation; BigInt is refused', () => {
    expect(num(JSON.parse('9007199254740993'))).toBe('9007199254740992');
    expect(canonicalJsonV2(JSON.parse('{"a":9007199254740993}'))).toBe(canonicalJsonV2(JSON.parse('{"a":9007199254740992}')));   // DEVIATION-adjacent: distinct text, equal canonical form (precision loss at parse)
    expect(() => canonicalJsonV2(2n ** 60n)).toThrow();
  });
  it('NaN and Infinity are refused', () => { for (const n of [NaN, Infinity, -Infinity]) expect(() => num(n)).toThrow('CANONICAL_V2_NON_FINITE'); });
});

describe('strings (JCS 3.2.2.2)', () => {
  it('escapes: quote, backslash, \\b \\t \\n \\f \\r short forms; other controls as lowercase \\u00xx; DEL, U+2028/2029 and non-ASCII are literal', () => {
    expect(canonicalJsonV2('"\\\b\t\n\f\r\u0000\u001f\u007f\u2028\u2029é€😀')).toBe('"\\"\\\\\\b\\t\\n\\f\\r\\u0000\\u001f\u007f\u2028\u2029é€😀"');
  });
  it('no Unicode normalisation: composed and decomposed forms hash differently', () => { expect(canonicalJsonV2('\u00e9')).not.toBe(canonicalJsonV2('e\u0301')); });
  it('lone surrogates (invalid I-JSON) are refused in values and keys', () => {
    for (const s of ['\ud800', '\udc00', 'a\ud83d', '\ude00a']) expect(() => canonicalJsonV2(s)).toThrow('CANONICAL_V2_LONE_SURROGATE');
    expect(() => canonicalJsonV2({ ['\ud800']: 1 })).toThrow('CANONICAL_V2_LONE_SURROGATE');
    expect(canonicalJsonV2('\ud83d\ude00')).toBe('"\ud83d\ude00"');   // a valid pair is fine
  });
});

describe('objects and arrays (JCS 3.2.3)', () => {
  it('keys sorted by UTF-16 code units, including integer-like keys, supplementary vs BMP, and the RFC 3.2.3 example order', () => {
    const o: Record<string, number> = {}; for (const k of ['b', '10', '9', 'a', '\ud83d\ude00', '\ufb33', '\u20ac', '\r', '1', '\u0080', '\u00f6']) o[k] = 1;
    const keys = [...canonicalJsonV2(o).matchAll(/"((?:[^"\\]|\\.)*)":1/g)].map((m) => JSON.parse(`"${m[1]}"`));
    expect(keys).toEqual(['\r', '1', '10', '9', 'a', '\u0080', '\u00f6', '\u20ac', '\ud83d\ude00', '\ufb33', 'b'].sort());
    expect(keys.indexOf('\ud83d\ude00')).toBeLessThan(keys.indexOf('\ufb33'));   // UTF-16 order (0xD83D < 0xFB33), NOT code point order
    expect(keys.indexOf('10')).toBeLessThan(keys.indexOf('9'));                   // string order, not numeric
  });
  it('arrays keep order; empty containers; nested sorting; top-level scalars allowed', () => {
    expect(canonicalJsonV2([3, 1, [2], {}, []])).toBe('[3,1,[2],{},[]]'); expect(canonicalJsonV2({ b: { d: 1, c: 2 }, a: [] })).toBe('{"a":[],"b":{"c":2,"d":1}}');
    expect(canonicalJsonV2(null)).toBe('null'); expect(canonicalJsonV2(true)).toBe('true'); expect(canonicalJsonV2('x')).toBe('"x"');
  });
  it('very deep nesting fails closed (stack limit) instead of hashing a truncated form', () => {
    let o: any = {}; const root = o; for (let i = 0; i < 200000; i++) { o.n = {}; o = o.n; }
    expect(() => canonicalJsonV2(root)).toThrow();
  });
});

describe('DOCUMENTED DEVIATIONS from RFC 8785 (JSON data model) and refusals', () => {
  it('DEVIATES: undefined object members are omitted (TypeScript optional fields); JCS has no undefined', () => { expect(canonicalJsonV2({ a: 1, b: undefined })).toBe('{"a":1}'); });
  it('REFUSES: undefined as array element or top-level value', () => { expect(() => canonicalJsonV2([undefined])).toThrow('CANONICAL_V2_UNDEFINED'); expect(() => canonicalJsonV2(undefined)).toThrow('CANONICAL_V2_UNDEFINED'); });
  it('DEVIATES: Date is serialised through toJSON (ISO string); an invalid Date (toJSON null) becomes null', () => { expect(canonicalJsonV2(new Date(0))).toBe('"1970-01-01T00:00:00.000Z"'); expect(canonicalJsonV2(new Date(NaN))).toBe('null'); });
  it('REFUSES: Map, Set, typed arrays, class instances, functions, symbols, cycles', () => {
    for (const v of [new Map(), new Set(), new Uint8Array(1), new (class X { a = 1; })(), () => 1, Symbol('s')]) expect(() => canonicalJsonV2({ v })).toThrow();
    const c: any = {}; c.c = c; expect(() => canonicalJsonV2(c)).toThrow('CANONICAL_V2_CYCLE');
  });
  it('DEVIATES: objects with a custom toJSON are serialised through it (only Date is used in this code base)', () => { expect(canonicalJsonV2({ x: { toJSON: () => 'S' } })).toBe('{"x":"S"}'); });
  it('DUPLICATE KEYS: JSON.parse keeps the last (so hashes of parsed values differ from a strict first/any-duplicate-rejecting verifier); parseStrictJson rejects them', () => {
    const t = '{"a":1,"a":2}';
    expect(canonicalJsonV2(JSON.parse(t))).toBe('{"a":2}');
    expect(() => parseStrictJson(t)).toThrow('STRICT_JSON_DUPLICATE_KEY');
    expect(() => parseStrictJson('{"a":{"b":1,"b":1}}')).toThrow('STRICT_JSON_DUPLICATE_KEY');
    expect(() => parseStrictJson('{"\\u0061":1,"a":2}')).toThrow('STRICT_JSON_DUPLICATE_KEY');   // same key after unescaping
    expect(canonicalJsonV2(parseStrictJson('{"b":[1,{"y":2,"x":1}],"a":"\\u00e9"}'))).toBe('{"a":"\u00e9","b":[1,{"x":1,"y":2}]}');
  });
  it('strict parser: malformed text, trailing content, lone surrogate escape and depth are refused; __proto__ is an ordinary key', () => {
    for (const bad of ['{"a":1,}', '[1,]', '{a:1}', '{"a":1} x', '"\\ud800"', '01', '+1', '']) expect(() => parseStrictJson(bad), bad).toThrow();
    expect(() => parseStrictJson('['.repeat(600) + ']'.repeat(600))).toThrow('STRICT_JSON_TOO_DEEP');
    expect(canonicalJsonV2(parseStrictJson('{"__proto__":{"x":1},"a":1}'))).toBe('{"__proto__":{"x":1},"a":1}');
  });
});
