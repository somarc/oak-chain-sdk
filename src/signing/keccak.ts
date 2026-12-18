/**
 * Oak Chain SDK - Keccak-256
 *
 * Ethereum's Keccak-256 (original Keccak padding, not FIPS SHA3-256), with no
 * dependency so the SDK can hash envelopes in browsers and on every supported
 * Node version. Lanes are kept as pairs of 32-bit words (low, high).
 */

const RATE = 136; // bytes absorbed per permutation for a 256-bit output

const PI: number[] = [];
const ROTL: number[] = [];
const IOTA_LO: number[] = [];
const IOTA_HI: number[] = [];

(function init() {
  let r = 1n;
  for (let round = 0, x = 1, y = 0; round < 24; round++) {
    [x, y] = [y, (2 * x + 3 * y) % 5];
    PI.push(2 * (5 * y + x));
    ROTL.push((((round + 1) * (round + 2)) / 2) % 64);
    let t = 0n;
    for (let j = 0; j < 7; j++) {
      r = ((r << 1n) ^ ((r >> 7n) * 0x71n)) % 256n;
      if (r & 2n) t ^= 1n << ((1n << BigInt(j)) - 1n);
    }
    IOTA_LO.push(Number(t & 0xffffffffn));
    IOTA_HI.push(Number(t >> 32n));
  }
})();

// Rotate the 64-bit lane (lo, hi) left by s (1..63): new low word, new high word.
const rotLo = (lo: number, hi: number, s: number): number =>
  s > 32 ? (hi << (s - 32)) | (lo >>> (64 - s)) : (lo << s) | (hi >>> (32 - s));
const rotHi = (lo: number, hi: number, s: number): number =>
  s > 32 ? (lo << (s - 32)) | (hi >>> (64 - s)) : (hi << s) | (lo >>> (32 - s));

function permute(s: Uint32Array): void {
  const b = new Uint32Array(10);
  for (let round = 0; round < 24; round++) {
    // θ
    for (let x = 0; x < 10; x++) b[x] = s[x]! ^ s[x + 10]! ^ s[x + 20]! ^ s[x + 30]! ^ s[x + 40]!;
    for (let x = 0; x < 10; x += 2) {
      const next = (x + 2) % 10;
      const prev = (x + 8) % 10;
      const tLo = rotLo(b[next]!, b[next + 1]!, 1) ^ b[prev]!;
      const tHi = rotHi(b[next]!, b[next + 1]!, 1) ^ b[prev + 1]!;
      for (let y = 0; y < 50; y += 10) {
        s[x + y]! ^= tLo;
        s[x + y + 1]! ^= tHi;
      }
    }
    // ρ and π
    let curLo = s[2]!;
    let curHi = s[3]!;
    for (let t = 0; t < 24; t++) {
      const shift = ROTL[t]!;
      const lo = rotLo(curLo, curHi, shift);
      const hi = rotHi(curLo, curHi, shift);
      const target = PI[t]!;
      curLo = s[target]!;
      curHi = s[target + 1]!;
      s[target] = lo;
      s[target + 1] = hi;
    }
    // χ
    for (let y = 0; y < 50; y += 10) {
      for (let x = 0; x < 10; x++) b[x] = s[y + x]!;
      for (let x = 0; x < 10; x++) s[y + x]! ^= ~b[(x + 2) % 10]! & b[(x + 4) % 10]!;
    }
    // ι
    s[0]! ^= IOTA_LO[round]!;
    s[1]! ^= IOTA_HI[round]!;
  }
}

/**
 * Keccak-256 of the given bytes (32-byte result).
 */
export function keccak256(data: Uint8Array): Uint8Array {
  const blocks = Math.floor(data.length / RATE) + 1;
  const padded = new Uint8Array(blocks * RATE);
  padded.set(data);
  padded[data.length]! ^= 0x01;
  padded[padded.length - 1]! ^= 0x80;

  const state = new Uint32Array(50);
  for (let offset = 0; offset < padded.length; offset += RATE) {
    for (let i = 0; i < RATE / 4; i++) {
      const p = offset + i * 4;
      state[i]! ^= padded[p]! | (padded[p + 1]! << 8) | (padded[p + 2]! << 16) | (padded[p + 3]! << 24);
    }
    permute(state);
  }

  const out = new Uint8Array(32);
  for (let i = 0; i < 8; i++) {
    const word = state[i]!;
    out[i * 4] = word & 0xff;
    out[i * 4 + 1] = (word >>> 8) & 0xff;
    out[i * 4 + 2] = (word >>> 16) & 0xff;
    out[i * 4 + 3] = (word >>> 24) & 0xff;
  }
  return out;
}
