/** Protocol v1 canonical JSON: UTF-16 key ordering, ECMAScript finite number
 * spelling, UTF-8 bytes, no Unicode normalization. Not a general object codec. */
export function canonical(value: unknown): string {
  const active = new Set<object>();
  let nodes = 0;
  function encode(v: unknown, depth: number): string {
    if (++nodes > 100000 || depth > 64) throw new Error("protocol size/depth limit");
    if (v === null) return "null";
    if (typeof v === "boolean") return String(v);
    if (typeof v === "number") {
      if (!Number.isFinite(v) || Object.is(v, -0)) throw new Error("unsupported number");
      return JSON.stringify(v);
    }
    if (typeof v === "string") {
      // Reject unpaired surrogates rather than let UTF-8 replacement lose identity.
      for (let i = 0; i < v.length; i++) {
        const c = v.charCodeAt(i);
        if (c >= 0xd800 && c <= 0xdbff) {
          const next = v.charCodeAt(++i);
          if (!(next >= 0xdc00 && next <= 0xdfff)) throw new Error("unpaired surrogate");
        } else if (c >= 0xdc00 && c <= 0xdfff) throw new Error("unpaired surrogate");
      }
      return JSON.stringify(v);
    }
    if (typeof v !== "object") throw new Error("unsupported JSON value");
    if (active.has(v)) throw new Error("cyclic JSON");
    const array = Array.isArray(v);
    if (!array && Object.getPrototypeOf(v) !== Object.prototype && Object.getPrototypeOf(v) !== null) throw new Error("non-plain object");
    if (Object.getOwnPropertySymbols(v).length) throw new Error("symbol key");
    const descriptors = Object.getOwnPropertyDescriptors(v);
    for (const [key, d] of Object.entries(descriptors)) {
      if (array && key === "length") continue;
      if (!d.enumerable || !("value" in d)) throw new Error("hidden/accessor property");
    }
    active.add(v);
    let result: string;
    if (array) {
      if (Object.keys(v).length !== v.length) throw new Error("sparse/extended array");
      const parts: string[] = [];
      for (let i = 0; i < v.length; i++) {
        if (!Object.hasOwn(v, i)) throw new Error("sparse array");
        parts.push(encode(v[i], depth + 1));
      }
      result = `[${parts.join(",")}]`;
    } else {
      result = `{${Object.keys(v).sort().map(k => `${encode(k, depth + 1)}:${encode(descriptors[k]!.value, depth + 1)}`).join(",")}}`;
    }
    active.delete(v);
    return result;
  }
  const result = encode(value, 0);
  if (new TextEncoder().encode(result).length > 1048576) throw new Error("protocol byte limit");
  return result;
}
export type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
export function snapshot<T>(value: T): T { return JSON.parse(canonical(value)) as T; }
/** Host supplies standards-compliant WebCrypto; never a cloud hashing service. */
export async function hash(value: unknown, crypto: Pick<Crypto, "subtle"> = globalThis.crypto): Promise<string> {
  const bytes = new TextEncoder().encode(canonical(value));
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, "0")).join("");
}
