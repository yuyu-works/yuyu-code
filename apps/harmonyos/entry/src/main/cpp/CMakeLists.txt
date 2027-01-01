cmake_minimum_required(VERSION 3.21)
project(yuyu_rd_native LANGUAGES C CXX)

include(cmake/PeerSources.cmake)
set(CMAKE_POSITION_INDEPENDENT_CODE ON)
set(BUILD_SHARED_LIBS OFF CACHE BOOL "" FORCE)

# Keep DTLS-SRTP enabled with identical Mbed TLS structures across the stack.
add_compile_definitions(MBEDTLS_SSL_DTLS_SRTP)
set(ENABLE_PROGRAMS OFF CACHE BOOL "" FORCE)
set(ENABLE_TESTING OFF CACHE BOOL "" FORCE)
set(MBEDTLS_FATAL_WARNINGS OFF CACHE BOOL "" FORCE)
set(USE_STATIC_MBEDTLS_LIBRARY ON CACHE BOOL "" FORCE)
set(USE_SHARED_MBEDTLS_LIBRARY OFF CACHE BOOL "" FORCE)
add_subdirectory("${peer_sources}/mbedtls" mbedtls EXCLUDE_FROM_ALL)

# libdatachannel expects the aggregate target from its FindMbedTLS module.
# The bundled Mbed TLS target already propagates mbedx509 and mbedcrypto.
add_library(MbedTLS::MbedTLS INTERFACE IMPORTED)
target_link_libraries(MbedTLS::MbedTLS INTERFACE MbedTLS::mbedtls)
set(USE_MBEDTLS ON CACHE BOOL "" FORCE)
set(NO_MEDIA OFF CACHE BOOL "" FORCE)
set(USE_SYSTEM_SRTP OFF CACHE BOOL "" FORCE)
set(ENABLE_MBEDTLS ON CACHE BOOL "" FORCE)
set(LIBSRTP_TEST_APPS OFF CACHE BOOL "" FORCE)
set(ENABLE_WARNINGS_AS_ERRORS OFF CACHE BOOL "" FORCE)
set(NO_WEBSOCKET ON CACHE BOOL "" FORCE)
set(NO_EXAMPLES ON CACHE BOOL "" FORCE)
set(NO_TESTS ON CACHE BOOL "" FORCE)
list(PREPEND CMAKE_MODULE_PATH "${CMAKE_CURRENT_SOURCE_DIR}/cmake")
add_subdirectory("${peer_sources}/libdatachannel" libdatachannel EXCLUDE_FROM_ALL)
list(POP_FRONT CMAKE_MODULE_PATH)

# OHOS uses musl. usrsctp enables the BSD socket typedefs only for Linux.
if(CMAKE_SYSTEM_NAME STREQUAL "OHOS")
    target_compile_definitions(usrsctp PRIVATE _GNU_SOURCE)
endif()

add_library(yuyu_rd_native SHARED
    Avc.cpp VideoDecoder.cpp OpusDecoder.cpp MediaReceiver.cpp MediaTrack.cpp Peer.cpp DesktopCoast.cpp Module.cpp)
target_compile_features(yuyu_rd_native PRIVATE cxx_std_17)
target_link_libraries(yuyu_rd_native PRIVATE
    LibDataChannel::LibDataChannelStatic
    libace_napi.z.so libace_ndk.z.so libnative_window.so
    libnative_media_core.so libnative_media_codecbase.so libnative_media_vdec.so libnative_media_acodec.so)
