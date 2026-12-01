#include <jni.h>

#include <cstdint>
#include <mutex>
#include <sstream>
#include <string>
#include <vector>

#include "btcpuzzle_engine.h"

namespace {

JavaVM* gJvm = nullptr;
jobject gPluginRef = nullptr;
std::mutex gPluginMutex;
btcpuzzle::NativeScanRunner gRunner;

std::string jstringToStd(JNIEnv* env, jstring jstr) {
  if (!jstr) return "";
  const char* chars = env->GetStringUTFChars(jstr, nullptr);
  if (!chars) return "";
  std::string out(chars);
  env->ReleaseStringUTFChars(jstr, chars);
  return out;
}

uint64_t parseSeedHex64(const std::string& hex) {
  if (hex.empty()) return 0ULL;
  btcpuzzle::U256 v{};
  if (!btcpuzzle::parseHexU256(hex, v)) return 0ULL;
  return v.d[0];
}

class JniThreadEnv {
 public:
  JniThreadEnv() {
    if (!gJvm) return;
    jint res = gJvm->GetEnv(reinterpret_cast<void**>(&env_), JNI_VERSION_1_6);
    if (res == JNI_EDETACHED) {
      if (gJvm->AttachCurrentThread(&env_, nullptr) == JNI_OK) {
        attached_ = true;
      } else {
        env_ = nullptr;
      }
    } else if (res != JNI_OK) {
      env_ = nullptr;
    }
  }

  ~JniThreadEnv() {
    if (attached_ && gJvm) {
      gJvm->DetachCurrentThread();
    }
  }

  JNIEnv* get() const { return env_; }

 private:
  JNIEnv* env_ = nullptr;
  bool attached_ = false;
};

void invokeJavaOnMatch(const std::string& matchedHex, uint64_t totalKeysChecked, uint64_t elapsedMillis) {
  JniThreadEnv jni;
  JNIEnv* env = jni.get();
  if (!env) return;

  std::lock_guard<std::mutex> lock(gPluginMutex);
  if (!gPluginRef) return;
  jclass cls = env->GetObjectClass(gPluginRef);
  if (!cls) return;
  jmethodID mid = env->GetMethodID(cls, "onNativeMatch", "(Ljava/lang/String;JJ)V");
  if (mid) {
    jstring jHex = env->NewStringUTF(matchedHex.c_str());
    env->CallVoidMethod(
        gPluginRef,
        mid,
        jHex,
        static_cast<jlong>(totalKeysChecked),
        static_cast<jlong>(elapsedMillis));
    if (env->ExceptionCheck()) env->ExceptionClear();
    if (jHex) env->DeleteLocalRef(jHex);
  }
  env->DeleteLocalRef(cls);
}

void invokeJavaOnComplete(bool stopped, uint64_t totalKeysChecked, uint64_t elapsedMillis) {
  JniThreadEnv jni;
  JNIEnv* env = jni.get();
  if (!env) return;

  std::lock_guard<std::mutex> lock(gPluginMutex);
  if (!gPluginRef) return;
  jclass cls = env->GetObjectClass(gPluginRef);
  if (!cls) return;
  jmethodID mid = env->GetMethodID(cls, "onNativeComplete", "(ZJJ)V");
  if (mid) {
    env->CallVoidMethod(
        gPluginRef,
        mid,
        stopped ? JNI_TRUE : JNI_FALSE,
        static_cast<jlong>(totalKeysChecked),
        static_cast<jlong>(elapsedMillis));
    if (env->ExceptionCheck()) env->ExceptionClear();
  }
  env->DeleteLocalRef(cls);
}

} // namespace

extern "C" JNIEXPORT jint JNICALL JNI_OnLoad(JavaVM* vm, void*) {
  gJvm = vm;
  return JNI_VERSION_1_6;
}

extern "C" JNIEXPORT jstring JNICALL
Java_com_btcpuzzle_offline_NativeScannerPlugin_nativeGetCapabilitiesJson(
    JNIEnv* env,
    jobject /* thiz */) {
  auto caps = btcpuzzle::detectHardwareCapabilities();
  std::ostringstream ss;
  ss << "{"
     << "\"cpuCores\":" << caps.cpuCores << ","
     << "\"hasArmCryptoSha2\":" << (caps.hasArmCryptoSha2 ? "true" : "false") << ","
     << "\"is64Bit\":" << (caps.is64Bit ? "true" : "false") << ","
     << "\"abi\":\"" << caps.abi << "\""
     << "}";
  return env->NewStringUTF(ss.str().c_str());
}

extern "C" JNIEXPORT jboolean JNICALL
Java_com_btcpuzzle_offline_NativeScannerPlugin_nativeStartScan(
    JNIEnv* env,
    jobject thiz,
    jstring jRangeStartHex,
    jstring jRangeEndHex,
    jbyteArray jTargetHash20,
    jint strategy,
    jint threadCount,
    jint batchSize,
    jstring jPermSeedHex,
    jlong baseKeysChecked,
    jlong baseElapsedMillis,
    jintArray jWorkerIndices,
    jobjectArray jSliceStarts,
    jobjectArray jSliceEnds,
    jobjectArray jSliceCursors,
    jlongArray jSliceKeysBase) {
  if (gRunner.isRunning()) {
    gRunner.requestStop();
    gRunner.waitAndReset();
  } else {
    gRunner.waitAndReset();
  }

  {
    std::lock_guard<std::mutex> lock(gPluginMutex);
    if (gPluginRef) {
      env->DeleteGlobalRef(gPluginRef);
      gPluginRef = nullptr;
    }
    gPluginRef = env->NewGlobalRef(thiz);
  }

  btcpuzzle::NativeScanConfig cfg;
  if (!btcpuzzle::parseHexU256(jstringToStd(env, jRangeStartHex), cfg.rangeStart) ||
      !btcpuzzle::parseHexU256(jstringToStd(env, jRangeEndHex), cfg.rangeEnd)) {
    return JNI_FALSE;
  }

  if (!jTargetHash20 || env->GetArrayLength(jTargetHash20) != 20) {
    return JNI_FALSE;
  }
  uint8_t hashBytes[20];
  env->GetByteArrayRegion(jTargetHash20, 0, 20, reinterpret_cast<jbyte*>(hashBytes));
  btcpuzzle::targetBytesToWords(hashBytes, cfg.targetWords);

  cfg.strategy = static_cast<btcpuzzle::Strategy>(strategy);
  cfg.threadCount = threadCount;
  cfg.batchSize = batchSize;
  cfg.permutationSeed = parseSeedHex64(jstringToStd(env, jPermSeedHex));

  jsize sliceCount = jWorkerIndices ? env->GetArrayLength(jWorkerIndices) : 0;
  if (sliceCount <= 0) return JNI_FALSE;

  std::vector<jint> workerIndices(sliceCount);
  std::vector<jlong> sliceKeysBase(sliceCount);
  env->GetIntArrayRegion(jWorkerIndices, 0, sliceCount, workerIndices.data());
  env->GetLongArrayRegion(jSliceKeysBase, 0, sliceCount, sliceKeysBase.data());

  for (jsize i = 0; i < sliceCount; ++i) {
    btcpuzzle::WorkerSliceInput slice;
    slice.workerIndex = workerIndices[i];
    slice.keysCheckedBase = sliceKeysBase[i] > 0 ? static_cast<uint64_t>(sliceKeysBase[i]) : 0ULL;

    jstring jStart = static_cast<jstring>(env->GetObjectArrayElement(jSliceStarts, i));
    jstring jEnd = static_cast<jstring>(env->GetObjectArrayElement(jSliceEnds, i));
    jstring jCur = static_cast<jstring>(env->GetObjectArrayElement(jSliceCursors, i));

    bool okStart = btcpuzzle::parseHexU256(jstringToStd(env, jStart), slice.startKey);
    bool okEnd = btcpuzzle::parseHexU256(jstringToStd(env, jEnd), slice.endKey);
    bool okCur = btcpuzzle::parseHexU256(jstringToStd(env, jCur), slice.cursorKey);

    if (jStart) env->DeleteLocalRef(jStart);
    if (jEnd) env->DeleteLocalRef(jEnd);
    if (jCur) env->DeleteLocalRef(jCur);

    if (!okStart || !okEnd || !okCur) return JNI_FALSE;
    cfg.slices.push_back(slice);
  }

  bool started = gRunner.start(
      cfg,
      baseKeysChecked > 0 ? static_cast<uint64_t>(baseKeysChecked) : 0ULL,
      baseElapsedMillis > 0 ? static_cast<uint64_t>(baseElapsedMillis) : 0ULL,
      [](const std::string& matchedHex, uint64_t totalKeys, uint64_t elapsed) {
        invokeJavaOnMatch(matchedHex, totalKeys, elapsed);
      },
      [](bool stopped, uint64_t totalKeys, uint64_t elapsed) {
        invokeJavaOnComplete(stopped, totalKeys, elapsed);
      });

  return started ? JNI_TRUE : JNI_FALSE;
}

extern "C" JNIEXPORT void JNICALL
Java_com_btcpuzzle_offline_NativeScannerPlugin_nativeRequestStop(
    JNIEnv* /* env */,
    jobject /* thiz */) {
  gRunner.requestStop();
}

extern "C" JNIEXPORT void JNICALL
Java_com_btcpuzzle_offline_NativeScannerPlugin_nativeWaitAndReset(
    JNIEnv* /* env */,
    jobject /* thiz */) {
  gRunner.waitAndReset();
}

extern "C" JNIEXPORT jboolean JNICALL
Java_com_btcpuzzle_offline_NativeScannerPlugin_nativeIsRunning(
    JNIEnv* /* env */,
    jobject /* thiz */) {
  return gRunner.isRunning() ? JNI_TRUE : JNI_FALSE;
}

extern "C" JNIEXPORT jstring JNICALL
Java_com_btcpuzzle_offline_NativeScannerPlugin_nativeGetSnapshotJson(
    JNIEnv* env,
    jobject /* thiz */) {
  auto snap = gRunner.getSnapshot();
  std::ostringstream ss;
  ss << "{"
     << "\"running\":" << (snap.running ? "true" : "false") << ","
     << "\"matchFound\":" << (snap.matchFound ? "true" : "false") << ","
     << "\"completedNoMatch\":" << (snap.completedNoMatch ? "true" : "false") << ","
     << "\"stopped\":" << (snap.stopped ? "true" : "false") << ","
     << "\"totalKeysChecked\":" << snap.totalKeysChecked << ","
     << "\"keysPerSecond\":" << static_cast<uint64_t>(snap.keysPerSecond) << ","
     << "\"elapsedMillis\":" << snap.elapsedMillis << ","
     << "\"matchedHex\":\"" << (snap.matchFound ? btcpuzzle::u256ToHex(snap.matchedKey, true) : "") << "\","
     << "\"visitedBucketsCount\":" << snap.visitedBucketsCount << ","
     << "\"visitedBuckets\":[";
  for (int i = 0; i < 100; ++i) {
    if (i > 0) ss << ",";
    ss << snap.visitedBuckets[i];
  }
  ss << "],\"workers\":[";
  for (size_t i = 0; i < snap.workers.size(); ++i) {
    const auto& w = snap.workers[i];
    if (i > 0) ss << ",";
    ss << "{"
       << "\"workerIndex\":" << w.workerIndex << ","
       << "\"currentHex\":\"" << btcpuzzle::u256ToHex(w.currentKey, false) << "\","
       << "\"anchorHex\":\"" << btcpuzzle::u256ToHex(w.anchorKey, false) << "\","
       << "\"sliceStartHex\":\"" << btcpuzzle::u256ToHex(w.sliceStart, false) << "\","
       << "\"sliceEndHex\":\"" << btcpuzzle::u256ToHex(w.sliceEnd, false) << "\","
       << "\"nextCursorHex\":\"" << btcpuzzle::u256ToHex(w.nextCursor, false) << "\","
       << "\"keysChecked\":" << w.keysChecked
       << "}";
  }
  ss << "]}";
  return env->NewStringUTF(ss.str().c_str());
}
