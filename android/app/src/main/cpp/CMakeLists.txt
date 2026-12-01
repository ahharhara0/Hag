cmake_minimum_required(VERSION 3.18.1)
project(btcpuzzle_native LANGUAGES CXX)

set(CMAKE_CXX_STANDARD 17)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_CXX_EXTENSIONS OFF)

add_library(
    btcpuzzle_native
    SHARED
    btcpuzzle_engine.cpp
    sha256_arm_crypto.cpp
    jni_bridge.cpp
)

# Maximum optimization flags for mobile SoCs
target_compile_options(btcpuzzle_native PRIVATE
    -O3
    -fvisibility=hidden
    -Wall
    -Wextra
)

# Enable ARMv8-A SHA-256 hardware instructions ONLY for sha256_arm_crypto.cpp on arm64-v8a.
# Runtime AT_HWCAP HWCAP_SHA2 detection in btcpuzzle_engine.cpp ensures baseline arm64
# devices without crypto extensions safely fall back without SIGILL.
if(ANDROID_ABI STREQUAL "arm64-v8a")
    set_source_files_properties(
        sha256_arm_crypto.cpp
        PROPERTIES COMPILE_FLAGS "-march=armv8-a+crypto"
    )
endif()

find_library(log-lib log)
find_library(android-lib android)

target_link_libraries(
    btcpuzzle_native
    ${log-lib}
    ${android-lib}
)
