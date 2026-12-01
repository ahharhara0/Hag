#pragma once

#include <atomic>
#include <cstdint>
#include <functional>
#include <string>
#include <vector>

namespace btcpuzzle {

struct U256 {
  uint64_t d[4]; // Little-endian: d[0] is lowest 64 bits, d[3] is highest 64 bits
};

enum class Strategy : int {
  LINEAR = 0,
  ZERO_OVERLAP = 1,
  RANDOM = 2,
};

struct WorkerSliceInput {
  int workerIndex;
  U256 startKey;
  U256 endKey;
  U256 cursorKey; // Resume cursor (or logicalBlockStart for ZERO_OVERLAP)
  uint64_t keysCheckedBase;
};

struct NativeScanConfig {
  U256 rangeStart;
  U256 rangeEnd;
  uint32_t targetWords[5]; // Little-endian 32-bit words of target Hash160
  Strategy strategy;
  int threadCount;
  int batchSize; // 1024 or 2048 depending on device RAM/tier
  uint64_t permutationSeed; // 64-bit Feistel permutation seed
  std::vector<WorkerSliceInput> slices;
};

struct WorkerProgressSnapshot {
  int workerIndex;
  U256 currentKey;
  U256 anchorKey;
  U256 sliceStart;
  U256 sliceEnd;
  U256 nextCursor;
  uint64_t keysChecked;
};

struct NativeScanSnapshot {
  bool running;
  bool matchFound;
  bool completedNoMatch;
  bool stopped;
  uint64_t totalKeysChecked;
  double keysPerSecond;
  uint64_t elapsedMillis;
  U256 matchedKey;
  int visitedBuckets[100];
  int visitedBucketsCount;
  std::vector<WorkerProgressSnapshot> workers;
};

struct HardwareCapabilities {
  int cpuCores;
  bool hasArmCryptoSha2;
  bool is64Bit;
  std::string abi;
};

// --- Scalar / Hash Helpers (exposed for C++ unit verification) ---
bool parseHexU256(const std::string& hex, U256& out);
std::string u256ToHex(const U256& v, bool pad64 = false);
int compareU256(const U256& a, const U256& b);
U256 addU256(const U256& a, const U256& b);
U256 subU256(const U256& a, const U256& b);

void targetBytesToWords(const uint8_t hash20[20], uint32_t outWords[5]);
void computeHash160ForAffinePoint(const U256& x, const U256& y, uint32_t outWords[5], bool useArmCrypto);
bool derivePublicAffine(const U256& privKey, U256& outX, U256& outY);

HardwareCapabilities detectHardwareCapabilities();

class NativeScanRunner {
 public:
  NativeScanRunner();
  ~NativeScanRunner();

  using MatchCallback = std::function<void(const std::string& matchedHex, uint64_t totalKeysChecked, uint64_t elapsedMillis)>;
  using CompleteCallback = std::function<void(bool stopped, uint64_t totalKeysChecked, uint64_t elapsedMillis)>;

  bool start(
      const NativeScanConfig& config,
      uint64_t baseKeysChecked,
      uint64_t baseElapsedMillis,
      MatchCallback onMatch,
      CompleteCallback onComplete);

  void requestStop();
  void waitAndReset();
  bool isRunning() const;
  NativeScanSnapshot getSnapshot() const;

 private:
  struct Impl;
  Impl* impl_;
};

} // namespace btcpuzzle
