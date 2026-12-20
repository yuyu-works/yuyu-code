#ifdef NDEBUG
#undef NDEBUG
#endif
#include "../../main/cpp/PeerIce.h"

#include <cassert>

int main()
{
    using yuyu::rd::PlainStun;
    assert(PlainStun("stun:discovery.example"));
    assert(PlainStun("stun:discovery.example:3478"));
    assert(PlainStun("stun:[2001:db8::42]:65535"));
    for (const char* url : {"turn:relay.example", "turns:relay.example", "stuns:secure.example",
            "STUN:host", "stun:host@other", "stun:user:pass@host", "stun:turn:host", "stun:",
            "stun:host:0", "stun:host:65536", "stun:host:1?transport=tcp", "stun:[::1]@host",
            "stun:host/path", "stun:host\n", "stun:host:42:43", "stun:host..test", "host:3478"}) {
        assert(!PlainStun(url));
    }
}
