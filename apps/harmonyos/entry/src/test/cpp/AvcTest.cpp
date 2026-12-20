#ifdef NDEBUG
#undef NDEBUG
#endif
#include "../../main/cpp/Avc.h"

#include <cassert>

namespace {

using namespace yuyu::rd;
using Bytes = std::vector<uint8_t>;
constexpr uint8_t kWidths[] = {1, 2, 4};

void TestConfig()
{
    Bytes record = {1, 0x42, 0xe0, 0x1e, 0xff, 0xe2, 0, 2, 0x67, 1, 0, 2, 0x67, 2,
                    2, 0, 2, 0x68, 3, 0, 2, 0x68, 4};
    const Bytes expected = {0, 0, 0, 1, 0x67, 1, 0, 0, 0, 1, 0x67, 2,
                            0, 0, 0, 1, 0x68, 3, 0, 0, 0, 1, 0x68, 4};
    AvcConfig config;
    for (uint8_t width : kWidths) {
        record[4] = static_cast<uint8_t>(0xfc | (width - 1));
        assert(ParseAvcConfig(record, config));
        assert(config.lengthSize == width && config.annexB == expected);
    }

    for (size_t i = 0; i < record.size(); ++i) {
        assert(!ParseAvcConfig(Bytes(record.data(), record.data() + i), config));
    }
    const uint8_t invalid[][2] = {{0, 0}, {4, 0xfe}, {5, 0xe0}, {7, 0}, {8, 0x68},
                                  {12, 0xe7}, {14, 0}, {15, 0xff}, {21, 0x67}};
    for (const auto& change : invalid) {
        Bytes bad = record;
        bad[change[0]] = change[1];
        assert(!ParseAvcConfig(bad, config));
    }
    assert(config.lengthSize == 4 && config.annexB == expected);

    record[1] = 100;
    record.insert(record.end(), {0xfd, 0xf8, 0xf8, 0});
    assert(ParseAvcConfig(record, config) && config.annexB == expected);
    record.back() = 1;
    assert(!ParseAvcConfig(record, config));
    record.insert(record.end(), {0, 2, 0x6d, 5});
    assert(ParseAvcConfig(record, config));
    Bytes extended = expected;
    extended.insert(extended.end(), {0, 0, 0, 1, 0x6d, 5});
    assert(config.annexB == extended);
    record.push_back(0);
    assert(!ParseAvcConfig(record, config));
}

void TestAccessUnits()
{
    const Bytes expected = {0, 0, 0, 1, 0x65, 1, 0, 0, 0, 1, 0x41, 2, 3};
    const Bytes intact(expected.size(), 0xaa);
    for (uint8_t width : kWidths) {
        Bytes packet(width - 1, 0);
        packet.insert(packet.end(), {2, 0x65, 1});
        packet.insert(packet.end(), width - 1, 0);
        packet.insert(packet.end(), {3, 0x41, 2, 3});
        Bytes dst = intact;
        assert(WriteAnnexB(packet, width, dst.data(), dst.size()) == expected.size());
        assert(dst == expected);
        dst = intact;
        assert(WriteAnnexB(packet, width, dst.data(), dst.size() - 1) == 0);
        packet.pop_back();
        assert(WriteAnnexB(packet, width, dst.data(), dst.size()) == 0);
        assert(dst == intact);
    }
    Bytes dst = intact;
    assert(WriteAnnexB({1, 0x65}, 1, nullptr, dst.size()) == 0);
    constexpr uint8_t invalidWidths[] = {0, 3, 5};
    for (uint8_t width : invalidWidths) {
        Bytes packet(width, 0);
        if (width) {
            packet.back() = 1;
        }
        packet.push_back(0x65);
        assert(WriteAnnexB(packet, width, dst.data(), dst.size()) == 0);
    }
    const Bytes invalid[] = {{}, {0, 0, 0, 0}, {0xff, 0xff, 0xff, 0xff}, {0, 0, 0, 1, 0xe5},
                             {0, 0, 0, 1, 0x65, 0}, {0, 0, 0, 1, 0x65, 0, 0, 0, 0}};
    for (const auto& packet : invalid) {
        assert(WriteAnnexB(packet, 4, dst.data(), dst.size()) == 0);
    }
    assert(dst == intact);
}

void TestLimits()
{
    constexpr size_t limit = 4 * 1024 * 1024;
    Bytes dst(limit + 64, 0xaa);
    Bytes packet = {0, 0x3f, 0xff, 0xfc, 0x65};
    packet.resize(limit, 1);
    assert(WriteAnnexB(packet, 4, dst.data(), dst.size()) == limit);
    assert(dst[3] == 1 && dst[4] == 0x65 && dst[limit - 1] == 1 && dst[limit] == 0xaa);
    packet[3]++;
    packet.push_back(1);
    assert(WriteAnnexB(packet, 4, dst.data(), dst.size()) == 0);

    // Lengths fit on the wire, but the extra start-code bytes exceed the output limit.
    packet.clear();
    for (int i = 0; i < 64; ++i) {
        packet.insert(packet.end(), {0xff, 0xfd, 0x41});
        packet.insert(packet.end(), 65532, 1);
    }
    assert(packet.size() == limit - 64);
    assert(WriteAnnexB(packet, 2, dst.data(), dst.size()) == 0);
}

void TestTimestamps()
{
    assert(NextPts(0, 0) == 16667);
    assert(NextPts(123, -1) == 16790);
    assert(NextPts(123, 234) == 234);
    assert(NextPts(123, 123) == 124);
    assert(NextPts(123, 12) == 124);
    assert(NextPts(INT64_MAX - 10, 0) == INT64_MAX);
    assert(NextPts(INT64_MAX, 1) == INT64_MAX);
}

} // namespace

int main()
{
    TestConfig();
    TestAccessUnits();
    TestLimits();
    TestTimestamps();
}
