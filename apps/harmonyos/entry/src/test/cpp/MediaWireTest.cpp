// Compile the private wire helpers into this test alone. They do not need to
// become part of the native interface or cross the ArkTS boundary.
#if defined(__GNUC__) && !defined(__clang__)
#pragma GCC diagnostic push
#pragma GCC diagnostic ignored "-Wsubobject-linkage"
#endif
#include "../../main/cpp/MediaReceiver.cpp"
#if defined(__GNUC__) && !defined(__clang__)
#pragma GCC diagnostic pop
#endif
#include "../../main/cpp/MediaRtp.h"

#include <iomanip>
#include <iostream>
#include <string>

namespace {
using namespace yuyu::rd;

Bytes Read()
{
    size_t size;
    std::cin >> size;
    Bytes data(size);
    for (auto& b : data) {
        unsigned byte;
        std::cin >> byte;
        b = static_cast<uint8_t>(byte);
    }
    return data;
}

void Write(const Bytes& bytes)
{
    constexpr char digits[] = "0123456789abcdef";
    for (uint8_t b : bytes) std::cout << digits[b >> 4] << digits[b & 15];
}

void ShardFields(const Bytes& bytes)
{
    auto s = DecodeShard(bytes.data(), bytes.size());
    if (!s) return;
    std::cout << s->frame << ' ' << s->bytes << ' ' << s->key << ' ' << s->captured << ' '
              << +s->blocks << ' ' << +s->block << ' ' << +s->data << ' ' << +s->parity << ' '
              << +s->index << ' ' << s->sequence << ' ' << s->segment << ' ' << s->resent << ' '
              << s->sent << ' ' << s->rtt << ' ';
    Write({s->payload, s->payload + s->size});
}

void Repair()
{
    int count, width, available;
    std::cin >> count >> width >> available;
    Group group;
    group.data = static_cast<uint8_t>(count);
    Bytes frame(count * width);
    for (int i = 0; i < available; ++i) {
        int index;
        std::cin >> index;
        auto bytes = Read();
        group.received.set(index);
        if (index < count) std::copy(bytes.begin(), bytes.end(), frame.begin() + index * width);
        else group.rows.push_back({static_cast<uint8_t>(index), std::move(bytes), {}});
    }
    if (group.received.count() < group.data) return;
    group.Repair(frame.data(), width);
    Write(frame);
}

// Recreate the full and empty reports in the shared vectors, including
// rollover. The viewer writes feedback and never decodes it.
void Feedback(bool full)
{
    Accounting a;
    a.sequence = full ? UINT32_MAX - 1 : UINT32_MAX;
    if (!full) return Write(a.Report(0, {}, {}));
    Shard shard{};
    shard.segment = UINT16_MAX;
    shard.sent = 18.5;
    shard.frame = UINT32_MAX;
    shard.data = 2;
    a.Record(shard, 1);
    shard.sequence++;
    shard.sent = 26.5;
    shard.size = 65;
    ++shard.frame;
    a.Record(shard, 9);
    a.sent = 321.25;
    Write(a.Report(23, 0, {{UINT32_MAX, 0, 2}, {0, 255, 0}, {1, 1, 255}}));
}
} // namespace

int main()
{
    std::cout << std::setprecision(17);
    std::string kind;
    while (std::cin >> kind) {
        if (kind == "parity") Repair();
        else if (kind == "full" || kind == "empty") Feedback(kind == "full");
        else {
            auto bytes = Read();
            if (kind == "shard") ShardFields(bytes);
            else if (kind == "side") Write(MediaRtp::EncodeSide(std::move(bytes)));
            else if (kind == "ping") {
                if (auto frame = DecodePing(bytes.data(), bytes.size())) std::cout << *frame;
            } else if (kind == "picture") {
                if (auto key = MediaReceiver::PictureKey(bytes.data(), bytes.size())) std::cout << *key;
            } else if (kind == "invalid") {
                MediaReceiver receiver([](Bytes) {}, [](Bytes) {});
                receiver.Receive(bytes.data(), bytes.size(), 1);
                if (receiver.LastReceived()) return 1;
            } else return 1;
        }
        std::cout << '\n';
    }
    return std::cin.eof() ? 0 : 1;
}
