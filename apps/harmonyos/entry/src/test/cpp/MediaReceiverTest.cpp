#ifdef NDEBUG
#undef NDEBUG
#endif
#include "../../main/cpp/MediaReceiver.h"
#include "../../main/cpp/MediaQueue.h"
#include "../../main/cpp/VideoDecoderQueue.h"

#include <cassert>
#include <cstring>
#include <limits>
#include <utility>

namespace {

using namespace yuyu::rd;
using Bytes = std::vector<uint8_t>;

void Put(Bytes& out, size_t pos, uint32_t value)
{
    for (int i = 3; i >= 0; --i) {
        out[pos + i] = static_cast<uint8_t>(value);
        value >>= 8;
    }
}

void Time(Bytes& out, size_t pos, double value)
{
    uint64_t bits;
    std::memcpy(&bits, &value, sizeof(bits));
    for (int i = 7; i >= 0; --i) {
        out[pos + i] = static_cast<uint8_t>(bits);
        bits >>= 8;
    }
}

Bytes Picture(uint8_t kind, size_t length = 31)
{
    Bytes bytes(length);
    bytes[0] = 1;
    bytes[1] = kind;
    bytes[2] = 2;
    Put(bytes, 16, (640u << 16) + 480);
    Put(bytes, 20, length - 24);
    for (size_t i = 24; i < length; ++i) bytes[i] = static_cast<uint8_t>(i * 13);
    return bytes;
}

// Generate parity independently, using polynomial multiplication without lookup tables.
uint8_t Multiply(uint8_t a, uint8_t b)
{
    uint8_t result = 0;
    while (b) {
        if (b & 1) result ^= a;
        a = static_cast<uint8_t>((a << 1) ^ ((a & 128) ? 0x11d : 0));
        b >>= 1;
    }
    return result;
}

Bytes Shard(const Bytes& bytes, uint32_t id, uint32_t seq, size_t index = 0, size_t parity = 0,
            size_t block = 0)
{
    size_t count = (bytes.size() + 1059) / 1060;
    size_t size = (bytes.size() + count - 1) / count;
    size_t blocks = (count + 47) / 48;
    size_t start = count * block / blocks;
    size_t data = count * (block + 1) / blocks - start;
    Bytes packet(40 + size);
    packet[0] = 1;
    packet[1] = bytes[1] == 3 ? 0 : 1;
    packet[2] = block;
    packet[3] = blocks;
    packet[4] = data;
    packet[5] = parity;
    packet[6] = index;
    Put(packet, 8, seq);
    Put(packet, 12, id);
    Put(packet, 16, bytes.size());
    Time(packet, 20, 49.5);
    Time(packet, 28, 50);
    for (size_t i = 0; i < data; ++i) {
        if (index < data && i != index) continue;
        uint8_t factor = 1;
        if (index >= data) {
            for (int power = 0; power < 254; ++power) factor = Multiply(factor, index ^ i);
        }
        size_t offset = (start + i) * size;
        for (size_t j = 0; j < size && offset + j < bytes.size(); ++j) {
            packet[40 + j] ^= Multiply(factor, bytes[offset + j]);
        }
    }
    return packet;
}

struct Capture {
    std::vector<Bytes> reports;
    std::vector<Bytes> pictures;
    MediaReceiver rx{[this](Bytes p) { reports.push_back(std::move(p)); },
                     [this](Bytes p) { pictures.push_back(std::move(p)); }};

    void Feed(const Bytes& packet, double now)
    {
        rx.Receive(packet.data(), packet.size(), now);
    }
};

void TestFeedback()
{
    Capture c;
    auto key = Picture(2);
    auto shard = Shard(key, 1, 0);
    c.Feed(shard, 5.25);
    c.Feed(shard, 6);
    assert(c.rx.LastReceived() == 5.25 && !c.rx.WaitingSince());
    assert(c.pictures == std::vector<Bytes>{key});
    c.rx.Tick(6.75);
    Bytes expected(82);
    expected[0] = 2;
    expected[1] = 6;
    expected[2] = 1;
    expected[7] = 2;
    expected[11] = 1;
    Time(expected, 16, 50);
    Time(expected, 24, -44.75);
    expected[35] = 1;
    Time(expected, 40, 5.25);
    Time(expected, 48, 5.25);
    Time(expected, 56, 50);
    Time(expected, 64, 50);
    Time(expected, 72, -44.75);
    assert(c.reports == std::vector<Bytes>{expected});
    c.rx.Tick(46);
    assert(c.reports.size() == 1);
    c.rx.Tick(46.75);
    assert(c.reports.size() == 2 && c.reports.back()[1] == 0 && c.reports.back()[11] == 2);
    c.rx.Tick(546, true);
    assert(c.reports.size() == 2);
    c.rx.Tick(546.75, true);
    assert(c.reports.size() == 3);
}

void TestRejectBadPackets()
{
    Capture c;
    auto valid = Shard(Picture(2), 1, 1);
    assert(MediaReceiver::ValidShard(valid.data(), valid.size()));
    for (size_t n = 0; n < valid.size(); ++n) c.rx.Receive(valid.data(), n, 0);
    for (auto offset : {0, 1, 2, 3, 4, 5, 6, 7, 16, 19, 36}) {
        Bytes bad = valid;
        bad[offset] = 255;
        c.Feed(bad, 1);
    }
    Time(valid, 28, 48);
    c.Feed(valid, 2);
    Time(valid, 28, std::numeric_limits<double>::quiet_NaN());
    c.Feed(valid, 3);
    c.Feed({3, 0, 0, 0}, 4);
    assert(!c.rx.LastReceived() && !c.rx.WaitingSince() && c.pictures.empty());
}

void TestConfigAndCorruptPictures()
{
    auto key = Picture(2);
    auto config = Picture(1);
    auto pair = config;
    pair.insert(pair.end(), key.begin(), key.end());
    assert(MediaReceiver::PictureKey(pair.data(), pair.size()) == true);
    Capture c;
    c.Feed(Shard(pair, 1, 1), 1);
    assert(c.pictures == std::vector<Bytes>{pair});
    for (size_t offset : {0u, 2u, 8u, 16u, 18u, 23u, 32u}) {
        auto bad = pair;
        bad[offset] ^= 0x80;
        assert(!MediaReceiver::PictureKey(bad.data(), bad.size()));
    }
    pair[config.size() + 1] = 3;
    assert(!MediaReceiver::PictureKey(pair.data(), pair.size()));
    assert(!MediaReceiver::PictureKey(config.data(), config.size()));
    auto wrong = Shard(Picture(3), 2, 2);
    wrong[1] = 1;
    c.Feed(wrong, 2);
    c.rx.Tick(2);
    assert(c.pictures.size() == 1 && (c.reports.back()[1] & 1) && c.reports.back()[15] == 2);
    c.Feed(Shard(Picture(3), 3, 3), 3);
    c.Feed(Shard(Picture(16), 4, 4), 4);
    assert(c.pictures.size() == 1 && c.rx.WaitingSince() == 2);
    c.Feed(Shard(key, 5, 5), 5);
    assert(c.pictures.size() == 2 && c.pictures.back() == key && !c.rx.WaitingSince());
}

void TestParity()
{
    // All 20 subsets of three distinct shards. Padding must not reach the decoder.
    auto key = Picture(2, 2401);
    for (int i = 0; i < 4; ++i) {
        for (int j = i + 1; j < 5; ++j) {
            for (int k = j + 1; k < 6; ++k) {
                Capture c;
                c.Feed(Shard(key, 1, 1, k, 3), 1);
                c.Feed(Shard(key, 1, 2, i, 3), 2);
                c.Feed(Shard(key, 1, 3, i, 3), 3);
                assert(c.pictures.empty());
                c.Feed(Shard(key, 1, 4, j, 3), 4);
                assert(c.pictures == std::vector<Bytes>{key});
            }
        }
    }
}

void TestBlocks()
{
    auto key = Picture(2, 51001); // 49 data shards, split 24 and 25.
    Capture c;
    for (int i = 0; i < 25; ++i) c.Feed(Shard(key, 1, i, i, 0, 1), i);
    c.rx.Tick(25);
    const auto& report = c.reports.back();
    assert(report[3] == 1 && report[85] == 1 && report[86] == 0 && report[87] == 255);
    for (int i = 1; i <= 24; ++i) c.Feed(Shard(key, 1, i + 25, i, 1, 0), 25 + i);
    assert(c.pictures == std::vector<Bytes>{key});
}

void TestRepairRequests()
{
    auto key = Picture(2, 3001);
    Capture c;
    auto packet = Shard(key, 1, 1, 1, 2);
    packet[37] = 30;
    c.Feed(packet, 0);
    c.rx.Tick(20);
    assert(c.reports.back()[3] == 0);
    c.rx.Tick(21);
    assert(c.reports.back()[3] == 2 && c.reports.back()[87] == 0 && c.reports.back()[93] == 2);
    c.rx.Tick(22);
    assert(c.reports.back()[3] == 2 && c.reports.size() == 3);
    c.rx.Tick(76);
    assert(c.reports.back()[3] == 0);
    c.rx.Tick(77);
    assert(c.reports.back()[3] == 3 && c.reports.back()[99] == 3);
    for (auto i : {0, 2}) {
        auto repair = Shard(key, 1, i + 2, i, 2);
        repair[1] |= 2;
        c.Feed(repair, 80 + i);
    }
    assert(c.pictures == std::vector<Bytes>{key});
    // Trailing parity counts as received, repaired originals still count as lost.
    c.Feed(Shard(key, 1, 5, 3, 2), 84);
    c.Feed(Shard(Picture(3), 2, 6), 85);
    c.rx.Tick(86);
    assert(c.reports.back()[4] == 1 && c.reports.back().back() == 3);
}

void TestOrderAndTimeout()
{
    Capture c;
    c.Feed({3, 0, 0, 0, 1}, 1);
    c.rx.Tick(2);
    assert(c.reports.back()[3] == 1 && c.reports.back()[35] == 1 && c.reports.back()[36] == 255);
    auto delta = Picture(3);
    c.Feed(Shard(delta, 2, 1), 3);
    assert(c.pictures.empty() && c.rx.WaitingSince() == 1);
    auto key = Picture(2);
    c.Feed(Shard(key, 1, 2), 4);
    assert((c.pictures == std::vector<Bytes>{key, delta}) && !c.rx.WaitingSince());
    c.Feed({3, 0, 0, 0, 3}, 5);
    c.rx.Tick(5);
    c.rx.Tick(606);
    assert((c.reports.back()[1] & 1) && c.reports.back()[15] == 3);
    c.Feed({3, 0, 0, 0, 4}, 1500);
    assert(c.rx.LastReceived() == 1500 && c.rx.WaitingSince() == 5);
    c.Feed(Shard(Picture(2, 1200), 5, 3), 1501);
    c.Feed(Shard(key, 6, 4), 1502);
    assert(c.pictures.size() == 3 && !c.rx.WaitingSince());
}

void TestBoundsAndSerials()
{
    Capture c;
    c.Feed({3, 0, 0, 0, 65}, 0);
    c.rx.Tick(0);
    assert(c.reports.back()[1] == 1 && c.reports.back()[15] == 65);
    uint32_t seq = 0xfffffffe;
    for (uint16_t segment : {65535, 1, 0, 2, 3}) {
        auto packet = Shard(Picture(2), 66, seq++);
        packet[38] = segment >> 8;
        packet[39] = static_cast<uint8_t>(segment);
        c.Feed(packet, 20);
    }
    c.rx.Tick(40);
    const auto& report = c.reports.back();
    assert(report[2] == 4 && c.pictures.size() == 1);
    for (size_t i = 0; i < 4; ++i) assert(report[33 + 50 * i] == i);
    Capture wrap;
    uint32_t id = 1;
    for (uint32_t next : {0x7fffffffu, 0xfffffffeu, 0xffffffffu, 0u}) {
        wrap.Feed(Shard(Picture(2), next, id++), 21);
    }
    assert(wrap.pictures.size() == 4 && !wrap.rx.WaitingSince());
}

void TestReorderedSegments()
{
    Capture c;
    uint32_t seq = 0;
    for (uint16_t segment : {0, 32767, 65534, 8, 7}) {
        auto packet = Shard(Picture(2), 1, seq++);
        packet[38] = segment >> 8;
        packet[39] = static_cast<uint8_t>(segment);
        c.Feed(packet, seq);
    }
    c.rx.Tick(6);
    // Sort by age relative to the most recent segment before evicting the oldest.
    const auto& report = c.reports.back();
    assert(report[2] == 4 && report[32] == 255 && report[33] == 254);
    assert(report[83] == 0 && report[133] == 7 && report[183] == 8);
}

void TestKeyProgress()
{
    Capture c;
    auto key = Picture(2, 3000);
    c.Feed(Shard(key, 1, 1), 0);
    c.Feed(Shard(Picture(3), 66, 2), 5);
    c.Feed(Shard(key, 1, 3, 1), 500);
    c.rx.Tick(700);
    assert(!(c.reports.back()[1] & 1));
    auto conflict = Shard(key, 1, 4, 2);
    Time(conflict, 20, 49);
    c.Feed(conflict, 900);
    c.Feed(Shard(key, 1, 5), 1100);
    c.rx.Tick(1101);
    assert(c.pictures.empty() && c.rx.WaitingSince() == 0 && c.rx.LastReceived() == 1100);
    assert((c.reports.back()[1] & 1) && c.reports.back()[15] == 1);
}

void TestRepairBurst()
{
    MediaQueue dispatch;
    int wakes = 0;
    MediaReceiver receiver([](Bytes) {}, [&](Bytes picture) {
        assert(dispatch.Post({"picture", 1, {}, {}, std::move(picture)}, [&] {
            ++wakes;
            return MediaQueue::Wake::Scheduled;
        }));
    });
    auto feed = [&](uint32_t id, double now) {
        auto picture = Picture(id == 1 ? 2 : 3);
        Put(picture, 4, id);
        auto shard = Shard(picture, id, id);
        if (id == 1) shard[1] |= 2;
        receiver.Receive(shard.data(), shard.size(), now);
    };
    for (uint32_t id = 2; id <= 41; ++id) feed(id, id);
    receiver.Tick(42);
    assert(wakes == 0);
    feed(1, 200);
    assert(wakes == 41 && !dispatch.Failed());
    VideoDecoderQueue decoder;
    DecoderStatus status;
    for (uint32_t id = 1; id <= 41; ++id) {
        MediaQueue::Event event;
        assert(dispatch.Take(event) && event.type == "picture" && event.data[7] == id);
        assert(decoder.Submit({static_cast<FrameKind>(event.data[1]), 640, 480, id,
            {event.data.begin() + 24, event.data.end()}, id}, status) == SubmitResult::Accepted);
    }
    for (uint32_t id = 1; id <= 41; ++id) {
        assert(decoder.Take().sampleSeq == id);
        decoder.Complete(1);
    }
    assert(decoder.Empty() && !status.needsKeyframe);
}

} // namespace

int main()
{
    TestFeedback();
    TestRejectBadPackets();
    TestConfigAndCorruptPictures();
    TestParity();
    TestBlocks();
    TestRepairRequests();
    TestOrderAndTimeout();
    TestBoundsAndSerials();
    TestReorderedSegments();
    TestKeyProgress();
    TestRepairBurst();
}
