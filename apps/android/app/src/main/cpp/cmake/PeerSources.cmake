# Source archives can be shared across SDKs and ABIs. Unpack into each build tree
# so that generated headers, compiler checks and object files stay ABI-specific.
set(peer_cache "$ENV{YUYU_RTC_CACHE}")
if(NOT peer_cache)
    get_filename_component(peer_cache "${CMAKE_CURRENT_LIST_DIR}/../../../../.cxx/peer-archives" ABSOLUTE)
endif()
file(MAKE_DIRECTORY "${peer_cache}")
set(peer_sources "${CMAKE_CURRENT_BINARY_DIR}/peer-sources")

function(peer_source name path repository revision digest)
    set(dest "${peer_sources}/${path}")
    if(EXISTS "${dest}/.verified-${digest}" AND EXISTS "${dest}/CMakeLists.txt")
        return()
    endif()

    # Gradle may configure several ABIs concurrently. CMake reuses an existing
    # download only when the entire archive matches EXPECTED_HASH.
    set(archive "${peer_cache}/${name}.tar.gz")
    file(LOCK "${archive}.lock" GUARD FUNCTION TIMEOUT 320)
    file(DOWNLOAD "https://codeload.github.com/${repository}/tar.gz/${revision}"
        "${archive}" EXPECTED_HASH "SHA256=${digest}" TLS_VERIFY ON TIMEOUT 300)

    set(stage "${peer_sources}/tmp-${name}")
    file(REMOVE_RECURSE "${stage}")
    file(ARCHIVE_EXTRACT INPUT "${archive}" DESTINATION "${stage}")
    file(GLOB root "${stage}/*")
    if(NOT EXISTS "${root}/CMakeLists.txt")
        message(FATAL_ERROR "Unexpected source layout for ${name}")
    endif()
    file(REMOVE_RECURSE "${dest}")
    file(RENAME "${root}" "${dest}")
    file(TOUCH "${dest}/.verified-${digest}")
endfunction()

# Pin the submodules to the gitlinks in each upstream release.
peer_source(libdatachannel libdatachannel paullouisageneau/libdatachannel refs/tags/v0.25.0
    319a49bce81255bbac4ee28d1e3a8e12b1466030705319de4a4ed566541dc34a)
peer_source(libjuice libdatachannel/deps/libjuice paullouisageneau/libjuice
    9924b454794e00237192c799b7d07d9c7b00af2e fae77ffe265e7d0634d70b19fe4d1b19de7268a2f89b48691a49768095f00338)
peer_source(libsrtp libdatachannel/deps/libsrtp cisco/libsrtp
    d33b8ffb1491a0b4b58a206889f09800cf7310ab bf507d546bb041288293fd626543f99dda02e44c80d6ab9acb5d3840838262cc)
peer_source(usrsctp libdatachannel/deps/usrsctp paullouisageneau/usrsctp
    6a768c4618ca2442cfda21064075f84ff94c1863 ffa7076ee8b93d10a7048af9a45be38bf45f3b05cecfa4334c087120898be1ed)
peer_source(plog libdatachannel/deps/plog SergiusTheBest/plog
    94899e0b926ac1b0f4750bfbd495167b4a6ae9ef 92a08bce559b5f28aa88d3fd9071567414b9f43a83fe2a05a6dd14f1da536072)
peer_source(mbedtls mbedtls Mbed-TLS/mbedtls refs/tags/mbedtls-3.6.8
    245c192db137c25224b02f72c06f77144d1f2f29823648a022e20fc159b45260)
peer_source(mbedtls-framework mbedtls/framework Mbed-TLS/mbedtls-framework
    ced31491c5ec907a6be533512f19dc1779230ac1 66c5bea27c94cb0e6838c741593e1832497f386b639d64f0a3c3dbf1d71f9055)
