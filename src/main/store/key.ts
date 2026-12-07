import { chmodSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export const KEY_FILE = "key";

const cache = new Map<string, { stamp: string; value: string | null }>();

export function readStoredKey(dir: string): string | null {
  const path = join(dir, KEY_FILE);
  let stamp: string | null = null;
  try {
    const st = statSync(path);
    stamp = `${st.size}:${st.mtimeMs}:${st.ctimeMs}`;
    const hit = cache.get(path);
    if (hit && hit.stamp === stamp) return hit.value;
  } catch { /* fall through to readFileSync so virtual/mocked fs works */ }
  try {
    const key = readFileSync(path, "utf8").trim();
    const value = key.length >= 8 ? key : null;
    if (stamp) cache.set(path, { stamp, value });
    return value;
  } catch {
    cache.delete(path);
    return null;
  }
}

export function writeStoredKey(dir: string, raw: string): void {
  const key = raw.trim();
  if (key.length < 8) throw new Error("密钥看起来不完整");
  mkdirSync(dir, { recursive: true });
  const path = join(dir, KEY_FILE);
  writeFileSync(path, `${key}\n`, { mode: 0o600 });
  chmodSync(path, 0o600);
  cache.delete(path);
}
