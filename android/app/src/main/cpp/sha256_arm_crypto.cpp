#include <cstdint>

#if defined(__aarch64__) && defined(__ARM_FEATURE_CRYPTO)
#include <arm_neon.h>

static const uint32_t ARM_SHA256_K[64] = {
    0x428a2f98u, 0x71374491u, 0xb5c0fbcfu, 0xe9b5dba5u,
    0x3956c25bu, 0x59f111f1u, 0x923f82a4u, 0xab1c5ed5u,
    0xd807aa98u, 0x12835b01u, 0x243185beu, 0x550c7dc3u,
    0x72be5d74u, 0x80deb1feu, 0x9bdc06a7u, 0xc19bf174u,
    0xe49b69c1u, 0xefbe4786u, 0x0fc19dc6u, 0x240ca1ccu,
    0x2de92c6fu, 0x4a7484aau, 0x5cb0a9dcu, 0x76f988dau,
    0x983e5152u, 0xa831c66du, 0xb00327c8u, 0xbf597fc7u,
    0xc6e00bf3u, 0xd5a79147u, 0x06ca6351u, 0x14292967u,
    0x27b70a85u, 0x2e1b2138u, 0x4d2c6dfcu, 0x53380d13u,
    0x650a7354u, 0x766a0abbu, 0x81c2c92eu, 0x92722c85u,
    0xa2bfe8a1u, 0xa81a664bu, 0xc24b8b70u, 0xc76c51a3u,
    0xd192e819u, 0xd6990624u, 0xf40e3585u, 0x106aa070u,
    0x19a4c116u, 0x1e376c08u, 0x2748774cu, 0x34b0bcb5u,
    0x391c0cb3u, 0x4ed8aa4au, 0x5b9cca4fu, 0x682e6ff3u,
    0x748f82eeu, 0x78a5636fu, 0x84c87814u, 0x8cc70208u,
    0x90befffau, 0xa4506cebu, 0xbef9a3f7u, 0xc67178f2u,
};

namespace btcpuzzle {

void sha256_single_block_arm_crypto(const uint32_t w16[16], uint32_t outDigest8[8]) {
  const uint32_t init0[4] = {0x6a09e667u, 0xbb67ae85u, 0x3c6ef372u, 0xa54ff53au};
  const uint32_t init1[4] = {0x510e527fu, 0x9b05688cu, 0x1f83d9abu, 0x5be0cd19u};

  uint32x4_t abcd = vld1q_u32(init0);
  uint32x4_t efgh = vld1q_u32(init1);
  const uint32x4_t abcd_save = abcd;
  const uint32x4_t efgh_save = efgh;

  uint32x4_t msg0 = vld1q_u32(&w16[0]);
  uint32x4_t msg1 = vld1q_u32(&w16[4]);
  uint32x4_t msg2 = vld1q_u32(&w16[8]);
  uint32x4_t msg3 = vld1q_u32(&w16[12]);

  uint32x4_t tmp, abcd_prev;

  #define SHA256_4ROUNDS(m, k_idx) \
    tmp = vaddq_u32((m), vld1q_u32(&ARM_SHA256_K[(k_idx)])); \
    abcd_prev = abcd; \
    abcd = vsha256hq_u32(abcd, efgh, tmp); \
    efgh = vsha256h2q_u32(efgh, abcd_prev, tmp)

  #define SHA256_NEXT(m0, m1, m2, m3) \
    (m0) = vsha256su1q_u32(vsha256su0q_u32((m0), (m1)), (m2), (m3))

  // Rounds 0..15
  SHA256_4ROUNDS(msg0, 0);
  SHA256_NEXT(msg0, msg1, msg2, msg3);
  SHA256_4ROUNDS(msg1, 4);
  SHA256_NEXT(msg1, msg2, msg3, msg0);
  SHA256_4ROUNDS(msg2, 8);
  SHA256_NEXT(msg2, msg3, msg0, msg1);
  SHA256_4ROUNDS(msg3, 12);
  SHA256_NEXT(msg3, msg0, msg1, msg2);

  // Rounds 16..31
  SHA256_4ROUNDS(msg0, 16);
  SHA256_NEXT(msg0, msg1, msg2, msg3);
  SHA256_4ROUNDS(msg1, 20);
  SHA256_NEXT(msg1, msg2, msg3, msg0);
  SHA256_4ROUNDS(msg2, 24);
  SHA256_NEXT(msg2, msg3, msg0, msg1);
  SHA256_4ROUNDS(msg3, 28);
  SHA256_NEXT(msg3, msg0, msg1, msg2);

  // Rounds 32..47
  SHA256_4ROUNDS(msg0, 32);
  SHA256_NEXT(msg0, msg1, msg2, msg3);
  SHA256_4ROUNDS(msg1, 36);
  SHA256_NEXT(msg1, msg2, msg3, msg0);
  SHA256_4ROUNDS(msg2, 40);
  SHA256_NEXT(msg2, msg3, msg0, msg1);
  SHA256_4ROUNDS(msg3, 44);
  SHA256_NEXT(msg3, msg0, msg1, msg2);

  // Rounds 48..63
  SHA256_4ROUNDS(msg0, 48);
  SHA256_4ROUNDS(msg1, 52);
  SHA256_4ROUNDS(msg2, 56);
  SHA256_4ROUNDS(msg3, 60);

  #undef SHA256_4ROUNDS
  #undef SHA256_NEXT

  abcd = vaddq_u32(abcd, abcd_save);
  efgh = vaddq_u32(efgh, efgh_save);

  vst1q_u32(&outDigest8[0], abcd);
  vst1q_u32(&outDigest8[4], efgh);
}

void sha256_4x_arm_crypto(const uint32_t w16_lanes[4][16], uint32_t outDigest_lanes[4][8]) {
  const uint32_t init0[4] = {0x6a09e667u, 0xbb67ae85u, 0x3c6ef372u, 0xa54ff53au};
  const uint32_t init1[4] = {0x510e527fu, 0x9b05688cu, 0x1f83d9abu, 0x5be0cd19u};

  const uint32x4_t abcd_init = vld1q_u32(init0);
  const uint32x4_t efgh_init = vld1q_u32(init1);

  uint32x4_t abcd[4] = {abcd_init, abcd_init, abcd_init, abcd_init};
  uint32x4_t efgh[4] = {efgh_init, efgh_init, efgh_init, efgh_init};

  uint32x4_t m0[4], m1[4], m2[4], m3[4];
  for (int l = 0; l < 4; ++l) {
    m0[l] = vld1q_u32(&w16_lanes[l][0]);
    m1[l] = vld1q_u32(&w16_lanes[l][4]);
    m2[l] = vld1q_u32(&w16_lanes[l][8]);
    m3[l] = vld1q_u32(&w16_lanes[l][12]);
  }

  #define SHA256_4L_ROUNDS(msgArr, k_idx) \
    do { \
      const uint32x4_t kv = vld1q_u32(&ARM_SHA256_K[(k_idx)]); \
      uint32x4_t t0 = vaddq_u32((msgArr)[0], kv); \
      uint32x4_t t1 = vaddq_u32((msgArr)[1], kv); \
      uint32x4_t t2 = vaddq_u32((msgArr)[2], kv); \
      uint32x4_t t3 = vaddq_u32((msgArr)[3], kv); \
      uint32x4_t p0 = abcd[0], p1 = abcd[1], p2 = abcd[2], p3 = abcd[3]; \
      abcd[0] = vsha256hq_u32(abcd[0], efgh[0], t0); \
      abcd[1] = vsha256hq_u32(abcd[1], efgh[1], t1); \
      abcd[2] = vsha256hq_u32(abcd[2], efgh[2], t2); \
      abcd[3] = vsha256hq_u32(abcd[3], efgh[3], t3); \
      efgh[0] = vsha256h2q_u32(efgh[0], p0, t0); \
      efgh[1] = vsha256h2q_u32(efgh[1], p1, t1); \
      efgh[2] = vsha256h2q_u32(efgh[2], p2, t2); \
      efgh[3] = vsha256h2q_u32(efgh[3], p3, t3); \
    } while (0)

  #define SHA256_4L_NEXT(w0, w1, w2, w3) \
    do { \
      (w0)[0] = vsha256su1q_u32(vsha256su0q_u32((w0)[0], (w1)[0]), (w2)[0], (w3)[0]); \
      (w0)[1] = vsha256su1q_u32(vsha256su0q_u32((w0)[1], (w1)[1]), (w2)[1], (w3)[1]); \
      (w0)[2] = vsha256su1q_u32(vsha256su0q_u32((w0)[2], (w1)[2]), (w2)[2], (w3)[2]); \
      (w0)[3] = vsha256su1q_u32(vsha256su0q_u32((w0)[3], (w1)[3]), (w2)[3], (w3)[3]); \
    } while (0)

  // Rounds 0..15
  SHA256_4L_ROUNDS(m0, 0);  SHA256_4L_NEXT(m0, m1, m2, m3);
  SHA256_4L_ROUNDS(m1, 4);  SHA256_4L_NEXT(m1, m2, m3, m0);
  SHA256_4L_ROUNDS(m2, 8);  SHA256_4L_NEXT(m2, m3, m0, m1);
  SHA256_4L_ROUNDS(m3, 12); SHA256_4L_NEXT(m3, m0, m1, m2);

  // Rounds 16..31
  SHA256_4L_ROUNDS(m0, 16); SHA256_4L_NEXT(m0, m1, m2, m3);
  SHA256_4L_ROUNDS(m1, 20); SHA256_4L_NEXT(m1, m2, m3, m0);
  SHA256_4L_ROUNDS(m2, 24); SHA256_4L_NEXT(m2, m3, m0, m1);
  SHA256_4L_ROUNDS(m3, 28); SHA256_4L_NEXT(m3, m0, m1, m2);

  // Rounds 32..47
  SHA256_4L_ROUNDS(m0, 32); SHA256_4L_NEXT(m0, m1, m2, m3);
  SHA256_4L_ROUNDS(m1, 36); SHA256_4L_NEXT(m1, m2, m3, m0);
  SHA256_4L_ROUNDS(m2, 40); SHA256_4L_NEXT(m2, m3, m0, m1);
  SHA256_4L_ROUNDS(m3, 44); SHA256_4L_NEXT(m3, m0, m1, m2);

  // Rounds 48..63
  SHA256_4L_ROUNDS(m0, 48);
  SHA256_4L_ROUNDS(m1, 52);
  SHA256_4L_ROUNDS(m2, 56);
  SHA256_4L_ROUNDS(m3, 60);

  #undef SHA256_4L_ROUNDS
  #undef SHA256_4L_NEXT

  for (int l = 0; l < 4; ++l) {
    vst1q_u32(&outDigest_lanes[l][0], vaddq_u32(abcd[l], abcd_init));
    vst1q_u32(&outDigest_lanes[l][4], vaddq_u32(efgh[l], efgh_init));
  }
}

bool armCryptoCompiled() {
  return true;
}

} // namespace btcpuzzle

#else

namespace btcpuzzle {

void sha256_single_block_arm_crypto(const uint32_t[16], uint32_t[8]) {}

void sha256_4x_arm_crypto(const uint32_t[4][16], uint32_t[4][8]) {}

bool armCryptoCompiled() {
  return false;
}

} // namespace btcpuzzle

#endif
