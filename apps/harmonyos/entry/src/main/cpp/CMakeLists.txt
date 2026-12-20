cmake_minimum_required(VERSION 3.16)
project(yuyu_rd_native LANGUAGES CXX)

add_library(yuyu_rd_native SHARED Avc.cpp VideoDecoder.cpp Module.cpp)
target_compile_features(yuyu_rd_native PRIVATE cxx_std_17)
target_link_libraries(yuyu_rd_native PRIVATE
    libace_napi.z.so libnative_window.so
    libnative_media_core.so libnative_media_codecbase.so libnative_media_vdec.so)
