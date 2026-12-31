# libSRTP requests the legacy package variables even for in-tree builds.
# Resolve them to the same pinned Mbed TLS build used by libdatachannel.
set(MBEDTLS_INCLUDE_DIRS "${peer_sources}/mbedtls/include")
set(MBEDTLS_LIBRARIES MbedTLS::MbedTLS)
set(MbedTLS_FOUND TRUE)
