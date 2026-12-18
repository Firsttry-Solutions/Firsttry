/**
 * Shared primitives for the Lane 1 enterprise contracts: canonical JSON, sha256, strict UTC timestamps, JSON-safety, deep freeze, strict schema compile.
 *
 * Canonical JSON is the repository's existing `canonicalStringify` (src/utils/canonicalJson.ts: sorted keys, undefined/Date/NaN/function/circular all
 * THROW), so every hash here is computed the same way the hash chain computes its own. There is no clock and no randomness in this module family:
 * every timestamp is supplied by the caller.
 */
import { createHash } from 'crypto';
import Ajv from 'ajv';
import { canonicalStringify } from '../../utils/canonicalJson';

export const canonicalJson = (v: unknown): string => canonicalStringify(v);
export const sha256Hex = (text: string): string => createHash('sha256').update(text, 'utf8').digest('hex');
/** sha256 over the canonical JSON of a value. */
export const contentHashOf = (v: unknown): string => sha256Hex(canonicalStringify(v));
export const byteLength = (text: string): number => Buffer.byteLength(text, 'utf8');

export const HEX64 = /^[0-9a-f]{64}$/;

/** Strict UTC timestamp: ISO 8601 with a Z suffix. Offsets, date-only values and impossible calendar dates are refused. */
const UTC_RE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(\.\d{1,3})?Z$/;
export const UTC_ISO_PATTERN = '^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}(\\.\\d{1,3})?Z$';
export function parseUtcIso(v: unknown): number | null {
  if (typeof v !== 'string') return null;
  const m = UTC_RE.exec(v);
  if (!m) return null;
  const ms = Date.parse(v);
  if (!Number.isFinite(ms)) return null;
  // Date.parse normalises 2026-02-31 to March; require the calendar fields to survive the round trip.
  const d = new Date(ms);
  const same = d.getUTCFullYear() === Number(m[1]) && d.getUTCMonth() + 1 === Number(m[2]) && d.getUTCDate() === Number(m[3])
    && d.getUTCHours() === Number(m[4]) && d.getUTCMinutes() === Number(m[5]) && d.getUTCSeconds() === Number(m[6]);
  return same ? ms : null;
}

export type JsonValue = null | boolean | number | string | JsonValue[] | { [k: string]: JsonValue };
export const MAX_JSON_DEPTH = 16;
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

/** True only for plain JSON data: no undefined, functions, symbols, bigint, non-finite numbers, Dates, Maps, class instances, circularity, or prototype keys. */
export function isJsonSafe(v: unknown, depth = 0): boolean {
  if (depth > MAX_JSON_DEPTH) return false;
  if (v === null || typeof v === 'boolean' || typeof v === 'string') return true;
  if (typeof v === 'number') return Number.isFinite(v);
  if (Array.isArray(v)) return v.every(x => isJsonSafe(x, depth + 1));
  if (typeof v === 'object') {
    const proto = Object.getPrototypeOf(v);
    if (proto !== Object.prototype && proto !== null) return false;
    if (Object.getOwnPropertySymbols(v as object).length > 0) return false;
    return Object.keys(v as object).every(k => !FORBIDDEN_KEYS.has(k) && isJsonSafe((v as Record<string, unknown>)[k], depth + 1));
  }
  return false;
}

/** Calls fn for every string value (and every key) inside a JSON-safe value. */
export function visitStrings(v: unknown, fn: (s: string) => void, depth = 0): void {
  if (depth > MAX_JSON_DEPTH) return;
  if (typeof v === 'string') fn(v);
  else if (Array.isArray(v)) v.forEach(x => visitStrings(x, fn, depth + 1));
  else if (v && typeof v === 'object') for (const k of Object.keys(v)) { fn(k); visitStrings((v as Record<string, unknown>)[k], fn, depth + 1); }
}

/** Deep, recursive freeze of a plain structure (used on copies, never on caller input). */
export function deepFreeze<T>(v: T): T {
  if (v && typeof v === 'object' && !Object.isFrozen(v)) {
    Object.freeze(v);
    for (const k of Object.keys(v as object)) deepFreeze((v as Record<string, unknown>)[k]);
  }
  return v;
}

/** Deep copy of JSON-safe data (structuredClone semantics for plain data), so a stored value never aliases caller input. */
export const cloneJson = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;

/** Result type. Both arms declare both fields (the other optional) so callers can read `.value` / `.errors` under this repository's non-strict tsconfig, where boolean discriminants do not narrow. */
export type Validation<T> = { ok: true; value: T; errors?: undefined } | { ok: false; errors: string[]; value?: undefined };
export const fail = (...errors: string[]): { ok: false; errors: string[]; value?: undefined } => ({ ok: false, errors });

const ajv = new Ajv({ allErrors: true, strict: true, allowUnionTypes: false });

/**
 * Compile a strict schema (callers set additionalProperties:false on every object). The returned function yields error CODES only
 * (`SCHEMA:<path>:<keyword>[:<property>]`): it never echoes the rejected value, which may be an identifier.
 */
export function compileStrict(schema: object): (input: unknown) => string[] {
  const validate = ajv.compile(schema);
  return (input: unknown) => {
    if (validate(input)) return [];
    const errs = (validate.errors ?? []).map(e => {
      const extra = e.keyword === 'additionalProperties' ? `:${String((e.params as { additionalProperty?: string }).additionalProperty ?? '').slice(0, 40)}` : '';
      return `SCHEMA:${e.instancePath || '/'}:${e.keyword}${extra}`.slice(0, 120);
    });
    return [...new Set(errs)].sort();
  };
}
