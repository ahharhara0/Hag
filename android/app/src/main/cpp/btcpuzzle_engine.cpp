#include "btcpuzzle_engine.h"

#include <algorithm>
#include <chrono>
#include <cstring>
#include <mutex>
#include <random>
#include <thread>
#include <utility>

#if defined(__AVX2__)
#include <immintrin.h>
#endif

#if defined(__aarch64__)
#include <arm_neon.h>
#endif

#if defined(__linux__) || defined(__ANDROID__)
#include <sys/auxv.h>
#include <sys/resource.h>
#include <unistd.h>
#if defined(__aarch64__)
#ifndef HWCAP_SHA2
#define HWCAP_SHA2 (1 << 6)
#endif
#endif
#endif

namespace btcpuzzle {

// Declared in sha256_arm_crypto.cpp
void sha256_single_block_arm_crypto(const uint32_t w16[16], uint32_t outDigest8[8]);
void sha256_4x_arm_crypto(const uint32_t w16_lanes[4][16], uint32_t outDigest_lanes[4][8]);
bool armCryptoCompiled();

namespace {

constexpr int SYM_HALF = 512;
constexpr int SYM_BATCH_SIZE = 2 * SYM_HALF + 1; // 1025 keys per symmetric batch
constexpr int L1_BATCH_SIZE = SYM_HALF + 1;      // 512 offsets + 1 stride folded into one fe_inv

// secp256k1 field prime p = 2^256 - 2^32 - 977
constexpr U256 SECP_P = {{
    0xfffffffefffffc2fULL,
    0xffffffffffffffffULL,
    0xffffffffffffffffULL,
    0xffffffffffffffffULL,
}};

// Generator G affine coordinates
constexpr U256 SECP_GX = {{
    0x59f2815b16f81798ULL,
    0x029bfcdb2dce28d9ULL,
    0x55a06295ce870b07ULL,
    0x79be667ef9dcbbacULL,
}};

constexpr U256 SECP_GY = {{
    0x9c47d08ffb10d4b8ULL,
    0xfd17b448a6855419ULL,
    0x5da4fbfc0e1108a8ULL,
    0x483ada7726a3c465ULL,
}};

constexpr uint64_t SECP_K_FOLD = 0x1000003d1ULL; // 2^32 + 977

inline U256 u256FromU64(uint64_t v) {
  return U256{{v, 0, 0, 0}};
}

inline bool isZeroU256(const U256& a) {
  return (a.d[0] | a.d[1] | a.d[2] | a.d[3]) == 0;
}

int bitLengthU256(const U256& a) {
  for (int i = 3; i >= 0; --i) {
    if (a.d[i] != 0) {
#if defined(__GNUC__) || defined(__clang__)
      int b = 64 - __builtin_clzll(a.d[i]);
#else
      uint64_t x = a.d[i];
      int b = 0;
      while (x) {
        x >>= 1;
        b++;
      }
#endif
      return i * 64 + b;
    }
  }
  return 0;
}

inline int getBitU256(const U256& a, int bitIdx) {
  return (a.d[bitIdx >> 6] >> (bitIdx & 63)) & 1;
}

U256 shrU256(const U256& a, int shift) {
  if (shift <= 0) return a;
  if (shift >= 256) return U256{{0, 0, 0, 0}};
  U256 r{{0, 0, 0, 0}};
  int wordShift = shift >> 6;
  int bitShift = shift & 63;
  for (int i = 0; i + wordShift < 4; ++i) {
    r.d[i] = a.d[i + wordShift] >> bitShift;
    if (bitShift > 0 && i + wordShift + 1 < 4) {
      r.d[i] |= a.d[i + wordShift + 1] << (64 - bitShift);
    }
  }
  return r;
}

U256 shlU256(const U256& a, int shift) {
  if (shift <= 0) return a;
  if (shift >= 256) return U256{{0, 0, 0, 0}};
  U256 r{{0, 0, 0, 0}};
  int wordShift = shift >> 6;
  int bitShift = shift & 63;
  for (int i = 3; i >= wordShift; --i) {
    r.d[i] = a.d[i - wordShift] << bitShift;
    if (bitShift > 0 && i - wordShift - 1 >= 0) {
      r.d[i] |= a.d[i - wordShift - 1] >> (64 - bitShift);
    }
  }
  return r;
}

U256 maskLowBitsU256(const U256& a, int bits) {
  if (bits <= 0) return U256{{0, 0, 0, 0}};
  if (bits >= 256) return a;
  U256 r = a;
  int fullWords = bits >> 6;
  int remBits = bits & 63;
  if (remBits > 0 && fullWords < 4) {
    r.d[fullWords] &= ((1ULL << remBits) - 1ULL);
    fullWords++;
  }
  for (int i = fullWords; i < 4; ++i) {
    r.d[i] = 0;
  }
  return r;
}

U256 orU256(const U256& a, const U256& b) {
  return U256{{a.d[0] | b.d[0], a.d[1] | b.d[1], a.d[2] | b.d[2], a.d[3] | b.d[3]}};
}

U256 xorU256(const U256& a, const U256& b) {
  return U256{{a.d[0] ^ b.d[0], a.d[1] ^ b.d[1], a.d[2] ^ b.d[2], a.d[3] ^ b.d[3]}};
}

void divModU256(const U256& a, const U256& b, U256& qOut, U256& rOut) {
  qOut = U256{{0, 0, 0, 0}};
  rOut = U256{{0, 0, 0, 0}};
  if (isZeroU256(b)) return;
  int msb = bitLengthU256(a);
  for (int i = msb - 1; i >= 0; --i) {
    rOut = shlU256(rOut, 1);
    rOut.d[0] |= static_cast<uint64_t>(getBitU256(a, i));
    if (compareU256(rOut, b) >= 0) {
      rOut = subU256(rOut, b);
      qOut.d[i >> 6] |= (1ULL << (i & 63));
    }
  }
}

U256 mulU256Low(const U256& a, const U256& b) {
#if defined(__SIZEOF_INT128__)
  uint64_t r[4] = {0, 0, 0, 0};
  for (int i = 0; i < 4; ++i) {
    unsigned __int128 carry = 0;
    for (int j = 0; i + j < 4; ++j) {
      unsigned __int128 cur = static_cast<unsigned __int128>(r[i + j]) +
                              static_cast<unsigned __int128>(a.d[i]) * b.d[j] + carry;
      r[i + j] = static_cast<uint64_t>(cur);
      carry = cur >> 64;
    }
  }
  return U256{{r[0], r[1], r[2], r[3]}};
#else
  uint32_t al[8], bl[8], rl[8] = {0};
  for (int i = 0; i < 4; ++i) {
    al[2 * i] = static_cast<uint32_t>(a.d[i]);
    al[2 * i + 1] = static_cast<uint32_t>(a.d[i] >> 32);
    bl[2 * i] = static_cast<uint32_t>(b.d[i]);
    bl[2 * i + 1] = static_cast<uint32_t>(b.d[i] >> 32);
  }
  for (int i = 0; i < 8; ++i) {
    uint64_t carry = 0;
    for (int j = 0; i + j < 8; ++j) {
      uint64_t cur = static_cast<uint64_t>(rl[i + j]) +
                     static_cast<uint64_t>(al[i]) * bl[j] + carry;
      rl[i + j] = static_cast<uint32_t>(cur);
      carry = cur >> 32;
    }
  }
  U256 out{};
  for (int i = 0; i < 4; ++i) {
    out.d[i] = static_cast<uint64_t>(rl[2 * i]) | (static_cast<uint64_t>(rl[2 * i + 1]) << 32);
  }
  return out;
#endif
}

// --- Field Arithmetic mod SECP_P (ARM64 Branchless Inline Assembly + Fast Solinas Reduction) ---

inline bool fe_gte_p(const U256& a) {
  return (a.d[3] == 0xffffffffffffffffULL) &&
         (a.d[2] == 0xffffffffffffffffULL) &&
         (a.d[1] == 0xffffffffffffffffULL) &&
         (a.d[0] >= 0xfffffffefffffc2fULL);
}

#if defined(__aarch64__)

__attribute__((always_inline)) inline U256 fe_reduce_carry_or_ge_p(
    uint64_t r0,
    uint64_t r1,
    uint64_t r2,
    uint64_t r3,
    uint64_t carry) {
  uint64_t t0, t1, t2, t3, c2;
  const uint64_t k = SECP_K_FOLD;
  asm(
      "adds %0, %5, %9\n\t"
      "adcs %1, %6, xzr\n\t"
      "adcs %2, %7, xzr\n\t"
      "adcs %3, %8, xzr\n\t"
      "cset %4, cs\n\t"
      : "=&r"(t0), "=&r"(t1), "=&r"(t2), "=&r"(t3), "=&r"(c2)
      : "r"(r0), "r"(r1), "r"(r2), "r"(r3), "r"(k)
      : "cc");
  const uint64_t reduce = carry | c2;
  return U256{{reduce ? t0 : r0, reduce ? t1 : r1, reduce ? t2 : r2, reduce ? t3 : r3}};
}

__attribute__((always_inline)) inline U256 fe_add(const U256& a, const U256& b) {
  uint64_t r0, r1, r2, r3, c;
  asm(
      "adds %0, %5, %9\n\t"
      "adcs %1, %6, %10\n\t"
      "adcs %2, %7, %11\n\t"
      "adcs %3, %8, %12\n\t"
      "cset %4, cs\n\t"
      : "=&r"(r0), "=&r"(r1), "=&r"(r2), "=&r"(r3), "=&r"(c)
      : "r"(a.d[0]), "r"(a.d[1]), "r"(a.d[2]), "r"(a.d[3]),
        "r"(b.d[0]), "r"(b.d[1]), "r"(b.d[2]), "r"(b.d[3])
      : "cc");
  return fe_reduce_carry_or_ge_p(r0, r1, r2, r3, c);
}

__attribute__((always_inline)) inline U256 fe_sub(const U256& a, const U256& b) {
  uint64_t r0, r1, r2, r3, borrow;
  asm(
      "subs %0, %5, %9\n\t"
      "sbcs %1, %6, %10\n\t"
      "sbcs %2, %7, %11\n\t"
      "sbcs %3, %8, %12\n\t"
      "cset %4, cc\n\t"
      : "=&r"(r0), "=&r"(r1), "=&r"(r2), "=&r"(r3), "=&r"(borrow)
      : "r"(a.d[0]), "r"(a.d[1]), "r"(a.d[2]), "r"(a.d[3]),
        "r"(b.d[0]), "r"(b.d[1]), "r"(b.d[2]), "r"(b.d[3])
      : "cc");
  uint64_t t0, t1, t2, t3;
  const uint64_t k = SECP_K_FOLD;
  asm(
      "subs %0, %4, %8\n\t"
      "sbcs %1, %5, xzr\n\t"
      "sbcs %2, %6, xzr\n\t"
      "sbc  %3, %7, xzr\n\t"
      : "=&r"(t0), "=&r"(t1), "=&r"(t2), "=&r"(t3)
      : "r"(r0), "r"(r1), "r"(r2), "r"(r3), "r"(k)
      : "cc");
  return U256{{borrow ? t0 : r0, borrow ? t1 : r1, borrow ? t2 : r2, borrow ? t3 : r3}};
}

#else

__attribute__((always_inline)) inline U256 fe_add(const U256& a, const U256& b) {
#if defined(__SIZEOF_INT128__)
  unsigned __int128 acc = static_cast<unsigned __int128>(a.d[0]) + b.d[0];
  U256 r;
  r.d[0] = static_cast<uint64_t>(acc);
  acc = (acc >> 64) + a.d[1] + b.d[1];
  r.d[1] = static_cast<uint64_t>(acc);
  acc = (acc >> 64) + a.d[2] + b.d[2];
  r.d[2] = static_cast<uint64_t>(acc);
  acc = (acc >> 64) + a.d[3] + b.d[3];
  r.d[3] = static_cast<uint64_t>(acc);
  uint64_t carry = static_cast<uint64_t>(acc >> 64);
  if (carry || fe_gte_p(r)) {
    unsigned __int128 s = static_cast<unsigned __int128>(r.d[0]) + SECP_K_FOLD;
    r.d[0] = static_cast<uint64_t>(s);
    s = (s >> 64) + r.d[1];
    r.d[1] = static_cast<uint64_t>(s);
    s = (s >> 64) + r.d[2];
    r.d[2] = static_cast<uint64_t>(s);
    s = (s >> 64) + r.d[3];
    r.d[3] = static_cast<uint64_t>(s);
  }
  return r;
#else
  U256 r = addU256(a, b);
  bool overflow = compareU256(r, a) < 0;
  if (overflow || fe_gte_p(r)) {
    r = subU256(r, SECP_P);
  }
  return r;
#endif
}

__attribute__((always_inline)) inline U256 fe_sub(const U256& a, const U256& b) {
#if defined(__SIZEOF_INT128__)
  U256 r;
  uint64_t borrow = 0;
  for (int i = 0; i < 4; ++i) {
    unsigned __int128 ai = a.d[i];
    unsigned __int128 bi = static_cast<unsigned __int128>(b.d[i]) + borrow;
    if (ai < bi) {
      r.d[i] = static_cast<uint64_t>(ai + (static_cast<unsigned __int128>(1) << 64) - bi);
      borrow = 1;
    } else {
      r.d[i] = static_cast<uint64_t>(ai - bi);
      borrow = 0;
    }
  }
  if (borrow) {
    unsigned __int128 acc = static_cast<unsigned __int128>(r.d[0]) + SECP_P.d[0];
    r.d[0] = static_cast<uint64_t>(acc);
    acc = (acc >> 64) + r.d[1] + SECP_P.d[1];
    r.d[1] = static_cast<uint64_t>(acc);
    acc = (acc >> 64) + r.d[2] + SECP_P.d[2];
    r.d[2] = static_cast<uint64_t>(acc);
    acc = (acc >> 64) + r.d[3] + SECP_P.d[3];
    r.d[3] = static_cast<uint64_t>(acc);
  }
  return r;
#else
  U256 r = subU256(a, b);
  if (compareU256(a, b) < 0) {
    r = addU256(r, SECP_P);
  }
  return r;
#endif
}

#endif // __aarch64__

__attribute__((always_inline)) inline U256 fe_mul(const U256& a, const U256& b) {
#if defined(__SIZEOF_INT128__)
  uint64_t t[8] = {0, 0, 0, 0, 0, 0, 0, 0};
  for (int i = 0; i < 4; ++i) {
    unsigned __int128 carry = 0;
    const uint64_t ai = a.d[i];
    for (int j = 0; j < 4; ++j) {
      unsigned __int128 cur = static_cast<unsigned __int128>(t[i + j]) +
                              static_cast<unsigned __int128>(ai) * b.d[j] + carry;
      t[i + j] = static_cast<uint64_t>(cur);
      carry = cur >> 64;
    }
    t[i + 4] = static_cast<uint64_t>(carry);
  }

  // First Solinas fold: t[0..3] + t[4..7] * (2^32 + 977)
  uint64_t s[5];
  unsigned __int128 acc = static_cast<unsigned __int128>(t[0]) +
                          static_cast<unsigned __int128>(t[4]) * SECP_K_FOLD;
  s[0] = static_cast<uint64_t>(acc);
  acc = (acc >> 64) + t[1] + static_cast<unsigned __int128>(t[5]) * SECP_K_FOLD;
  s[1] = static_cast<uint64_t>(acc);
  acc = (acc >> 64) + t[2] + static_cast<unsigned __int128>(t[6]) * SECP_K_FOLD;
  s[2] = static_cast<uint64_t>(acc);
  acc = (acc >> 64) + t[3] + static_cast<unsigned __int128>(t[7]) * SECP_K_FOLD;
  s[3] = static_cast<uint64_t>(acc);
  s[4] = static_cast<uint64_t>(acc >> 64);

  // Second fold: s[0..3] + s[4] * (2^32 + 977)
  U256 r;
  acc = static_cast<unsigned __int128>(s[0]) +
        static_cast<unsigned __int128>(s[4]) * SECP_K_FOLD;
  r.d[0] = static_cast<uint64_t>(acc);
  acc = (acc >> 64) + s[1];
  r.d[1] = static_cast<uint64_t>(acc);
  acc = (acc >> 64) + s[2];
  r.d[2] = static_cast<uint64_t>(acc);
  acc = (acc >> 64) + s[3];
  r.d[3] = static_cast<uint64_t>(acc);
  uint64_t top = static_cast<uint64_t>(acc >> 64);

  if (top) {
    acc = static_cast<unsigned __int128>(r.d[0]) +
          static_cast<unsigned __int128>(top) * SECP_K_FOLD;
    r.d[0] = static_cast<uint64_t>(acc);
    acc = (acc >> 64) + r.d[1];
    r.d[1] = static_cast<uint64_t>(acc);
    acc = (acc >> 64) + r.d[2];
    r.d[2] = static_cast<uint64_t>(acc);
    acc = (acc >> 64) + r.d[3];
    r.d[3] = static_cast<uint64_t>(acc);
  }
#if defined(__aarch64__)
  return fe_reduce_carry_or_ge_p(r.d[0], r.d[1], r.d[2], r.d[3], 0);
#else
  if (fe_gte_p(r)) {
    r = subU256(r, SECP_P);
  }
  return r;
#endif
#else
  // Portable 32-bit limb multiplication + Solinas reduction for armeabi-v7a
  uint32_t al[8], bl[8], t[16] = {0};
  for (int i = 0; i < 4; ++i) {
    al[2 * i] = static_cast<uint32_t>(a.d[i]);
    al[2 * i + 1] = static_cast<uint32_t>(a.d[i] >> 32);
    bl[2 * i] = static_cast<uint32_t>(b.d[i]);
    bl[2 * i + 1] = static_cast<uint32_t>(b.d[i] >> 32);
  }
  for (int i = 0; i < 8; ++i) {
    uint64_t carry = 0;
    for (int j = 0; j < 8; ++j) {
      uint64_t cur = static_cast<uint64_t>(t[i + j]) +
                     static_cast<uint64_t>(al[i]) * bl[j] + carry;
      t[i + j] = static_cast<uint32_t>(cur);
      carry = cur >> 32;
    }
    t[i + 8] = static_cast<uint32_t>(carry);
  }

  uint64_t acc[10] = {0};
  for (int i = 0; i < 8; ++i) acc[i] = t[i];
  for (int i = 0; i < 8; ++i) {
    uint64_t hi = t[i + 8];
    acc[i] += hi * 977ULL;
    acc[i + 1] += hi;
  }
  for (int i = 0; i < 9; ++i) {
    acc[i + 1] += acc[i] >> 32;
    acc[i] &= 0xffffffffULL;
  }
  uint64_t carry = acc[8] | (acc[9] << 32);
  acc[8] = 0;
  acc[9] = 0;
  uint64_t c0 = carry * 977ULL;
  uint64_t c1 = carry;
  acc[0] += c0 & 0xffffffffULL;
  acc[1] += (c0 >> 32) + (c1 & 0xffffffffULL);
  acc[2] += (c1 >> 32);
  for (int i = 0; i < 8; ++i) {
    acc[i + 1] += acc[i] >> 32;
    acc[i] &= 0xffffffffULL;
  }
  if (acc[8]) {
    uint64_t extra = acc[8];
    acc[0] += extra * 977ULL;
    acc[1] += extra;
    for (int i = 0; i < 7; ++i) {
      acc[i + 1] += acc[i] >> 32;
      acc[i] &= 0xffffffffULL;
    }
  }

  U256 r;
  for (int i = 0; i < 4; ++i) {
    r.d[i] = acc[2 * i] | (acc[2 * i + 1] << 32);
  }
  if (fe_gte_p(r)) {
    r = subU256(r, SECP_P);
  }
  return r;
#endif
}

__attribute__((always_inline)) inline U256 fe_sqr(const U256& a) {
#if defined(__SIZEOF_INT128__)
  uint64_t t[8] = {0, 0, 0, 0, 0, 0, 0, 0};

  for (int i = 0; i < 3; ++i) {
    unsigned __int128 carry = 0;
    const uint64_t ai = a.d[i];
    for (int j = i + 1; j < 4; ++j) {
      unsigned __int128 cur = static_cast<unsigned __int128>(t[i + j]) +
                              static_cast<unsigned __int128>(ai) * a.d[j] + carry;
      t[i + j] = static_cast<uint64_t>(cur);
      carry = cur >> 64;
    }
    t[i + 4] += static_cast<uint64_t>(carry);
  }

  for (int i = 7; i >= 1; --i) {
    t[i] = (t[i] << 1) | (t[i - 1] >> 63);
  }
  t[0] <<= 1;

  unsigned __int128 acc = 0;
  for (int i = 0; i < 4; ++i) {
    unsigned __int128 sq = static_cast<unsigned __int128>(a.d[i]) * a.d[i];
    acc += static_cast<unsigned __int128>(t[2 * i]) + static_cast<uint64_t>(sq);
    t[2 * i] = static_cast<uint64_t>(acc);
    acc = (acc >> 64) + t[2 * i + 1] + (sq >> 64);
    t[2 * i + 1] = static_cast<uint64_t>(acc);
    acc >>= 64;
  }

  uint64_t s[5];
  unsigned __int128 f = static_cast<unsigned __int128>(t[0]) +
                        static_cast<unsigned __int128>(t[4]) * SECP_K_FOLD;
  s[0] = static_cast<uint64_t>(f);
  f = (f >> 64) + t[1] + static_cast<unsigned __int128>(t[5]) * SECP_K_FOLD;
  s[1] = static_cast<uint64_t>(f);
  f = (f >> 64) + t[2] + static_cast<unsigned __int128>(t[6]) * SECP_K_FOLD;
  s[2] = static_cast<uint64_t>(f);
  f = (f >> 64) + t[3] + static_cast<unsigned __int128>(t[7]) * SECP_K_FOLD;
  s[3] = static_cast<uint64_t>(f);
  s[4] = static_cast<uint64_t>(f >> 64);

  U256 r;
  f = static_cast<unsigned __int128>(s[0]) +
      static_cast<unsigned __int128>(s[4]) * SECP_K_FOLD;
  r.d[0] = static_cast<uint64_t>(f);
  f = (f >> 64) + s[1];
  r.d[1] = static_cast<uint64_t>(f);
  f = (f >> 64) + s[2];
  r.d[2] = static_cast<uint64_t>(f);
  f = (f >> 64) + s[3];
  r.d[3] = static_cast<uint64_t>(f);
  uint64_t top = static_cast<uint64_t>(f >> 64);

  if (top) {
    f = static_cast<unsigned __int128>(r.d[0]) +
        static_cast<unsigned __int128>(top) * SECP_K_FOLD;
    r.d[0] = static_cast<uint64_t>(f);
    f = (f >> 64) + r.d[1];
    r.d[1] = static_cast<uint64_t>(f);
    f = (f >> 64) + r.d[2];
    r.d[2] = static_cast<uint64_t>(f);
    f = (f >> 64) + r.d[3];
    r.d[3] = static_cast<uint64_t>(f);
  }
#if defined(__aarch64__)
  return fe_reduce_carry_or_ge_p(r.d[0], r.d[1], r.d[2], r.d[3], 0);
#else
  if (fe_gte_p(r)) {
    r = subU256(r, SECP_P);
  }
  return r;
#endif
#else
  return fe_mul(a, a);
#endif
}

// Addition chain for x^(p-2) mod p
U256 fe_inv(const U256& x) {
  U256 x2 = fe_mul(fe_sqr(x), x);
  U256 x3 = fe_mul(fe_sqr(x2), x);
  U256 t = x3;
  for (int i = 0; i < 3; ++i) t = fe_sqr(t);
  U256 x6 = fe_mul(t, x3);
  t = x6;
  for (int i = 0; i < 3; ++i) t = fe_sqr(t);
  U256 x9 = fe_mul(t, x3);
  t = x9;
  for (int i = 0; i < 2; ++i) t = fe_sqr(t);
  U256 x11 = fe_mul(t, x2);
  t = x11;
  for (int i = 0; i < 11; ++i) t = fe_sqr(t);
  U256 x22 = fe_mul(t, x11);
  t = x22;
  for (int i = 0; i < 22; ++i) t = fe_sqr(t);
  U256 x44 = fe_mul(t, x22);
  t = x44;
  for (int i = 0; i < 44; ++i) t = fe_sqr(t);
  U256 x88 = fe_mul(t, x44);
  t = x88;
  for (int i = 0; i < 88; ++i) t = fe_sqr(t);
  U256 x176 = fe_mul(t, x88);
  t = x176;
  for (int i = 0; i < 44; ++i) t = fe_sqr(t);
  U256 x220 = fe_mul(t, x44);
  t = x220;
  for (int i = 0; i < 3; ++i) t = fe_sqr(t);
  U256 x223 = fe_mul(t, x3);

  t = x223;
  for (int i = 0; i < 23; ++i) t = fe_sqr(t);
  t = fe_mul(t, x22);
  for (int i = 0; i < 5; ++i) t = fe_sqr(t);
  t = fe_mul(t, x);
  for (int i = 0; i < 3; ++i) t = fe_sqr(t);
  t = fe_mul(t, x2);
  for (int i = 0; i < 2; ++i) t = fe_sqr(t);
  return fe_mul(t, x);
}

struct AffinePt {
  U256 x;
  U256 y;
  bool infinity;
};

AffinePt ecDouble(const AffinePt& p) {
  if (p.infinity || isZeroU256(p.y)) return AffinePt{{}, {}, true};
  U256 x2 = fe_sqr(p.x);
  U256 threeX2 = fe_add(fe_add(x2, x2), x2);
  U256 twoY = fe_add(p.y, p.y);
  U256 lam = fe_mul(threeX2, fe_inv(twoY));
  U256 x3 = fe_sub(fe_sub(fe_sqr(lam), p.x), p.x);
  U256 y3 = fe_sub(fe_mul(lam, fe_sub(p.x, x3)), p.y);
  return AffinePt{x3, y3, false};
}

AffinePt ecAdd(const AffinePt& p, const AffinePt& q) {
  if (p.infinity) return q;
  if (q.infinity) return p;
  if (compareU256(p.x, q.x) == 0) {
    if (compareU256(p.y, q.y) == 0) return ecDouble(p);
    return AffinePt{{}, {}, true};
  }
  U256 dx = fe_sub(q.x, p.x);
  U256 dy = fe_sub(q.y, p.y);
  U256 lam = fe_mul(dy, fe_inv(dx));
  U256 x3 = fe_sub(fe_sub(fe_sqr(lam), p.x), q.x);
  U256 y3 = fe_sub(fe_mul(lam, fe_sub(p.x, x3)), p.y);
  return AffinePt{x3, y3, false};
}

struct JacPt {
  U256 X;
  U256 Y;
  U256 Z;
  bool infinity;
};

JacPt jacDouble(const JacPt& p) {
  if (p.infinity || isZeroU256(p.Y)) return JacPt{{}, {}, {}, true};
  U256 A = fe_sqr(p.X);
  U256 B = fe_sqr(p.Y);
  U256 C = fe_sqr(B);
  U256 xB = fe_mul(p.X, B);
  U256 twoxB = fe_add(xB, xB);
  U256 D = fe_add(twoxB, twoxB); // 4 * X * Y^2
  U256 E = fe_add(fe_add(A, A), A);
  U256 F = fe_sqr(E);
  U256 X3 = fe_sub(F, fe_add(D, D));
  U256 twoC = fe_add(C, C);
  U256 fourC = fe_add(twoC, twoC);
  U256 eightC = fe_add(fourC, fourC);
  U256 Y3 = fe_sub(fe_mul(E, fe_sub(D, X3)), eightC);
  U256 Z3 = fe_mul(fe_add(p.Y, p.Y), p.Z);
  return JacPt{X3, Y3, Z3, false};
}

// Mixed addition (madd-2007-bl): Jacobian P + Affine Q
JacPt jacAddAffine(const JacPt& p, const AffinePt& q) {
  if (q.infinity) return p;
  if (p.infinity) return JacPt{q.x, q.y, u256FromU64(1), false};

  U256 Z1Z1 = fe_sqr(p.Z);
  U256 U2 = fe_mul(q.x, Z1Z1);
  U256 S2 = fe_mul(q.y, fe_mul(p.Z, Z1Z1));
  U256 H = fe_sub(U2, p.X);
  U256 R = fe_sub(S2, p.Y);

  if (isZeroU256(H)) {
    if (isZeroU256(R)) return jacDouble(p);
    return JacPt{{}, {}, {}, true};
  }

  U256 HH = fe_sqr(H);
  U256 twoHH = fe_add(HH, HH);
  U256 I = fe_add(twoHH, twoHH);
  U256 J = fe_mul(H, I);
  U256 r = fe_add(R, R);
  U256 V = fe_mul(p.X, I);
  U256 X3 = fe_sub(fe_sub(fe_sqr(r), J), fe_add(V, V));
  U256 Y3 = fe_sub(fe_mul(r, fe_sub(V, X3)), fe_mul(fe_add(p.Y, p.Y), J));
  U256 Z3 = fe_mul(fe_add(p.Z, p.Z), H);
  return JacPt{X3, Y3, Z3, false};
}

struct GWindowTable {
  AffinePt pts[64][16];

  GWindowTable() {
    AffinePt base{SECP_GX, SECP_GY, false};
    for (int w = 0; w < 64; ++w) {
      pts[w][0] = AffinePt{{}, {}, true};
      pts[w][1] = base;
      for (int d = 2; d < 16; ++d) {
        pts[w][d] = ecAdd(pts[w][d - 1], base);
      }
      if (w + 1 < 64) {
        for (int s = 0; s < 4; ++s) {
          base = ecDouble(base);
        }
      }
    }
  }
};

const GWindowTable& getGWindowTable() {
  static GWindowTable table;
  return table;
}

AffinePt ecMulG(const U256& scalar) {
  const auto& table = getGWindowTable();
  JacPt acc{{}, {}, {}, true};
  int bits = bitLengthU256(scalar);
  int windows = (bits + 3) >> 2;
  for (int w = 0; w < windows; ++w) {
    int shift = (w & 15) * 4;
    int limb = w >> 4;
    uint32_t nib = static_cast<uint32_t>((scalar.d[limb] >> shift) & 0xfULL);
    if (nib != 0) {
      acc = jacAddAffine(acc, table.pts[w][nib]);
    }
  }
  if (acc.infinity || isZeroU256(acc.Z)) return AffinePt{{}, {}, true};
  U256 zInv = fe_inv(acc.Z);
  U256 zInv2 = fe_sqr(zInv);
  U256 zInv3 = fe_mul(zInv2, zInv);
  return AffinePt{fe_mul(acc.X, zInv2), fe_mul(acc.Y, zInv3), false};
}

// --- SHA-256 + RIPEMD-160 (Scalar Early-Abort, 4x ARM64 Crypto/NEON, 8x x86_64 AVX2) ---

constexpr uint32_t SHA256_K[64] = {
    0x428a2f98u, 0x71374491u, 0xb5c0fbcfu, 0xe9b5dba5u, 0x3956c25bu, 0x59f111f1u, 0x923f82a4u, 0xab1c5ed5u,
    0xd807aa98u, 0x12835b01u, 0x243185beu, 0x550c7dc3u, 0x72be5d74u, 0x80deb1feu, 0x9bdc06a7u, 0xc19bf174u,
    0xe49b69c1u, 0xefbe4786u, 0x0fc19dc6u, 0x240ca1ccu, 0x2de92c6fu, 0x4a7484aau, 0x5cb0a9dcu, 0x76f988dau,
    0x983e5152u, 0xa831c66du, 0xb00327c8u, 0xbf597fc7u, 0xc6e00bf3u, 0xd5a79147u, 0x06ca6351u, 0x14292967u,
    0x27b70a85u, 0x2e1b2138u, 0x4d2c6dfcu, 0x53380d13u, 0x650a7354u, 0x766a0abbu, 0x81c2c92eu, 0x92722c85u,
    0xa2bfe8a1u, 0xa81a664bu, 0xc24b8b70u, 0xc76c51a3u, 0xd192e819u, 0xd6990624u, 0xf40e3585u, 0x106aa070u,
    0x19a4c116u, 0x1e376c08u, 0x2748774cu, 0x34b0bcb5u, 0x391c0cb3u, 0x4ed8aa4au, 0x5b9cca4fu, 0x682e6ff3u,
    0x748f82eeu, 0x78a5636fu, 0x84c87814u, 0x8cc70208u, 0x90befffau, 0xa4506cebu, 0xbef9a3f7u, 0xc67178f2u,
};

constexpr uint8_t RMD_R1[80] = {
    0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15,
    7, 4, 13, 1, 10, 6, 15, 3, 12, 0, 9, 5, 2, 14, 11, 8,
    3, 10, 14, 4, 9, 15, 8, 1, 2, 7, 0, 6, 13, 11, 5, 12,
    1, 9, 11, 10, 0, 8, 12, 4, 13, 3, 7, 15, 14, 5, 6, 2,
    4, 0, 5, 9, 7, 12, 2, 10, 14, 1, 3, 8, 11, 6, 15, 13,
};

constexpr uint8_t RMD_R2[80] = {
    5, 14, 7, 0, 9, 2, 11, 4, 13, 6, 15, 8, 1, 10, 3, 12,
    6, 11, 3, 7, 0, 13, 5, 10, 14, 15, 8, 12, 4, 9, 1, 2,
    15, 5, 1, 3, 7, 14, 6, 9, 11, 8, 12, 2, 10, 0, 4, 13,
    8, 6, 4, 1, 3, 11, 15, 0, 5, 12, 2, 13, 9, 7, 10, 14,
    12, 15, 10, 4, 1, 5, 8, 7, 6, 2, 13, 14, 0, 3, 9, 11,
};

constexpr uint8_t RMD_S1[80] = {
    11, 14, 15, 12, 5, 8, 7, 9, 11, 13, 14, 15, 6, 7, 9, 8,
    7, 6, 8, 13, 11, 9, 7, 15, 7, 12, 15, 9, 11, 7, 13, 12,
    11, 13, 6, 7, 14, 9, 13, 15, 14, 8, 13, 6, 5, 12, 7, 5,
    11, 12, 14, 15, 14, 15, 9, 8, 9, 14, 5, 6, 8, 6, 5, 12,
    9, 15, 5, 11, 6, 8, 13, 12, 5, 12, 13, 14, 11, 8, 5, 6,
};

constexpr uint8_t RMD_S2[80] = {
    8, 9, 9, 11, 13, 15, 15, 5, 7, 7, 8, 11, 14, 14, 12, 6,
    9, 13, 15, 7, 12, 8, 9, 11, 7, 7, 12, 7, 6, 15, 13, 11,
    9, 7, 15, 11, 8, 6, 6, 14, 12, 13, 5, 14, 13, 13, 7, 5,
    15, 5, 8, 11, 14, 14, 6, 14, 6, 9, 12, 9, 12, 5, 15, 8,
    8, 5, 12, 9, 12, 5, 14, 6, 8, 13, 6, 5, 15, 13, 11, 11,
};

__attribute__((always_inline)) inline uint32_t rotr32(uint32_t x, uint32_t n) {
  return (x >> n) | (x << (32 - n));
}

__attribute__((always_inline)) inline uint32_t rotl32(uint32_t x, uint32_t n) {
  return (x << n) | (x >> (32 - n));
}

__attribute__((always_inline)) inline uint32_t swap32(uint32_t x) {
#if defined(__GNUC__) || defined(__clang__)
  return __builtin_bswap32(x);
#else
  return ((x & 0xffu) << 24) | ((x & 0xff00u) << 8) | ((x >> 8) & 0xff00u) | ((x >> 24) & 0xffu);
#endif
}

__attribute__((always_inline)) inline void sha256_single_block_portable(
    const uint32_t w16[16],
    uint32_t outDigest8[8]) {
  uint32_t w[64];
  for (int i = 0; i < 16; ++i) w[i] = w16[i];
  for (int i = 16; i < 64; ++i) {
    uint32_t s0w = w[i - 15];
    uint32_t s0 = rotr32(s0w, 7) ^ rotr32(s0w, 18) ^ (s0w >> 3);
    uint32_t s1w = w[i - 2];
    uint32_t s1 = rotr32(s1w, 17) ^ rotr32(s1w, 19) ^ (s1w >> 10);
    w[i] = w[i - 16] + s0 + w[i - 7] + s1;
  }

  uint32_t a = 0x6a09e667u, b = 0xbb67ae85u, c = 0x3c6ef372u, d = 0xa54ff53au;
  uint32_t e = 0x510e527fu, f = 0x9b05688cu, g = 0x1f83d9abu, h = 0x5be0cd19u;

  for (int i = 0; i < 64; ++i) {
    uint32_t S1 = rotr32(e, 6) ^ rotr32(e, 11) ^ rotr32(e, 25);
    uint32_t ch = (e & f) ^ (~e & g);
    uint32_t temp1 = h + S1 + ch + SHA256_K[i] + w[i];
    uint32_t S0 = rotr32(a, 2) ^ rotr32(a, 13) ^ rotr32(a, 22);
    uint32_t maj = (a & b) ^ (a & c) ^ (b & c);
    uint32_t temp2 = S0 + maj;
    h = g; g = f; f = e; e = d + temp1;
    d = c; c = b; b = a; a = temp1 + temp2;
  }

  outDigest8[0] = 0x6a09e667u + a;
  outDigest8[1] = 0xbb67ae85u + b;
  outDigest8[2] = 0x3c6ef372u + c;
  outDigest8[3] = 0xa54ff53au + d;
  outDigest8[4] = 0x510e527fu + e;
  outDigest8[5] = 0x9b05688cu + f;
  outDigest8[6] = 0x1f83d9abu + g;
  outDigest8[7] = 0x5be0cd19u + h;
}

__attribute__((always_inline)) inline void ripemd160_32bytes(
    const uint32_t shaDigest8[8],
    uint32_t out5Words[5]) {
  uint32_t m[16];
  for (int i = 0; i < 8; ++i) m[i] = swap32(shaDigest8[i]);
  m[8] = 0x80u;
  m[9] = 0; m[10] = 0; m[11] = 0; m[12] = 0; m[13] = 0;
  m[14] = 256u;
  m[15] = 0;

  uint32_t al = 0x67452301u, bl = 0xefcdab89u, cl = 0x98badcfeu, dl = 0x10325476u, el = 0xc3d2e1f0u;
  uint32_t ar = al, br = bl, cr = cl, dr = dl, er = el;

  for (int j = 0; j < 80; ++j) {
    uint32_t fl, kl, fr, kr;
    if (j < 16) {
      fl = bl ^ cl ^ dl; kl = 0x00000000u;
      fr = br ^ (cr | ~dr); kr = 0x50a28be6u;
    } else if (j < 32) {
      fl = (bl & cl) | (~bl & dl); kl = 0x5a827999u;
      fr = (br & dr) | (cr & ~dr); kr = 0x5c4dd124u;
    } else if (j < 48) {
      fl = (bl | ~cl) ^ dl; kl = 0x6ed9eba1u;
      fr = (br | ~cr) ^ dr; kr = 0x6d703ef3u;
    } else if (j < 64) {
      fl = (bl & dl) | (cl & ~dl); kl = 0x8f1bbcdcu;
      fr = (br & cr) | (~br & dr); kr = 0x7a6d76e9u;
    } else {
      fl = bl ^ (cl | ~dl); kl = 0xa953fd4eu;
      fr = br ^ cr ^ dr; kr = 0x00000000u;
    }

    uint32_t tl = rotl32(al + fl + m[RMD_R1[j]] + kl, RMD_S1[j]) + el;
    al = el; el = dl; dl = rotl32(cl, 10); cl = bl; bl = tl;

    uint32_t tr = rotl32(ar + fr + m[RMD_R2[j]] + kr, RMD_S2[j]) + er;
    ar = er; er = dr; dr = rotl32(cr, 10); cr = br; br = tr;
  }

  out5Words[0] = 0xefcdab89u + cl + dr;
  out5Words[1] = 0x98badcfeu + dl + er;
  out5Words[2] = 0x10325476u + el + ar;
  out5Words[3] = 0xc3d2e1f0u + al + br;
  out5Words[4] = 0x67452301u + bl + cr;
}

__attribute__((always_inline)) inline void packPubkeyWords9(
    const U256& x,
    uint32_t yParityBit,
    uint32_t wOut[9]) {
  const uint32_t prefix = 0x02u | yParityBit;
  wOut[0] = (prefix << 24) | static_cast<uint32_t>((x.d[3] >> 40) & 0xffffffULL);
  wOut[1] = static_cast<uint32_t>((x.d[3] >> 8) & 0xffffffffULL);
  wOut[2] = static_cast<uint32_t>(((x.d[3] & 0xffULL) << 24) | ((x.d[2] >> 40) & 0xffffffULL));
  wOut[3] = static_cast<uint32_t>((x.d[2] >> 8) & 0xffffffffULL);
  wOut[4] = static_cast<uint32_t>(((x.d[2] & 0xffULL) << 24) | ((x.d[1] >> 40) & 0xffffffULL));
  wOut[5] = static_cast<uint32_t>((x.d[1] >> 8) & 0xffffffffULL);
  wOut[6] = static_cast<uint32_t>(((x.d[1] & 0xffULL) << 24) | ((x.d[0] >> 40) & 0xffffffULL));
  wOut[7] = static_cast<uint32_t>((x.d[0] >> 8) & 0xffffffffULL);
  wOut[8] = static_cast<uint32_t>(((x.d[0] & 0xffULL) << 24) | 0x00800000ULL);
}

__attribute__((always_inline)) inline bool ripemd160_check_early(
    const uint32_t shaDigest8[8],
    uint32_t t0,
    uint32_t t1,
    uint32_t t2,
    uint32_t t3,
    uint32_t t4) {
  uint32_t m[16];
  for (int i = 0; i < 8; ++i) m[i] = swap32(shaDigest8[i]);
  m[8] = 0x80u;
  m[9] = 0; m[10] = 0; m[11] = 0; m[12] = 0; m[13] = 0;
  m[14] = 256u;
  m[15] = 0;

  uint32_t al = 0x67452301u, bl = 0xefcdab89u, cl = 0x98badcfeu, dl = 0x10325476u, el = 0xc3d2e1f0u;
  uint32_t ar = al, br = bl, cr = cl, dr = dl, er = el;

  // Run rounds 0..78: at end of j=78, cl_80 = bl and dr_80 = rotl32(cr, 10), so h0 is known!
  for (int j = 0; j < 79; ++j) {
    uint32_t fl, kl, fr, kr;
    if (j < 16) {
      fl = bl ^ cl ^ dl; kl = 0x00000000u;
      fr = br ^ (cr | ~dr); kr = 0x50a28be6u;
    } else if (j < 32) {
      fl = (bl & cl) | (~bl & dl); kl = 0x5a827999u;
      fr = (br & dr) | (cr & ~dr); kr = 0x5c4dd124u;
    } else if (j < 48) {
      fl = (bl | ~cl) ^ dl; kl = 0x6ed9eba1u;
      fr = (br | ~cr) ^ dr; kr = 0x6d703ef3u;
    } else if (j < 64) {
      fl = (bl & dl) | (cl & ~dl); kl = 0x8f1bbcdcu;
      fr = (br & cr) | (~br & dr); kr = 0x7a6d76e9u;
    } else {
      fl = bl ^ (cl | ~dl); kl = 0xa953fd4eu;
      fr = br ^ cr ^ dr; kr = 0x00000000u;
    }

    uint32_t tl = rotl32(al + fl + m[RMD_R1[j]] + kl, RMD_S1[j]) + el;
    al = el; el = dl; dl = rotl32(cl, 10); cl = bl; bl = tl;

    uint32_t tr = rotl32(ar + fr + m[RMD_R2[j]] + kr, RMD_S2[j]) + er;
    ar = er; er = dr; dr = rotl32(cr, 10); cr = br; br = tr;
  }

  uint32_t cl80 = bl;
  uint32_t dr80 = rotl32(cr, 10);
  uint32_t h0 = 0xefcdab89u + cl80 + dr80;
  if (__builtin_expect(h0 != t0, 1)) {
    return false;
  }

  // Round 79 completion on rare 2^-32 collision
  {
    constexpr int j = 79;
    uint32_t fl = bl ^ (cl | ~dl);
    uint32_t fr = br ^ cr ^ dr;
    uint32_t tl = rotl32(al + fl + m[RMD_R1[j]] + 0xa953fd4eu, RMD_S1[j]) + el;
    al = el; el = dl; dl = rotl32(cl, 10); cl = bl; bl = tl;
    uint32_t tr = rotl32(ar + fr + m[RMD_R2[j]], RMD_S2[j]) + er;
    ar = er; er = dr; dr = rotl32(cr, 10); cr = br; br = tr;
  }

  uint32_t h1 = 0x98badcfeu + dl + er;
  uint32_t h2 = 0x10325476u + el + ar;
  uint32_t h3 = 0xc3d2e1f0u + al + br;
  uint32_t h4 = 0x67452301u + bl + cr;
  return h1 == t1 && h2 == t2 && h3 == t3 && h4 == t4;
}

__attribute__((always_inline)) inline bool hashAndCheckAffine(
    const U256& x,
    const U256& y,
    uint32_t t0,
    uint32_t t1,
    uint32_t t2,
    uint32_t t3,
    uint32_t t4,
    bool useArmCrypto) {
  uint32_t w[16];
  packPubkeyWords9(x, static_cast<uint32_t>(y.d[0] & 1ULL), w);
  w[9] = 0; w[10] = 0; w[11] = 0; w[12] = 0; w[13] = 0; w[14] = 0;
  w[15] = 264u;
  uint32_t digest[8];
  if (useArmCrypto) {
    sha256_single_block_arm_crypto(w, digest);
  } else {
    sha256_single_block_portable(w, digest);
  }
  return ripemd160_check_early(digest, t0, t1, t2, t3, t4);
}

#if defined(__AVX2__)

__attribute__((always_inline)) inline __m256i avx_rotr32(__m256i x, int n) {
  return _mm256_or_si256(_mm256_srli_epi32(x, n), _mm256_slli_epi32(x, 32 - n));
}

template <int N>
__attribute__((always_inline)) inline __m256i avx_rotl32(__m256i x) {
  return _mm256_or_si256(_mm256_slli_epi32(x, N), _mm256_srli_epi32(x, 32 - N));
}

__attribute__((always_inline)) inline void sha256_8x_avx2(
    const __m256i w9[9],
    __m256i outDigest[8]) {
  __m256i w[16];
  for (int i = 0; i < 9; ++i) w[i] = w9[i];
  const __m256i zero = _mm256_setzero_si256();
  for (int i = 9; i < 15; ++i) w[i] = zero;
  w[15] = _mm256_set1_epi32(264);

  __m256i a = _mm256_set1_epi32(static_cast<int>(0x6a09e667u));
  __m256i b = _mm256_set1_epi32(static_cast<int>(0xbb67ae85u));
  __m256i c = _mm256_set1_epi32(static_cast<int>(0x3c6ef372u));
  __m256i d = _mm256_set1_epi32(static_cast<int>(0xa54ff53au));
  __m256i e = _mm256_set1_epi32(static_cast<int>(0x510e527fu));
  __m256i f = _mm256_set1_epi32(static_cast<int>(0x9b05688cu));
  __m256i g = _mm256_set1_epi32(static_cast<int>(0x1f83d9abu));
  __m256i h = _mm256_set1_epi32(static_cast<int>(0x5be0cd19u));

  const __m256i allOnes = _mm256_set1_epi32(-1);

  for (int i = 0; i < 64; ++i) {
    __m256i wi;
    if (i < 16) {
      wi = w[i];
    } else {
      int idx = i & 15;
      __m256i s0w = w[(idx + 1) & 15];
      __m256i s0 = _mm256_xor_si256(
          _mm256_xor_si256(avx_rotr32(s0w, 7), avx_rotr32(s0w, 18)),
          _mm256_srli_epi32(s0w, 3));
      __m256i s1w = w[(idx + 14) & 15];
      __m256i s1 = _mm256_xor_si256(
          _mm256_xor_si256(avx_rotr32(s1w, 17), avx_rotr32(s1w, 19)),
          _mm256_srli_epi32(s1w, 10));
      wi = _mm256_add_epi32(_mm256_add_epi32(w[idx], s0), _mm256_add_epi32(w[(idx + 9) & 15], s1));
      w[idx] = wi;
    }

    __m256i S1 = _mm256_xor_si256(
        _mm256_xor_si256(avx_rotr32(e, 6), avx_rotr32(e, 11)),
        avx_rotr32(e, 25));
    __m256i ch = _mm256_xor_si256(_mm256_and_si256(e, f), _mm256_andnot_si256(e, g));
    __m256i kv = _mm256_set1_epi32(static_cast<int>(SHA256_K[i]));
    __m256i temp1 = _mm256_add_epi32(
        _mm256_add_epi32(h, S1),
        _mm256_add_epi32(ch, _mm256_add_epi32(kv, wi)));

    __m256i S0 = _mm256_xor_si256(
        _mm256_xor_si256(avx_rotr32(a, 2), avx_rotr32(a, 13)),
        avx_rotr32(a, 22));
    __m256i maj = _mm256_xor_si256(
        _mm256_and_si256(a, b),
        _mm256_xor_si256(_mm256_and_si256(a, c), _mm256_and_si256(b, c)));
    __m256i temp2 = _mm256_add_epi32(S0, maj);

    h = g;
    g = f;
    f = e;
    e = _mm256_add_epi32(d, temp1);
    d = c;
    c = b;
    b = a;
    a = _mm256_add_epi32(temp1, temp2);
  }
  (void)allOnes;

  outDigest[0] = _mm256_add_epi32(_mm256_set1_epi32(static_cast<int>(0x6a09e667u)), a);
  outDigest[1] = _mm256_add_epi32(_mm256_set1_epi32(static_cast<int>(0xbb67ae85u)), b);
  outDigest[2] = _mm256_add_epi32(_mm256_set1_epi32(static_cast<int>(0x3c6ef372u)), c);
  outDigest[3] = _mm256_add_epi32(_mm256_set1_epi32(static_cast<int>(0xa54ff53au)), d);
  outDigest[4] = _mm256_add_epi32(_mm256_set1_epi32(static_cast<int>(0x510e527fu)), e);
  outDigest[5] = _mm256_add_epi32(_mm256_set1_epi32(static_cast<int>(0x9b05688cu)), f);
  outDigest[6] = _mm256_add_epi32(_mm256_set1_epi32(static_cast<int>(0x1f83d9abu)), g);
  outDigest[7] = _mm256_add_epi32(_mm256_set1_epi32(static_cast<int>(0x5be0cd19u)), h);
}

template <int J>
__attribute__((always_inline)) inline void rmdOneStep_avx2(
    const __m256i m[8],
    const __m256i& allOnes,
    __m256i& al, __m256i& bl, __m256i& cl, __m256i& dl, __m256i& el,
    __m256i& ar, __m256i& br, __m256i& cr, __m256i& dr, __m256i& er) {
  constexpr int r1 = RMD_R1[J];
  constexpr int r2 = RMD_R2[J];
  constexpr int s1 = RMD_S1[J];
  constexpr int s2 = RMD_S2[J];

  __m256i fl, fr;
  uint32_t kl, kr;
  if constexpr (J < 16) {
    fl = _mm256_xor_si256(_mm256_xor_si256(bl, cl), dl);
    kl = 0x00000000u;
    fr = _mm256_xor_si256(br, _mm256_or_si256(cr, _mm256_xor_si256(dr, allOnes)));
    kr = 0x50a28be6u;
  } else if constexpr (J < 32) {
    fl = _mm256_or_si256(_mm256_and_si256(bl, cl), _mm256_andnot_si256(bl, dl));
    kl = 0x5a827999u;
    fr = _mm256_or_si256(_mm256_and_si256(br, dr), _mm256_andnot_si256(dr, cr));
    kr = 0x5c4dd124u;
  } else if constexpr (J < 48) {
    fl = _mm256_xor_si256(_mm256_or_si256(bl, _mm256_xor_si256(cl, allOnes)), dl);
    kl = 0x6ed9eba1u;
    fr = _mm256_xor_si256(_mm256_or_si256(br, _mm256_xor_si256(cr, allOnes)), dr);
    kr = 0x6d703ef3u;
  } else if constexpr (J < 64) {
    fl = _mm256_or_si256(_mm256_and_si256(bl, dl), _mm256_andnot_si256(dl, cl));
    kl = 0x8f1bbcdcu;
    fr = _mm256_or_si256(_mm256_and_si256(br, cr), _mm256_andnot_si256(br, dr));
    kr = 0x7a6d76e9u;
  } else {
    fl = _mm256_xor_si256(bl, _mm256_or_si256(cl, _mm256_xor_si256(dl, allOnes)));
    kl = 0xa953fd4eu;
    fr = _mm256_xor_si256(_mm256_xor_si256(br, cr), dr);
    kr = 0x00000000u;
  }

  constexpr uint32_t mConstL = (r1 == 8) ? 0x80u : (r1 == 14 ? 256u : 0u);
  constexpr uint32_t mConstR = (r2 == 8) ? 0x80u : (r2 == 14 ? 256u : 0u);

  __m256i sumL = _mm256_add_epi32(_mm256_add_epi32(al, fl), _mm256_set1_epi32(static_cast<int>(kl + mConstL)));
  if constexpr (r1 < 8) {
    sumL = _mm256_add_epi32(sumL, m[r1]);
  }
  __m256i tl = _mm256_add_epi32(avx_rotl32<s1>(sumL), el);
  al = el; el = dl; dl = avx_rotl32<10>(cl); cl = bl; bl = tl;

  __m256i sumR = _mm256_add_epi32(_mm256_add_epi32(ar, fr), _mm256_set1_epi32(static_cast<int>(kr + mConstR)));
  if constexpr (r2 < 8) {
    sumR = _mm256_add_epi32(sumR, m[r2]);
  }
  __m256i tr = _mm256_add_epi32(avx_rotl32<s2>(sumR), er);
  ar = er; er = dr; dr = avx_rotl32<10>(cr); cr = br; br = tr;
}

template <int... Js>
__attribute__((always_inline)) inline void rmdRun79_avx2(
    std::integer_sequence<int, Js...>,
    const __m256i m[8],
    const __m256i& allOnes,
    __m256i& al, __m256i& bl, __m256i& cl, __m256i& dl, __m256i& el,
    __m256i& ar, __m256i& br, __m256i& cr, __m256i& dr, __m256i& er) {
  (rmdOneStep_avx2<Js>(m, allOnes, al, bl, cl, dl, el, ar, br, cr, dr, er), ...);
}

__attribute__((always_inline)) inline int check8x_avx2(
    const __m256i w9[9],
    int activeLanes,
    uint32_t t0,
    uint32_t t1,
    uint32_t t2,
    uint32_t t3,
    uint32_t t4) {
  __m256i shaDigest[8];
  sha256_8x_avx2(w9, shaDigest);

  const __m256i bswapMask = _mm256_set_epi8(
      12, 13, 14, 15, 8, 9, 10, 11, 4, 5, 6, 7, 0, 1, 2, 3,
      12, 13, 14, 15, 8, 9, 10, 11, 4, 5, 6, 7, 0, 1, 2, 3);
  __m256i m[8];
  for (int i = 0; i < 8; ++i) {
    m[i] = _mm256_shuffle_epi8(shaDigest[i], bswapMask);
  }

  __m256i al = _mm256_set1_epi32(static_cast<int>(0x67452301u));
  __m256i bl = _mm256_set1_epi32(static_cast<int>(0xefcdab89u));
  __m256i cl = _mm256_set1_epi32(static_cast<int>(0x98badcfeu));
  __m256i dl = _mm256_set1_epi32(static_cast<int>(0x10325476u));
  __m256i el = _mm256_set1_epi32(static_cast<int>(0xc3d2e1f0u));
  __m256i ar = al, br = bl, cr = cl, dr = dl, er = el;
  const __m256i allOnes = _mm256_set1_epi32(-1);

  rmdRun79_avx2(std::make_integer_sequence<int, 79>{}, m, allOnes, al, bl, cl, dl, el, ar, br, cr, dr, er);

  __m256i cl80 = bl;
  __m256i dr80 = avx_rotl32<10>(cr);
  __m256i h0 = _mm256_add_epi32(_mm256_set1_epi32(static_cast<int>(0xefcdab89u)), _mm256_add_epi32(cl80, dr80));
  __m256i eq0 = _mm256_cmpeq_epi32(h0, _mm256_set1_epi32(static_cast<int>(t0)));
  int mask = _mm256_movemask_ps(_mm256_castsi256_ps(eq0));
  if (__builtin_expect(mask == 0, 1)) {
    return -1;
  }

  // Exact scalar verification of any lane hitting h0 == t0
  rmdOneStep_avx2<79>(m, allOnes, al, bl, cl, dl, el, ar, br, cr, dr, er);
  __m256i h1 = _mm256_add_epi32(_mm256_set1_epi32(static_cast<int>(0x98badcfeu)), _mm256_add_epi32(dl, er));
  __m256i h2 = _mm256_add_epi32(_mm256_set1_epi32(static_cast<int>(0x10325476u)), _mm256_add_epi32(el, ar));
  __m256i h3 = _mm256_add_epi32(_mm256_set1_epi32(static_cast<int>(0xc3d2e1f0u)), _mm256_add_epi32(al, br));
  __m256i h4 = _mm256_add_epi32(_mm256_set1_epi32(static_cast<int>(0x67452301u)), _mm256_add_epi32(bl, cr));

  alignas(32) uint32_t out0[8], out1[8], out2[8], out3[8], out4[8];
  _mm256_store_si256(reinterpret_cast<__m256i*>(out0), h0);
  _mm256_store_si256(reinterpret_cast<__m256i*>(out1), h1);
  _mm256_store_si256(reinterpret_cast<__m256i*>(out2), h2);
  _mm256_store_si256(reinterpret_cast<__m256i*>(out3), h3);
  _mm256_store_si256(reinterpret_cast<__m256i*>(out4), h4);

  for (int lane = 0; lane < activeLanes; ++lane) {
    if (out0[lane] == t0 && out1[lane] == t1 && out2[lane] == t2 &&
        out3[lane] == t3 && out4[lane] == t4) {
      return lane;
    }
  }
  return -1;
}

#endif // __AVX2__

#if defined(__aarch64__)

template <int N>
__attribute__((always_inline)) inline uint32x4_t neon_rotr32(uint32x4_t x) {
  return vsriq_n_u32(vshlq_n_u32(x, 32 - N), x, N);
}

template <int N>
__attribute__((always_inline)) inline uint32x4_t neon_rotl32(uint32x4_t x) {
  return vsliq_n_u32(vshrq_n_u32(x, 32 - N), x, N);
}

inline void sha256_4x_neon(const uint32_t w9_lanes[4][9], uint32_t outDigest_lanes[4][8]) {
  // Transpose 4x9 words into 9 uint32x4_t SoA vectors
  uint32x4_t w[16];
  for (int i = 0; i < 9; ++i) {
    uint32_t tmp[4] = {w9_lanes[0][i], w9_lanes[1][i], w9_lanes[2][i], w9_lanes[3][i]};
    w[i] = vld1q_u32(tmp);
  }
  const uint32x4_t zero = vdupq_n_u32(0);
  for (int i = 9; i < 15; ++i) w[i] = zero;
  w[15] = vdupq_n_u32(264u);

  uint32x4_t a = vdupq_n_u32(0x6a09e667u);
  uint32x4_t b = vdupq_n_u32(0xbb67ae85u);
  uint32x4_t c = vdupq_n_u32(0x3c6ef372u);
  uint32x4_t d = vdupq_n_u32(0xa54ff53au);
  uint32x4_t e = vdupq_n_u32(0x510e527fu);
  uint32x4_t f = vdupq_n_u32(0x9b05688cu);
  uint32x4_t g = vdupq_n_u32(0x1f83d9abu);
  uint32x4_t h = vdupq_n_u32(0x5be0cd19u);

  for (int i = 0; i < 64; ++i) {
    uint32x4_t wi;
    if (i < 16) {
      wi = w[i];
    } else {
      int idx = i & 15;
      uint32x4_t s0w = w[(idx + 1) & 15];
      uint32x4_t s0 = veorq_u32(veorq_u32(neon_rotr32<7>(s0w), neon_rotr32<18>(s0w)), vshrq_n_u32(s0w, 3));
      uint32x4_t s1w = w[(idx + 14) & 15];
      uint32x4_t s1 = veorq_u32(veorq_u32(neon_rotr32<17>(s1w), neon_rotr32<19>(s1w)), vshrq_n_u32(s1w, 10));
      wi = vaddq_u32(vaddq_u32(w[idx], s0), vaddq_u32(w[(idx + 9) & 15], s1));
      w[idx] = wi;
    }

    uint32x4_t S1 = veorq_u32(veorq_u32(neon_rotr32<6>(e), neon_rotr32<11>(e)), neon_rotr32<25>(e));
    uint32x4_t ch = vbslq_u32(e, f, g);
    uint32x4_t kv = vdupq_n_u32(SHA256_K[i]);
    uint32x4_t temp1 = vaddq_u32(vaddq_u32(h, S1), vaddq_u32(ch, vaddq_u32(kv, wi)));

    uint32x4_t S0 = veorq_u32(veorq_u32(neon_rotr32<2>(a), neon_rotr32<13>(a)), neon_rotr32<22>(a));
    uint32x4_t maj = veorq_u32(vandq_u32(a, b), vandq_u32(c, veorq_u32(a, b)));
    uint32x4_t temp2 = vaddq_u32(S0, maj);

    h = g; g = f; f = e; e = vaddq_u32(d, temp1);
    d = c; c = b; b = a; a = vaddq_u32(temp1, temp2);
  }

  uint32x4_t d0 = vaddq_u32(vdupq_n_u32(0x6a09e667u), a);
  uint32x4_t d1 = vaddq_u32(vdupq_n_u32(0xbb67ae85u), b);
  uint32x4_t d2 = vaddq_u32(vdupq_n_u32(0x3c6ef372u), c);
  uint32x4_t d3 = vaddq_n_u32(vdupq_n_u32(0xa54ff53au), d);
  uint32x4_t d4 = vaddq_n_u32(vdupq_n_u32(0x510e527fu), e);
  uint32x4_t d5 = vaddq_n_u32(vdupq_n_u32(0x9b05688cu), f);
  uint32x4_t d6 = vaddq_n_u32(vdupq_n_u32(0x1f83d9abu), g);
  uint32x4_t d7 = vaddq_n_u32(vdupq_n_u32(0x5be0cd19u), h);

  uint32_t s[8][4];
  vst1q_u32(s[0], d0); vst1q_u32(s[1], d1); vst1q_u32(s[2], d2); vst1q_u32(s[3], d3);
  vst1q_u32(s[4], d4); vst1q_u32(s[5], d5); vst1q_u32(s[6], d6); vst1q_u32(s[7], d7);
  for (int l = 0; l < 4; ++l) {
    for (int k = 0; k < 8; ++k) outDigest_lanes[l][k] = s[k][l];
  }
}

template <int J>
__attribute__((always_inline)) inline void rmdOneStep_neon(
    const uint32x4_t m[8],
    uint32x4_t& al, uint32x4_t& bl, uint32x4_t& cl, uint32x4_t& dl, uint32x4_t& el,
    uint32x4_t& ar, uint32x4_t& br, uint32x4_t& cr, uint32x4_t& dr, uint32x4_t& er) {
  constexpr int r1 = RMD_R1[J];
  constexpr int r2 = RMD_R2[J];
  constexpr int s1 = RMD_S1[J];
  constexpr int s2 = RMD_S2[J];

  uint32x4_t fl, fr;
  uint32_t kl, kr;
  if constexpr (J < 16) {
    fl = veorq_u32(veorq_u32(bl, cl), dl);
    kl = 0x00000000u;
    fr = veorq_u32(br, vorrq_u32(cr, vmvnq_u32(dr)));
    kr = 0x50a28be6u;
  } else if constexpr (J < 32) {
    fl = vbslq_u32(bl, cl, dl);
    kl = 0x5a827999u;
    fr = vbslq_u32(dr, br, cr);
    kr = 0x5c4dd124u;
  } else if constexpr (J < 48) {
    fl = veorq_u32(vorrq_u32(bl, vmvnq_u32(cl)), dl);
    kl = 0x6ed9eba1u;
    fr = veorq_u32(vorrq_u32(br, vmvnq_u32(cr)), dr);
    kr = 0x6d703ef3u;
  } else if constexpr (J < 64) {
    fl = vbslq_u32(dl, bl, cl);
    kl = 0x8f1bbcdcu;
    fr = vbslq_u32(br, cr, dr);
    kr = 0x7a6d76e9u;
  } else {
    fl = veorq_u32(bl, vorrq_u32(cl, vmvnq_u32(dl)));
    kl = 0xa953fd4eu;
    fr = veorq_u32(veorq_u32(br, cr), dr);
    kr = 0x00000000u;
  }

  constexpr uint32_t mConstL = (r1 == 8) ? 0x80u : (r1 == 14 ? 256u : 0u);
  constexpr uint32_t mConstR = (r2 == 8) ? 0x80u : (r2 == 14 ? 256u : 0u);

  uint32x4_t sumL = vaddq_u32(vaddq_u32(al, fl), vdupq_n_u32(kl + mConstL));
  if constexpr (r1 < 8) {
    sumL = vaddq_u32(sumL, m[r1]);
  }
  uint32x4_t tl = vaddq_u32(neon_rotl32<s1>(sumL), el);
  al = el; el = dl; dl = neon_rotl32<10>(cl); cl = bl; bl = tl;

  uint32x4_t sumR = vaddq_u32(vaddq_u32(ar, fr), vdupq_n_u32(kr + mConstR));
  if constexpr (r2 < 8) {
    sumR = vaddq_u32(sumR, m[r2]);
  }
  uint32x4_t tr = vaddq_u32(neon_rotl32<s2>(sumR), er);
  ar = er; er = dr; dr = neon_rotl32<10>(cr); cr = br; br = tr;
}

template <int... Js>
__attribute__((always_inline)) inline void rmdRun79_neon(
    std::integer_sequence<int, Js...>,
    const uint32x4_t m[8],
    uint32x4_t& al, uint32x4_t& bl, uint32x4_t& cl, uint32x4_t& dl, uint32x4_t& el,
    uint32x4_t& ar, uint32x4_t& br, uint32x4_t& cr, uint32x4_t& dr, uint32x4_t& er) {
  (rmdOneStep_neon<Js>(m, al, bl, cl, dl, el, ar, br, cr, dr, er), ...);
}

inline int check4x_arm64(
    const uint32_t w9_lanes[4][9],
    int activeLanes,
    bool useArmCrypto,
    uint32_t t0,
    uint32_t t1,
    uint32_t t2,
    uint32_t t3,
    uint32_t t4) {
  uint32_t shaDigest_lanes[4][8];
  if (useArmCrypto) {
    uint32_t w16_lanes[4][16];
    for (int l = 0; l < 4; ++l) {
      std::memcpy(w16_lanes[l], w9_lanes[l], 9 * sizeof(uint32_t));
      w16_lanes[l][9] = 0; w16_lanes[l][10] = 0; w16_lanes[l][11] = 0;
      w16_lanes[l][12] = 0; w16_lanes[l][13] = 0; w16_lanes[l][14] = 0;
      w16_lanes[l][15] = 264u;
    }
    sha256_4x_arm_crypto(w16_lanes, shaDigest_lanes);
  } else {
    sha256_4x_neon(w9_lanes, shaDigest_lanes);
  }

  // Transpose & bswap 4x8 SHA digests into 8 uint32x4_t words for NEON RIPEMD-160
  uint32x4_t m[8];
  for (int i = 0; i < 8; ++i) {
    uint32_t tmp[4] = {
        shaDigest_lanes[0][i],
        shaDigest_lanes[1][i],
        shaDigest_lanes[2][i],
        shaDigest_lanes[3][i],
    };
    m[i] = vreinterpretq_u32_u8(vrev32q_u8(vreinterpretq_u8_u32(vld1q_u32(tmp))));
  }

  uint32x4_t al = vdupq_n_u32(0x67452301u);
  uint32x4_t bl = vdupq_n_u32(0xefcdab89u);
  uint32x4_t cl = vdupq_n_u32(0x98badcfeu);
  uint32x4_t dl = vdupq_n_u32(0x10325476u);
  uint32x4_t el = vdupq_n_u32(0xc3d2e1f0u);
  uint32x4_t ar = al, br = bl, cr = cl, dr = dl, er = el;

  rmdRun79_neon(std::make_integer_sequence<int, 79>{}, m, al, bl, cl, dl, el, ar, br, cr, dr, er);

  uint32x4_t h0 = vaddq_u32(vdupq_n_u32(0xefcdab89u), vaddq_u32(bl, neon_rotl32<10>(cr)));
  uint32x4_t cmp = vceqq_u32(h0, vdupq_n_u32(t0));
  if (__builtin_expect(vmaxvq_u32(cmp) == 0, 1)) {
    return -1;
  }

  rmdOneStep_neon<79>(m, al, bl, cl, dl, el, ar, br, cr, dr, er);
  uint32x4_t h1 = vaddq_u32(vdupq_n_u32(0x98badcfeu), vaddq_u32(dl, er));
  uint32x4_t h2 = vaddq_u32(vdupq_n_u32(0x10325476u), vaddq_u32(el, ar));
  uint32x4_t h3 = vaddq_u32(vdupq_n_u32(0xc3d2e1f0u), vaddq_u32(al, br));
  uint32x4_t h4 = vaddq_u32(vdupq_n_u32(0x67452301u), vaddq_u32(bl, cr));

  uint32_t o0[4], o1[4], o2[4], o3[4], o4[4];
  vst1q_u32(o0, h0); vst1q_u32(o1, h1); vst1q_u32(o2, h2); vst1q_u32(o3, h3); vst1q_u32(o4, h4);
  for (int lane = 0; lane < activeLanes; ++lane) {
    if (o0[lane] == t0 && o1[lane] == t1 && o2[lane] == t2 && o3[lane] == t3 && o4[lane] == t4) {
      return lane;
    }
  }
  return -1;
}

#endif // __aarch64__

class alignas(64) HashBatchQueue {
 public:
  HashBatchQueue(uint32_t t0, uint32_t t1, uint32_t t2, uint32_t t3, uint32_t t4, bool useArmCrypto)
      : t0_(t0), t1_(t1), t2_(t2), t3_(t3), t4_(t4), useArmCrypto_(useArmCrypto) {
    (void)useArmCrypto_;
  }

  __attribute__((always_inline)) inline bool push(
      const U256& x,
      uint32_t yParityBit,
      int keyOffset,
      int& outMatchedOffset) {
#if defined(__AVX2__)
    uint32_t w[9];
    packPubkeyWords9(x, yParityBit, w);
    const int idx = count_;
    for (int i = 0; i < 9; ++i) words_[i][idx] = w[i];
    offsets_[idx] = keyOffset;
    count_ = idx + 1;
    if (count_ == 8) {
      return flush(outMatchedOffset);
    }
    return false;
#elif defined(__aarch64__)
    const int idx = count_;
    packPubkeyWords9(x, yParityBit, lanes_[idx]);
    offsets_[idx] = keyOffset;
    count_ = idx + 1;
    if (count_ == 4) {
      return flush(outMatchedOffset);
    }
    return false;
#else
    uint32_t w[16];
    packPubkeyWords9(x, yParityBit, w);
    w[9] = 0; w[10] = 0; w[11] = 0; w[12] = 0; w[13] = 0; w[14] = 0;
    w[15] = 264u;
    uint32_t digest[8];
    sha256_single_block_portable(w, digest);
    if (ripemd160_check_early(digest, t0_, t1_, t2_, t3_, t4_)) {
      outMatchedOffset = keyOffset;
      return true;
    }
    return false;
#endif
  }

  __attribute__((always_inline)) inline bool flush(int& outMatchedOffset) {
#if defined(__AVX2__)
    if (count_ == 0) return false;
    const int n = count_;
    for (int l = n; l < 8; ++l) {
      for (int i = 0; i < 9; ++i) words_[i][l] = words_[i][0];
    }
    __m256i wVec[9];
    for (int i = 0; i < 9; ++i) {
      wVec[i] = _mm256_loadu_si256(reinterpret_cast<const __m256i*>(words_[i]));
    }
    count_ = 0;
    int hit = check8x_avx2(wVec, n, t0_, t1_, t2_, t3_, t4_);
    if (__builtin_expect(hit >= 0, 0)) {
      outMatchedOffset = offsets_[hit];
      return true;
    }
    return false;
#elif defined(__aarch64__)
    if (count_ == 0) return false;
    const int n = count_;
    for (int l = n; l < 4; ++l) {
      std::memcpy(lanes_[l], lanes_[0], sizeof(lanes_[0]));
    }
    count_ = 0;
    int hit = check4x_arm64(lanes_, n, useArmCrypto_, t0_, t1_, t2_, t3_, t4_);
    if (__builtin_expect(hit >= 0, 0)) {
      outMatchedOffset = offsets_[hit];
      return true;
    }
    return false;
#else
    (void)outMatchedOffset;
    return false;
#endif
  }

  void reset() { count_ = 0; }

 private:
  uint32_t t0_, t1_, t2_, t3_, t4_;
  bool useArmCrypto_;
  int count_ = 0;
#if defined(__AVX2__)
  alignas(32) uint32_t words_[9][8]{};
  int offsets_[8]{};
#elif defined(__aarch64__)
  alignas(16) uint32_t lanes_[4][9]{};
  int offsets_[4]{};
#endif
};

// --- L1-Cache-Resident Symmetric ±i*G Batch Cursor (1025 keys per 1 fe_inv!) ---

struct BatchPrecomp {
  alignas(64) U256 offX[SYM_HALF + 1];
  alignas(64) U256 offY[SYM_HALF + 1];
  alignas(64) U256 negOffY[SYM_HALF + 1];
  U256 strideX;
  U256 strideY;

  BatchPrecomp() {
    AffinePt g{SECP_GX, SECP_GY, false};
    AffinePt pt = g;
    offX[0] = U256{{0, 0, 0, 0}};
    offY[0] = U256{{0, 0, 0, 0}};
    negOffY[0] = U256{{0, 0, 0, 0}};
    for (int i = 1; i <= SYM_HALF; ++i) {
      offX[i] = pt.x;
      offY[i] = pt.y;
      negOffY[i] = fe_sub(SECP_P, pt.y);
      pt = ecAdd(pt, g);
    }
    // 1025*G = 513*G + 512*G
    AffinePt sPt = ecAdd(pt, AffinePt{offX[SYM_HALF], offY[SYM_HALF], false});
    strideX = sPt.x;
    strideY = sPt.y;
  }
};

const BatchPrecomp& getL1Precomp() {
  static BatchPrecomp p;
  return p;
}

class alignas(64) FusedBatchCursor {
 private:
  const BatchPrecomp& pre_;
  alignas(64) U256 dx_[SYM_HALF + 1];
  alignas(64) U256 pref_[SYM_HALF + 1];
  uint8_t zeroMask_[SYM_HALF + 1];

 public:
  FusedBatchCursor() : pre_(getL1Precomp()) {
    std::memset(zeroMask_, 0, sizeof(zeroMask_));
  }

  // Scans full SYM_BATCH_SIZE (1025) keys centered at curCenter (baseKey + 512) AND steps curCenter += 1025*G
  // using ONE Montgomery inversion for all 512 symmetric pairs + 1 stride! Zero heap/array writes per key!
  bool scanFullSymBatchAndStep(
      const U256& centerKey,
      AffinePt& curCenter,
      bool advanceCenter,
      HashBatchQueue& hashQ,
      int& outMatchedOffset) {
    const U256 xc = curCenter.x;
    const U256 yc = curCenter.y;
    hashQ.reset();

    // Check center point (offset SYM_HALF = 512)
    if (hashQ.push(xc, static_cast<uint32_t>(yc.d[0] & 1ULL), SYM_HALF, outMatchedOffset)) {
      return true;
    }

    bool hasEdge = false;
    U256 running = u256FromU64(1);
    for (int i = 0; i < SYM_HALF; ++i) {
      U256 diff = fe_sub(pre_.offX[i + 1], xc);
      if (isZeroU256(diff)) {
        zeroMask_[i] = 1;
        hasEdge = true;
        dx_[i] = u256FromU64(1);
      } else {
        zeroMask_[i] = 0;
        dx_[i] = diff;
      }
      running = fe_mul(running, dx_[i]);
      pref_[i] = running;
    }

    const int nInv = advanceCenter ? (SYM_HALF + 1) : SYM_HALF;
    if (advanceCenter) {
      U256 sDiff = fe_sub(pre_.strideX, xc);
      if (isZeroU256(sDiff)) {
        zeroMask_[SYM_HALF] = 1;
        hasEdge = true;
        dx_[SYM_HALF] = u256FromU64(1);
      } else {
        zeroMask_[SYM_HALF] = 0;
        dx_[SYM_HALF] = sDiff;
      }
      running = fe_mul(running, dx_[SYM_HALF]);
      pref_[SYM_HALF] = running;
    }

    U256 inv = fe_inv(pref_[nInv - 1]);
    int idx = nInv - 1;

    AffinePt nextCenter{};
    if (advanceCenter) {
      U256 invStride = fe_mul(inv, pref_[SYM_HALF - 1]);
      inv = fe_mul(inv, dx_[SYM_HALF]);
      if (hasEdge && zeroMask_[SYM_HALF]) {
        nextCenter = ecMulG(addU256(centerKey, u256FromU64(static_cast<uint64_t>(SYM_BATCH_SIZE))));
      } else {
        U256 dy = fe_sub(pre_.strideY, yc);
        U256 lam = fe_mul(dy, invStride);
        U256 x3 = fe_sub(fe_sub(fe_sqr(lam), xc), pre_.strideX);
        U256 y3 = fe_sub(fe_mul(lam, fe_sub(xc, x3)), yc);
        nextCenter = AffinePt{x3, y3, false};
      }
      idx = SYM_HALF - 1;
    }

    for (; idx >= 0; --idx) {
      const int kOff = idx + 1;
      U256 invDx = idx > 0 ? fe_mul(inv, pref_[idx - 1]) : inv;
      inv = fe_mul(inv, dx_[idx]);

      if (hasEdge && zeroMask_[idx]) {
        AffinePt pPlus = ecMulG(addU256(centerKey, u256FromU64(static_cast<uint64_t>(kOff))));
        if (!pPlus.infinity &&
            hashQ.push(pPlus.x, static_cast<uint32_t>(pPlus.y.d[0] & 1ULL), SYM_HALF + kOff, outMatchedOffset)) {
          return true;
        }
        AffinePt pMinus = ecMulG(subU256(centerKey, u256FromU64(static_cast<uint64_t>(kOff))));
        if (!pMinus.infinity &&
            hashQ.push(pMinus.x, static_cast<uint32_t>(pMinus.y.d[0] & 1ULL), SYM_HALF - kOff, outMatchedOffset)) {
          return true;
        }
      } else {
        const U256 ox = pre_.offX[kOff];
        // +kOff
        U256 dyP = fe_sub(pre_.offY[kOff], yc);
        U256 lamP = fe_mul(dyP, invDx);
        U256 xP = fe_sub(fe_sub(fe_sqr(lamP), xc), ox);
        U256 yP = fe_sub(fe_mul(lamP, fe_sub(xc, xP)), yc);
        if (hashQ.push(xP, static_cast<uint32_t>(yP.d[0] & 1ULL), SYM_HALF + kOff, outMatchedOffset)) {
          return true;
        }

        // -kOff (shares exact same invDx!)
        U256 dyM = fe_sub(pre_.negOffY[kOff], yc);
        U256 lamM = fe_mul(dyM, invDx);
        U256 xM = fe_sub(fe_sub(fe_sqr(lamM), xc), ox);
        U256 yM = fe_sub(fe_mul(lamM, fe_sub(xc, xM)), yc);
        if (hashQ.push(xM, static_cast<uint32_t>(yM.d[0] & 1ULL), SYM_HALF - kOff, outMatchedOffset)) {
          return true;
        }
      }
    }

    if (hashQ.flush(outMatchedOffset)) {
      return true;
    }

    if (advanceCenter) {
      curCenter = nextCenter;
    }
    return false;
  }

  // Scans any small window or tail [baseKey .. baseKey + rem - 1] with 1 <= rem < SYM_BATCH_SIZE (<= 1024)
  // in at most ONE ecMulG + ONE fe_inv.
  bool scanSymTail(
      const U256& baseKey,
      int rem,
      HashBatchQueue& hashQ,
      int& outMatchedOffset) {
    if (rem <= 0) return false;
    hashQ.reset();
    const int centerOff = (rem - 1) >> 1; // 0..511
    const U256 centerKey = addU256(baseKey, u256FromU64(static_cast<uint64_t>(centerOff)));
    const AffinePt pC = ecMulG(centerKey);
    const U256 xc = pC.x;
    const U256 yc = pC.y;

    if (hashQ.push(xc, static_cast<uint32_t>(yc.d[0] & 1ULL), centerOff, outMatchedOffset)) {
      return true;
    }
    const int maxI = std::max(centerOff, (rem - 1) - centerOff); // <= 512
    if (maxI == 0) {
      return hashQ.flush(outMatchedOffset);
    }

    bool hasEdge = false;
    U256 running = u256FromU64(1);
    for (int i = 0; i < maxI; ++i) {
      U256 diff = fe_sub(pre_.offX[i + 1], xc);
      if (isZeroU256(diff)) {
        zeroMask_[i] = 1;
        hasEdge = true;
        dx_[i] = u256FromU64(1);
      } else {
        zeroMask_[i] = 0;
        dx_[i] = diff;
      }
      running = fe_mul(running, dx_[i]);
      pref_[i] = running;
    }

    U256 inv = fe_inv(pref_[maxI - 1]);
    for (int idx = maxI - 1; idx >= 0; --idx) {
      const int kOff = idx + 1;
      U256 invDx = idx > 0 ? fe_mul(inv, pref_[idx - 1]) : inv;
      inv = fe_mul(inv, dx_[idx]);
      const bool needPlus = (centerOff + kOff) < rem;
      const bool needMinus = (centerOff - kOff) >= 0;

      if (hasEdge && zeroMask_[idx]) {
        if (needPlus) {
          AffinePt pP = ecMulG(addU256(centerKey, u256FromU64(static_cast<uint64_t>(kOff))));
          if (!pP.infinity &&
              hashQ.push(pP.x, static_cast<uint32_t>(pP.y.d[0] & 1ULL), centerOff + kOff, outMatchedOffset)) {
            return true;
          }
        }
        if (needMinus) {
          AffinePt pM = ecMulG(subU256(centerKey, u256FromU64(static_cast<uint64_t>(kOff))));
          if (!pM.infinity &&
              hashQ.push(pM.x, static_cast<uint32_t>(pM.y.d[0] & 1ULL), centerOff - kOff, outMatchedOffset)) {
            return true;
          }
        }
      } else {
        const U256 ox = pre_.offX[kOff];
        if (needPlus) {
          U256 dyP = fe_sub(pre_.offY[kOff], yc);
          U256 lamP = fe_mul(dyP, invDx);
          U256 xP = fe_sub(fe_sub(fe_sqr(lamP), xc), ox);
          U256 yP = fe_sub(fe_mul(lamP, fe_sub(xc, xP)), yc);
          if (hashQ.push(xP, static_cast<uint32_t>(yP.d[0] & 1ULL), centerOff + kOff, outMatchedOffset)) {
            return true;
          }
        }
        if (needMinus) {
          U256 dyM = fe_sub(pre_.negOffY[kOff], yc);
          U256 lamM = fe_mul(dyM, invDx);
          U256 xM = fe_sub(fe_sub(fe_sqr(lamM), xc), ox);
          U256 yM = fe_sub(fe_mul(lamM, fe_sub(xc, xM)), yc);
          if (hashQ.push(xM, static_cast<uint32_t>(yM.d[0] & 1ULL), centerOff - kOff, outMatchedOffset)) {
            return true;
          }
        }
      }
    }

    return hashQ.flush(outMatchedOffset);
  }
};

// --- Feistel Zero-Overlap Permutation (matching feistelPermutation.ts) ---

U256 choosePermutationBlockSize(const U256& totalKeys) {
  if (compareU256(totalKeys, u256FromU64(1024)) <= 0) return u256FromU64(1);
  if (compareU256(totalKeys, u256FromU64(65536)) <= 0) return u256FromU64(64);
  return u256FromU64(16384);
}

U256 computeTotalBlocks(const U256& totalKeys, const U256& blockSize) {
  U256 num = subU256(addU256(totalKeys, blockSize), u256FromU64(1));
  U256 q, r;
  divModU256(num, blockSize, q, r);
  return q;
}

U256 mixFeistelRound(const U256& right, uint64_t round, uint64_t seed, int halfBits) {
  uint64_t r64 = right.d[0];
  uint64_t z = r64 ^ seed ^ (round * 0x9e3779b97f4a7c15ULL);
  z = (z ^ (z >> 30)) * 0xbf58476d1ce4e5b9ULL;
  z = (z ^ (z >> 27)) * 0x94d049bb133111ebULL;
  z = z ^ (z >> 31);
  uint64_t mixed = z ^ (z >> 17) ^ (z >> 33);
  return maskLowBitsU256(u256FromU64(mixed), halfBits);
}

U256 permuteIndex(const U256& index, const U256& domainSize, uint64_t seed) {
  if (compareU256(domainSize, u256FromU64(1)) <= 0) return u256FromU64(0);
  U256 maxVal = subU256(domainSize, u256FromU64(1));
  int bits = std::max(1, bitLengthU256(maxVal));
  int halfBits = std::max(1, (bits + 1) / 2);

  U256 val = index;
  do {
    U256 left = maskLowBitsU256(shrU256(val, halfBits), halfBits);
    U256 right = maskLowBitsU256(val, halfBits);
    for (uint64_t r = 0; r < 4; ++r) {
      U256 f = mixFeistelRound(right, r, seed, halfBits);
      U256 nextRight = xorU256(left, f);
      left = right;
      right = nextRight;
    }
    val = orU256(shlU256(left, halfBits), right);
  } while (compareU256(val, domainSize) >= 0);
  return val;
}

int computeBucketIndex(const U256& key, const U256& rangeStart, const U256& rangeEnd) {
  if (compareU256(key, rangeStart) <= 0) return 0;
  if (compareU256(key, rangeEnd) >= 0) return 99;
  U256 span = subU256(rangeEnd, rangeStart);
  if (isZeroU256(span)) return 0;
  U256 offset = subU256(key, rangeStart);
  int bits = bitLengthU256(span);
  int shift = std::max(0, bits - 32);
  uint64_t spanTop = shrU256(span, shift).d[0];
  uint64_t offTop = shrU256(offset, shift).d[0];
  if (spanTop == 0) return 0;
  uint64_t bucket = (offTop * 100ULL) / (spanTop + 1ULL);
  return static_cast<int>(std::min<uint64_t>(99ULL, bucket));
}

struct FastPrng {
  uint64_t s[4];

  void seedFromDevice(int workerIndex) {
    std::random_device rd;
    uint64_t base = (static_cast<uint64_t>(rd()) << 32) ^ static_cast<uint64_t>(rd()) ^
                    static_cast<uint64_t>(std::chrono::high_resolution_clock::now().time_since_epoch().count()) ^
                    (static_cast<uint64_t>(workerIndex + 1) * 0x9e3779b97f4a7c15ULL);
    auto nextSplitMix = [&]() -> uint64_t {
      base += 0x9e3779b97f4a7c15ULL;
      uint64_t z = base;
      z = (z ^ (z >> 30)) * 0xbf58476d1ce4e5b9ULL;
      z = (z ^ (z >> 27)) * 0x94d049bb133111ebULL;
      return z ^ (z >> 31);
    };
    s[0] = nextSplitMix();
    s[1] = nextSplitMix();
    s[2] = nextSplitMix();
    s[3] = nextSplitMix();
  }

  inline uint64_t nextU64() {
    const uint64_t result = rotl64(s[1] * 5, 7) * 9;
    const uint64_t t = s[1] << 17;
    s[2] ^= s[0];
    s[3] ^= s[1];
    s[1] ^= s[2];
    s[0] ^= s[3];
    s[2] ^= t;
    s[3] = rotl64(s[3], 45);
    return result;
  }

  static inline uint64_t rotl64(uint64_t x, int k) {
    return (x << k) | (x >> (64 - k));
  }

  U256 randomInRange(const U256& startKey, const U256& endKey) {
    if (compareU256(endKey, startKey) <= 0) return startKey;
    U256 span = addU256(subU256(endKey, startKey), u256FromU64(1));
    int bits = bitLengthU256(span);
    while (true) {
      U256 cand{{nextU64(), nextU64(), nextU64(), nextU64()}};
      cand = maskLowBitsU256(cand, bits);
      if (compareU256(cand, span) < 0) {
        return addU256(startKey, cand);
      }
    }
  }
};

inline void boostThreadPriority() {
#if defined(__ANDROID__) || defined(__linux__)
  (void)setpriority(PRIO_PROCESS, 0, -10);
#endif
}

} // namespace

// --- Public Helper Implementations ---

int compareU256(const U256& a, const U256& b) {
  for (int i = 3; i >= 0; --i) {
    if (a.d[i] < b.d[i]) return -1;
    if (a.d[i] > b.d[i]) return 1;
  }
  return 0;
}

U256 addU256(const U256& a, const U256& b) {
#if defined(__SIZEOF_INT128__)
  U256 r;
  unsigned __int128 acc = static_cast<unsigned __int128>(a.d[0]) + b.d[0];
  r.d[0] = static_cast<uint64_t>(acc);
  acc = (acc >> 64) + a.d[1] + b.d[1];
  r.d[1] = static_cast<uint64_t>(acc);
  acc = (acc >> 64) + a.d[2] + b.d[2];
  r.d[2] = static_cast<uint64_t>(acc);
  acc = (acc >> 64) + a.d[3] + b.d[3];
  r.d[3] = static_cast<uint64_t>(acc);
  return r;
#else
  U256 r;
  uint64_t carry = 0;
  for (int i = 0; i < 4; ++i) {
    uint64_t s = a.d[i] + b.d[i];
    uint64_t c1 = s < a.d[i] ? 1ULL : 0ULL;
    uint64_t s2 = s + carry;
    uint64_t c2 = s2 < s ? 1ULL : 0ULL;
    r.d[i] = s2;
    carry = c1 + c2;
  }
  return r;
#endif
}

U256 subU256(const U256& a, const U256& b) {
  U256 r;
  uint64_t borrow = 0;
  for (int i = 0; i < 4; ++i) {
    uint64_t bi = b.d[i] + borrow;
    uint64_t b1 = bi < b.d[i] ? 1ULL : 0ULL;
    uint64_t b2 = a.d[i] < bi ? 1ULL : 0ULL;
    r.d[i] = a.d[i] - bi;
    borrow = b1 + b2;
  }
  return r;
}

bool parseHexU256(const std::string& raw, U256& out) {
  out = U256{{0, 0, 0, 0}};
  size_t pos = 0;
  while (pos < raw.size() && (raw[pos] == ' ' || raw[pos] == '\t')) pos++;
  if (pos + 1 < raw.size() && raw[pos] == '0' && (raw[pos + 1] == 'x' || raw[pos + 1] == 'X')) {
    pos += 2;
  }
  std::string hex;
  for (; pos < raw.size(); ++pos) {
    char c = raw[pos];
    if (c == ' ' || c == '\t') continue;
    if (!((c >= '0' && c <= '9') || (c >= 'a' && c <= 'f') || (c >= 'A' && c <= 'F'))) {
      return false;
    }
    hex.push_back(c);
  }
  if (hex.empty() || hex.size() > 64) return false;
  for (char c : hex) {
    uint64_t nib = (c >= '0' && c <= '9') ? (c - '0')
                 : (c >= 'a' && c <= 'f') ? (c - 'a' + 10)
                                          : (c - 'A' + 10);
    out.d[3] = (out.d[3] << 4) | (out.d[2] >> 60);
    out.d[2] = (out.d[2] << 4) | (out.d[1] >> 60);
    out.d[1] = (out.d[1] << 4) | (out.d[0] >> 60);
    out.d[0] = (out.d[0] << 4) | nib;
  }
  return true;
}

std::string u256ToHex(const U256& v, bool pad64) {
  static const char* HEX = "0123456789abcdef";
  std::string full(64, '0');
  for (int limb = 0; limb < 4; ++limb) {
    uint64_t val = v.d[limb];
    for (int nib = 0; nib < 16; ++nib) {
      int pos = 63 - (limb * 16 + nib);
      full[pos] = HEX[(val >> (nib * 4)) & 0xf];
    }
  }
  if (pad64) return full;
  size_t firstNonZero = full.find_first_not_of('0');
  if (firstNonZero == std::string::npos) return "0";
  return full.substr(firstNonZero);
}

void targetBytesToWords(const uint8_t hash20[20], uint32_t outWords[5]) {
  for (int i = 0; i < 5; ++i) {
    int o = i * 4;
    outWords[i] = static_cast<uint32_t>(hash20[o]) |
                  (static_cast<uint32_t>(hash20[o + 1]) << 8) |
                  (static_cast<uint32_t>(hash20[o + 2]) << 16) |
                  (static_cast<uint32_t>(hash20[o + 3]) << 24);
  }
}

void computeHash160ForAffinePoint(const U256& x, const U256& y, uint32_t outWords[5], bool useArmCrypto) {
  const uint32_t prefix = (y.d[0] & 1ULL) == 0ULL ? 0x02u : 0x03u;
  uint32_t w[16];
  w[0] = (prefix << 24) | static_cast<uint32_t>((x.d[3] >> 40) & 0xffffffULL);
  w[1] = static_cast<uint32_t>((x.d[3] >> 8) & 0xffffffffULL);
  w[2] = static_cast<uint32_t>(((x.d[3] & 0xffULL) << 24) | ((x.d[2] >> 40) & 0xffffffULL));
  w[3] = static_cast<uint32_t>((x.d[2] >> 8) & 0xffffffffULL);
  w[4] = static_cast<uint32_t>(((x.d[2] & 0xffULL) << 24) | ((x.d[1] >> 40) & 0xffffffULL));
  w[5] = static_cast<uint32_t>((x.d[1] >> 8) & 0xffffffffULL);
  w[6] = static_cast<uint32_t>(((x.d[1] & 0xffULL) << 24) | ((x.d[0] >> 40) & 0xffffffULL));
  w[7] = static_cast<uint32_t>((x.d[0] >> 8) & 0xffffffffULL);
  w[8] = static_cast<uint32_t>(((x.d[0] & 0xffULL) << 24) | 0x00800000ULL);
  w[9] = 0; w[10] = 0; w[11] = 0; w[12] = 0; w[13] = 0; w[14] = 0;
  w[15] = 264u;

  uint32_t digest[8];
  if (useArmCrypto) {
    sha256_single_block_arm_crypto(w, digest);
  } else {
    sha256_single_block_portable(w, digest);
  }
  ripemd160_32bytes(digest, outWords);
}

bool derivePublicAffine(const U256& privKey, U256& outX, U256& outY) {
  if (isZeroU256(privKey)) return false;
  AffinePt pt = ecMulG(privKey);
  if (pt.infinity) return false;
  outX = pt.x;
  outY = pt.y;
  return true;
}

HardwareCapabilities detectHardwareCapabilities() {
  HardwareCapabilities caps;
  int cores = static_cast<int>(std::thread::hardware_concurrency());
#if defined(__linux__) || defined(__ANDROID__)
  long online = sysconf(_SC_NPROCESSORS_ONLN);
  if (online > cores) cores = static_cast<int>(online);
#endif
  caps.cpuCores = std::max(1, cores);

  bool sha2 = false;
#if defined(__aarch64__) && (defined(__linux__) || defined(__ANDROID__))
  if (armCryptoCompiled()) {
    unsigned long hwcap = getauxval(AT_HWCAP);
    sha2 = (hwcap & HWCAP_SHA2) != 0;
  }
  caps.is64Bit = true;
  caps.abi = "arm64-v8a";
#elif defined(__arm__)
  caps.is64Bit = false;
  caps.abi = "armeabi-v7a";
#elif defined(__x86_64__)
  caps.is64Bit = true;
  caps.abi = "x86_64";
#else
  caps.is64Bit = sizeof(void*) == 8;
  caps.abi = "portable";
#endif
  caps.hasArmCryptoSha2 = sha2;
  return caps;
}

// --- NativeScanRunner Implementation ---

struct WorkerRuntimeState {
  int workerIndex = 0;
  U256 sliceStart{};
  U256 sliceEnd{};
  U256 currentKey{};
  U256 anchorKey{};
  U256 nextCursor{};
  std::atomic<uint64_t> keysChecked{0};
  std::mutex locMutex;
};

struct NativeScanRunner::Impl {
  std::atomic<bool> running{false};
  std::atomic<bool> stopRequested{false};
  std::atomic<bool> matchFound{false};
  std::atomic<bool> completedNoMatch{false};
  std::atomic<uint64_t> sessionKeysChecked{0};
  std::atomic<int> activeWorkersRemaining{0};
  uint64_t baseKeysChecked = 0;
  uint64_t baseElapsedMillis = 0;
  std::chrono::steady_clock::time_point startTime;

  U256 matchedKey{};
  std::mutex matchMutex;
  std::atomic<uint32_t> visitedBuckets[100]{};
  std::atomic<int> visitedBucketsCount{0};

  std::vector<WorkerRuntimeState*> workerStates;
  std::vector<std::thread> threads;
  std::mutex lifecycleMutex;
  std::mutex stealMutex;

  void markBuckets(const U256& fromKey, const U256& toKey, const U256& rStart, const U256& rEnd) {
    int b0 = computeBucketIndex(fromKey, rStart, rEnd);
    int b1 = computeBucketIndex(toKey, rStart, rEnd);
    if (b0 > b1) std::swap(b0, b1);
    for (int b = b0; b <= b1; ++b) {
      if (visitedBuckets[b].fetch_add(1, std::memory_order_relaxed) == 0) {
        visitedBucketsCount.fetch_add(1, std::memory_order_relaxed);
      }
    }
  }

  bool tryStealLinearRange(int thiefWorkerIdx, U256& outStart, U256& outEnd) {
    std::lock_guard<std::mutex> lock(stealMutex);
    int bestIdx = -1;
    U256 bestRem{{0, 0, 0, 0}};
    U256 bestCur{}, bestEnd{};
    const U256 minSplit = u256FromU64(65536ULL);

    for (size_t i = 0; i < workerStates.size(); ++i) {
      if (static_cast<int>(i) == thiefWorkerIdx) continue;
      WorkerRuntimeState* victim = workerStates[i];
      std::lock_guard<std::mutex> vLock(victim->locMutex);
      if (compareU256(victim->nextCursor, victim->sliceEnd) >= 0) continue;
      U256 rem = addU256(subU256(victim->sliceEnd, victim->nextCursor), u256FromU64(1));
      if (compareU256(rem, minSplit) >= 0 && compareU256(rem, bestRem) > 0) {
        bestIdx = static_cast<int>(i);
        bestRem = rem;
        bestCur = victim->nextCursor;
        bestEnd = victim->sliceEnd;
      }
    }

    if (bestIdx < 0) return false;

    U256 half = shrU256(bestRem, 1);
    U256 victimNewEnd = subU256(addU256(bestCur, half), u256FromU64(1));
    U256 stealStart = addU256(victimNewEnd, u256FromU64(1));
    if (compareU256(stealStart, bestEnd) > 0) return false;

    {
      WorkerRuntimeState* victim = workerStates[bestIdx];
      std::lock_guard<std::mutex> vLock(victim->locMutex);
      if (compareU256(victim->nextCursor, victimNewEnd) > 0 ||
          compareU256(victim->sliceEnd, bestEnd) != 0) {
        return false;
      }
      victim->sliceEnd = victimNewEnd;
    }

    WorkerRuntimeState* thief = workerStates[thiefWorkerIdx];
    {
      std::lock_guard<std::mutex> tLock(thief->locMutex);
      thief->sliceStart = stealStart;
      thief->sliceEnd = bestEnd;
      thief->currentKey = stealStart;
      thief->anchorKey = stealStart;
      thief->nextCursor = stealStart;
    }

    outStart = stealStart;
    outEnd = bestEnd;
    return true;
  }

  void joinAndClearThreads() {
    for (auto& t : threads) {
      if (t.joinable()) t.join();
    }
    threads.clear();
    for (auto* ws : workerStates) {
      delete ws;
    }
    workerStates.clear();
  }
};

NativeScanRunner::NativeScanRunner() : impl_(new Impl()) {}

NativeScanRunner::~NativeScanRunner() {
  requestStop();
  waitAndReset();
  delete impl_;
}

bool NativeScanRunner::isRunning() const {
  return impl_->running.load();
}

void NativeScanRunner::requestStop() {
  impl_->stopRequested.store(true);
}

void NativeScanRunner::waitAndReset() {
  std::lock_guard<std::mutex> lock(impl_->lifecycleMutex);
  impl_->joinAndClearThreads();
  impl_->running.store(false);
}

bool NativeScanRunner::start(
    const NativeScanConfig& config,
    uint64_t baseKeysChecked,
    uint64_t baseElapsedMillis,
    MatchCallback onMatch,
    CompleteCallback onComplete) {
  std::lock_guard<std::mutex> lock(impl_->lifecycleMutex);
  if (impl_->running.load()) return false;
  impl_->joinAndClearThreads();

  if (config.slices.empty()) return false;

  const auto caps = detectHardwareCapabilities();
  const bool useArmCrypto = caps.hasArmCryptoSha2;

  // Warm precomputed secp256k1 tables on caller thread before launching workers
  (void)getGWindowTable();
  (void)getL1Precomp();

  const uint32_t t0 = config.targetWords[0];
  const uint32_t t1 = config.targetWords[1];
  const uint32_t t2 = config.targetWords[2];
  const uint32_t t3 = config.targetWords[3];
  const uint32_t t4 = config.targetWords[4];

  const U256 totalRangeKeys = addU256(subU256(config.rangeEnd, config.rangeStart), u256FromU64(1));
  const U256 permBlockSize = choosePermutationBlockSize(totalRangeKeys);
  const U256 permTotalBlocks = computeTotalBlocks(totalRangeKeys, permBlockSize);
  const uint64_t numSlices = static_cast<uint64_t>(config.slices.size());

  const int totalThreads = static_cast<int>(config.slices.size());

  impl_->running.store(true);
  impl_->stopRequested.store(false);
  impl_->matchFound.store(false);
  impl_->completedNoMatch.store(false);
  impl_->sessionKeysChecked.store(0);
  impl_->activeWorkersRemaining.store(totalThreads);
  impl_->baseKeysChecked = baseKeysChecked;
  impl_->baseElapsedMillis = baseElapsedMillis;
  impl_->startTime = std::chrono::steady_clock::now();
  impl_->matchedKey = U256{{0, 0, 0, 0}};
  for (int i = 0; i < 100; ++i) {
    impl_->visitedBuckets[i].store(0, std::memory_order_relaxed);
  }
  impl_->visitedBucketsCount.store(0, std::memory_order_relaxed);

  for (const auto& slice : config.slices) {
    auto* ws = new WorkerRuntimeState();
    ws->workerIndex = slice.workerIndex;
    ws->sliceStart = slice.startKey;
    ws->sliceEnd = slice.endKey;
    ws->currentKey = slice.startKey;
    ws->anchorKey = slice.startKey;
    ws->nextCursor = slice.cursorKey;
    ws->keysChecked.store(slice.keysCheckedBase);
    impl_->workerStates.push_back(ws);
  }

  auto emitMatch = [this, onMatch](const U256& matched) {
    if (!impl_->matchFound.exchange(true)) {
      {
        std::lock_guard<std::mutex> mLock(impl_->matchMutex);
        impl_->matchedKey = matched;
      }
      impl_->stopRequested.store(true);
      impl_->running.store(false);
      auto elapsed = static_cast<uint64_t>(
          std::chrono::duration_cast<std::chrono::milliseconds>(
              std::chrono::steady_clock::now() - impl_->startTime)
              .count());
      uint64_t totalKeys = impl_->baseKeysChecked + impl_->sessionKeysChecked.load();
      if (onMatch) {
        onMatch(u256ToHex(matched, true), totalKeys, impl_->baseElapsedMillis + elapsed);
      }
    }
  };

  auto finishWorker = [this, onComplete]() {
    if (impl_->activeWorkersRemaining.fetch_sub(1) == 1) {
      if (!impl_->matchFound.load()) {
        bool wasStopped = impl_->stopRequested.load();
        impl_->completedNoMatch.store(!wasStopped);
        impl_->running.store(false);
        auto elapsed = static_cast<uint64_t>(
            std::chrono::duration_cast<std::chrono::milliseconds>(
                std::chrono::steady_clock::now() - impl_->startTime)
                .count());
        uint64_t totalKeys = impl_->baseKeysChecked + impl_->sessionKeysChecked.load();
        if (onComplete) {
          onComplete(wasStopped, totalKeys, impl_->baseElapsedMillis + elapsed);
        }
      }
    }
  };

  const U256 fullBatchU256 = u256FromU64(static_cast<uint64_t>(SYM_BATCH_SIZE));
  const U256 symHalfU256 = u256FromU64(static_cast<uint64_t>(SYM_HALF));

  // CPU Worker Threads (Symmetric ±i*G Montgomery + 4x/8x SIMD SHA256/RIPEMD160 + Dynamic Stealing)
  for (size_t idx = 0; idx < config.slices.size(); ++idx) {
    const auto slice = config.slices[idx];
    WorkerRuntimeState* ws = impl_->workerStates[idx];
    const int workerSlot = static_cast<int>(idx);

    impl_->threads.emplace_back([=, this]() {
      boostThreadPriority();
      FusedBatchCursor cursor;
      HashBatchQueue hashQ(t0, t1, t2, t3, t4, useArmCrypto);
      uint64_t localPending = 0;

      auto flushProgress = [&](const U256& curKey, const U256& anchorKey, const U256& nextCur) {
        if (localPending > 0) {
          ws->keysChecked.fetch_add(localPending, std::memory_order_relaxed);
          impl_->sessionKeysChecked.fetch_add(localPending, std::memory_order_relaxed);
          localPending = 0;
        }
        {
          std::lock_guard<std::mutex> lLock(ws->locMutex);
          ws->currentKey = curKey;
          ws->anchorKey = anchorKey;
          ws->nextCursor = nextCur;
        }
        impl_->markBuckets(anchorKey, curKey, config.rangeStart, config.rangeEnd);
      };

      auto scanWindow = [&](const U256& winStart, const U256& winEnd, const U256& logicalBlock) -> bool {
        U256 cursorBase = winStart;
        bool centerReady = false;
        AffinePt curCenter{};
        int batchesSinceFlush = 0;

        while (!impl_->stopRequested.load(std::memory_order_relaxed) &&
               !impl_->matchFound.load(std::memory_order_relaxed)) {
          // Respect dynamic slice shrinkage when another thread steals our LINEAR tail
          U256 activeWinEnd = winEnd;
          if (config.strategy == Strategy::LINEAR) {
            std::lock_guard<std::mutex> lLock(ws->locMutex);
            if (compareU256(ws->sliceEnd, activeWinEnd) < 0) {
              activeWinEnd = ws->sliceEnd;
            }
          }
          if (compareU256(cursorBase, activeWinEnd) > 0) {
            break;
          }

          U256 rem = addU256(subU256(activeWinEnd, cursorBase), u256FromU64(1));
          if (compareU256(rem, fullBatchU256) >= 0) {
            U256 centerKey = addU256(cursorBase, symHalfU256);
            if (!centerReady) {
              curCenter = ecMulG(centerKey);
              centerReady = true;
            }
            U256 afterRem = subU256(rem, fullBatchU256);
            bool needAdvance = compareU256(afterRem, fullBatchU256) >= 0;

            int matchedOff = -1;
            if (cursor.scanFullSymBatchAndStep(
                    centerKey,
                    curCenter,
                    needAdvance,
                    hashQ,
                    matchedOff)) {
              U256 matched = addU256(cursorBase, u256FromU64(static_cast<uint64_t>(matchedOff)));
              localPending += static_cast<uint64_t>(matchedOff + 1);
              flushProgress(matched, winStart, matched);
              emitMatch(matched);
              return true;
            }

            localPending += static_cast<uint64_t>(SYM_BATCH_SIZE);
            U256 lastKey = subU256(addU256(cursorBase, fullBatchU256), u256FromU64(1));
            cursorBase = addU256(cursorBase, fullBatchU256);
            if (!needAdvance) {
              centerReady = false;
            }
            batchesSinceFlush++;

            if (batchesSinceFlush >= 16) {
              U256 nextCur =
                  config.strategy == Strategy::ZERO_OVERLAP
                      ? logicalBlock
                      : cursorBase;
              flushProgress(lastKey, winStart, nextCur);
              batchesSinceFlush = 0;
            }
          } else {
            int remInt = static_cast<int>(rem.d[0]);
            int matchedOff = -1;
            if (cursor.scanSymTail(cursorBase, remInt, hashQ, matchedOff)) {
              U256 matched = addU256(cursorBase, u256FromU64(static_cast<uint64_t>(matchedOff)));
              localPending += static_cast<uint64_t>(matchedOff + 1);
              flushProgress(matched, winStart, matched);
              emitMatch(matched);
              return true;
            }
            localPending += static_cast<uint64_t>(remInt);
            U256 nextCur =
                config.strategy == Strategy::ZERO_OVERLAP
                    ? addU256(logicalBlock, u256FromU64(numSlices))
                    : addU256(activeWinEnd, u256FromU64(1));
            flushProgress(activeWinEnd, winStart, nextCur);
            return false;
          }
        }

        if (localPending > 0) {
          U256 nextCur =
              config.strategy == Strategy::ZERO_OVERLAP
                  ? logicalBlock
                  : cursorBase;
          U256 curKey = compareU256(cursorBase, winStart) > 0
                            ? subU256(cursorBase, u256FromU64(1))
                            : winStart;
          flushProgress(curKey, winStart, nextCur);
        }
        return false;
      };

      if (config.strategy == Strategy::ZERO_OVERLAP) {
        U256 logicalIdx = slice.cursorKey;
        U256 step = u256FromU64(numSlices);
        while (!impl_->stopRequested.load(std::memory_order_relaxed) &&
               !impl_->matchFound.load(std::memory_order_relaxed) &&
               compareU256(logicalIdx, permTotalBlocks) < 0) {
          U256 permuted = permuteIndex(logicalIdx, permTotalBlocks, config.permutationSeed);
          U256 blockStart = addU256(config.rangeStart, mulU256Low(permuted, permBlockSize));
          U256 rawEnd = subU256(addU256(blockStart, permBlockSize), u256FromU64(1));
          U256 blockEnd = compareU256(rawEnd, config.rangeEnd) > 0 ? config.rangeEnd : rawEnd;
          if (scanWindow(blockStart, blockEnd, logicalIdx)) {
            break;
          }
          if (!impl_->stopRequested.load(std::memory_order_relaxed)) {
            logicalIdx = addU256(logicalIdx, step);
          }
        }
      } else if (config.strategy == Strategy::RANDOM) {
        FastPrng prng;
        prng.seedFromDevice(slice.workerIndex);
        U256 span = addU256(subU256(config.rangeEnd, config.rangeStart), u256FromU64(1));
        uint64_t burstLen = compareU256(span, u256FromU64(256)) <= 0
                                ? 1ULL
                                : compareU256(span, u256FromU64(8192)) <= 0
                                      ? 64ULL
                                      : 65536ULL;
        U256 burstSub = u256FromU64(burstLen - 1ULL);
        while (!impl_->stopRequested.load(std::memory_order_relaxed) &&
               !impl_->matchFound.load(std::memory_order_relaxed)) {
          U256 anchor = prng.randomInRange(config.rangeStart, config.rangeEnd);
          U256 rawEnd = addU256(anchor, burstSub);
          U256 clampedEnd = compareU256(rawEnd, config.rangeEnd) > 0 ? config.rangeEnd : rawEnd;
          if (scanWindow(anchor, clampedEnd, u256FromU64(0))) {
            break;
          }
        }
      } else {
        U256 curStart = compareU256(slice.cursorKey, slice.startKey) > 0 ? slice.cursorKey : slice.startKey;
        U256 curEnd = slice.endKey;
        while (!impl_->stopRequested.load(std::memory_order_relaxed) &&
               !impl_->matchFound.load(std::memory_order_relaxed)) {
          if (compareU256(curStart, curEnd) <= 0) {
            if (scanWindow(curStart, curEnd, u256FromU64(0))) {
              break;
            }
          }
          if (impl_->stopRequested.load(std::memory_order_relaxed) ||
              impl_->matchFound.load(std::memory_order_relaxed)) {
            break;
          }
          U256 stolenStart{}, stolenEnd{};
          if (!impl_->tryStealLinearRange(workerSlot, stolenStart, stolenEnd)) {
            break;
          }
          curStart = stolenStart;
          curEnd = stolenEnd;
        }
      }

      finishWorker();
    });
  }

  return true;
}

NativeScanSnapshot NativeScanRunner::getSnapshot() const {
  NativeScanSnapshot snap;
  snap.running = impl_->running.load();
  snap.matchFound = impl_->matchFound.load();
  snap.completedNoMatch = impl_->completedNoMatch.load();
  snap.stopped = !snap.running && !snap.matchFound && !snap.completedNoMatch;

  uint64_t sessKeys = impl_->sessionKeysChecked.load();
  snap.totalKeysChecked = impl_->baseKeysChecked + sessKeys;

  auto now = std::chrono::steady_clock::now();
  uint64_t sessElapsed = static_cast<uint64_t>(
      std::chrono::duration_cast<std::chrono::milliseconds>(now - impl_->startTime).count());
  if (sessElapsed == 0) sessElapsed = 1;
  snap.elapsedMillis = impl_->baseElapsedMillis + sessElapsed;
  snap.keysPerSecond = (static_cast<double>(sessKeys) * 1000.0) / static_cast<double>(sessElapsed);

  {
    std::lock_guard<std::mutex> mLock(impl_->matchMutex);
    snap.matchedKey = impl_->matchedKey;
  }
  {
    int bucketCount = 0;
    for (int i = 0; i < 100; ++i) {
      uint32_t v = impl_->visitedBuckets[i].load(std::memory_order_relaxed);
      snap.visitedBuckets[i] = static_cast<int>(v);
      if (v > 0) bucketCount++;
    }
    snap.visitedBucketsCount = bucketCount;
  }

  for (auto* ws : impl_->workerStates) {
    WorkerProgressSnapshot wp;
    wp.workerIndex = ws->workerIndex;
    wp.keysChecked = ws->keysChecked.load();
    {
      std::lock_guard<std::mutex> lLock(ws->locMutex);
      wp.sliceStart = ws->sliceStart;
      wp.sliceEnd = ws->sliceEnd;
      wp.currentKey = ws->currentKey;
      wp.anchorKey = ws->anchorKey;
      wp.nextCursor = ws->nextCursor;
    }
    snap.workers.push_back(wp);
  }
  return snap;
}

} // namespace btcpuzzle
