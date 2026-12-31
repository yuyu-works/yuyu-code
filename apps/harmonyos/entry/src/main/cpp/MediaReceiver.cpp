#include "MediaReceiver.h"

#include <algorithm>
#include <array>
#include <bitset>
#include <cmath>
#include <cstring>
#include <limits>
#include <list>
#include <map>
#include <utility>

namespace yuyu::rd {
namespace {

// Wire format and limits from src/remote-host/rd-media.
using Bytes = std::vector<uint8_t>;
constexpr size_t kHeader = 40;
constexpr size_t kPayload = 1100 - kHeader;
constexpr size_t kVideoHeader = 24;
constexpr size_t kMaxFrame = kVideoHeader + 4194304;
constexpr size_t kBlock = 48;
constexpr size_t kMaxParity = 127;
constexpr uint16_t kMaxRtt = 10000;
constexpr size_t kMaxPackets = 8192;
constexpr size_t kMaxSamples = 4;
constexpr size_t kMaxLosses = 40;
constexpr size_t kMaxRequests = 96;
constexpr uint8_t kWhole = 255;
constexpr uint32_t kWindow = 64;
constexpr size_t kMaxGroups = 192;
constexpr double kNever = -std::numeric_limits<double>::infinity();

bool Newer(uint32_t a, uint32_t b)
{
    return a != b && a - b < 0x80000000u;
}

uint16_t Read16(const uint8_t* p)
{
    return (p[0] << 8) | p[1];
}

uint32_t Read32(const uint8_t* p)
{
    return (uint32_t(Read16(p)) << 16) | Read16(p + 2);
}

double ReadTime(const uint8_t* p)
{
    uint64_t bits = (uint64_t(Read32(p)) << 32) | Read32(p + 4);
    double value;
    static_assert(sizeof(value) == sizeof(bits));
    std::memcpy(&value, &bits, sizeof(value));
    return value;
}

void Write16(uint8_t* p, uint16_t value)
{
    p[0] = static_cast<uint8_t>(value >> 8);
    p[1] = static_cast<uint8_t>(value);
}

void Write32(uint8_t* p, uint32_t value)
{
    Write16(p, static_cast<uint16_t>(value >> 16));
    Write16(p + 2, static_cast<uint16_t>(value));
}

void WriteTime(uint8_t* p, double value)
{
    uint64_t bits;
    std::memcpy(&bits, &value, sizeof(bits));
    Write32(p, static_cast<uint32_t>(bits >> 32));
    Write32(p + 4, static_cast<uint32_t>(bits));
}

struct Shard {
    uint32_t sequence, frame, bytes;
    double captured, sent;
    uint16_t rtt, segment;
    bool key, resent;
    uint8_t block, blocks, data, parity, index;
    size_t count, start, size;
    const uint8_t* payload;
};

std::optional<Shard> DecodeShard(const uint8_t* p, size_t length)
{
    if (!p || length <= kHeader || length > kHeader + kPayload || p[0] != 1 || p[1] > 3 || p[7]) {
        return std::nullopt;
    }
    const uint8_t block = p[2], blocks = p[3], data = p[4], parity = p[5], index = p[6];
    if (block >= blocks || parity > kMaxParity || index >= data + parity) return std::nullopt;
    const uint32_t bytes = Read32(p + 16);
    if (bytes < kVideoHeader || bytes > kMaxFrame) return std::nullopt;
    const size_t count = (bytes + kPayload - 1) / kPayload;
    const size_t size = (bytes + count - 1) / count;
    if (blocks != (count + kBlock - 1) / kBlock || length != kHeader + size) return std::nullopt;
    const size_t start = count * block / blocks;
    if (data != count * (block + 1) / blocks - start) return std::nullopt;
    const double captured = ReadTime(p + 20), sent = ReadTime(p + 28);
    const uint16_t rtt = Read16(p + 36);
    if (!(captured >= 0 && sent >= captured && sent <= 9007199254740991.0) || rtt > kMaxRtt) {
        return std::nullopt;
    }
    return Shard{Read32(p + 8), Read32(p + 12), bytes, captured, sent, rtt, Read16(p + 38),
                 (p[1] & 1) != 0, (p[1] & 2) != 0, block, blocks, data, parity, index,
                 count, start, size, p + kHeader};
}

std::optional<uint32_t> DecodePing(const uint8_t* bytes, size_t length)
{
    if (!bytes || length != 5 || bytes[0] != 3) return std::nullopt;
    return Read32(bytes + 1);
}

bool ValidVideo(const uint8_t* p, size_t length)
{
    return length >= kVideoHeader && length <= kMaxFrame && p[0] == 1 && p[2] <= 15 &&
           Read32(p + 8) <= 0x1fffff && Read32(p + 20) == length - kVideoHeader;
}

// Reed-Solomon recovery over GF(256), with the same systematic Cauchy
// matrix as parity.ts. Construct the byte tables only on the first loss.
struct Field {
    uint8_t inverse[256]{};
    uint8_t product[256][256]{};

    Field()
    {
        uint8_t exp[510]{}, log[256]{};
        for (int i = 0, x = 1; i < 255; ++i) {
            exp[i] = exp[i + 255] = static_cast<uint8_t>(x);
            log[x] = static_cast<uint8_t>(i);
            x = (x << 1) ^ ((x & 128) ? 0x11d : 0);
        }
        for (int a = 1; a < 256; ++a) {
            inverse[a] = exp[255 - log[a]];
            for (int b = 1; b < 256; ++b) product[a][b] = exp[log[a] + log[b]];
        }
    }

    void Add(Bytes& out, const uint8_t* data, uint8_t factor) const
    {
        const auto& table = product[factor];
        for (size_t i = 0; i < out.size(); ++i) out[i] ^= table[data[i]];
    }
};

struct Row {
    uint8_t index;
    Bytes payload;
    Bytes coefficients;
};

struct Coordinate {
    uint32_t frame;
    uint8_t block, value;
};

using Coordinates = std::vector<Coordinate>;
using Indices = std::bitset<kBlock + kMaxParity>;

struct Group {
    uint8_t data = 0, parity = 0;
    Indices received;
    std::vector<Row> rows;
    std::map<uint8_t, double> asked;
    bool retried = false;
    bool done = false;

    void Repair(uint8_t* base, size_t size)
    {
        if (rows.empty()) return;
        static const Field field;
        // Exactly data distinct shards have arrived. Each received parity
        // shard supplies one equation for one missing original.
        Bytes missing;
        for (uint8_t i = 0; i < data; ++i) {
            if (!received[i]) missing.push_back(i);
        }
        for (auto& row : rows) {
            for (uint8_t i = 0; i < data; ++i) {
                const auto factor = field.inverse[row.index ^ i];
                if (received[i]) field.Add(row.payload, base + size * i, factor);
                else row.coefficients.push_back(factor);
            }
        }
        // Every square submatrix is invertible, including each leading minor.
        for (size_t i = 0; i < rows.size(); ++i) {
            auto& pivot = rows[i];
            const auto& scale = field.product[field.inverse[pivot.coefficients[i]]];
            for (auto& x : pivot.coefficients) x = scale[x];
            for (auto& x : pivot.payload) x = scale[x];
            for (auto& row : rows) {
                if (&row == &pivot) continue;
                const auto factor = row.coefficients[i];
                field.Add(row.coefficients, pivot.coefficients.data(), factor);
                field.Add(row.payload, pivot.payload.data(), factor);
            }
        }
        for (size_t i = 0; i < rows.size(); ++i) {
            std::memcpy(base + size * missing[i], rows[i].payload.data(), size);
        }
        rows.clear();
    }

    void Request(uint32_t frame, uint8_t block, double now, double retry, Coordinates& out)
    {
        for (auto it = asked.begin(); it != asked.end();) {
            if (received[it->first] || now - it->second > retry) it = asked.erase(it);
            else ++it;
        }
        size_t have = received.count() + asked.size();
        if (have >= data) return;
        size_t need = data - have;
        need += retried ? (need * 3 + 9) / 10 : need * 15 / 100;
        retried = true;
        for (uint8_t i = 0; i < data + parity && need && out.size() < kMaxRequests; ++i) {
            if (received[i] || asked.count(i)) continue;
            out.push_back({frame, block, i});
            asked.emplace(i, now);
            --need;
        }
    }
};

struct Pending {
    double progress;
    double asked = kNever;
};

struct Frame : Pending {
    bool key;
    double captured;
    uint32_t bytes;
    size_t left;
    std::vector<Group> groups;
    Bytes picture;

    Frame(const Shard& s, double now)
        : Pending{now}, key(s.key), captured(s.captured), bytes(s.bytes), left(s.blocks),
          groups(s.blocks), picture(s.count * s.size) {}

    bool Add(const Shard& s, double now)
    {
        if (!left || key != s.key || bytes != s.bytes || captured != s.captured) return false;
        auto& group = groups[s.block];
        if (!group.data) {
            group.data = s.data;
            group.parity = s.parity;
        }
        if (group.done || group.parity != s.parity || group.received[s.index]) return false;
        progress = now;
        group.received.set(s.index);
        // Original shards go straight to their final offset. Only the last
        // shard has padding, which is trimmed before transferring ownership.
        auto* base = picture.data() + s.start * s.size;
        if (s.index < s.data) std::memcpy(base + s.size * s.index, s.payload, s.size);
        else group.rows.push_back({s.index, Bytes(s.payload, s.payload + s.size), {}});
        if (group.received.count() < group.data) return false;
        group.Repair(base, s.size);
        group.done = true;
        if (--left) return false;
        picture.resize(bytes);
        return true;
    }
};

// The low quintile suppresses transient queuing. Keep the result for a
// segment until another arrival changes the sample.
struct Delays {
    std::vector<double> values;
    std::optional<double> low;

    void Add(double value)
    {
        if (values.size() == kMaxPackets) return;
        values.push_back(value);
        low.reset();
    }

    double Low()
    {
        if (!low) {
            auto at = values.begin() + values.size() / 5;
            std::nth_element(values.begin(), at, values.end());
            low = *at;
        }
        return *low;
    }
};

struct Sample {
    uint16_t segment;
    uint32_t bytes = 0;
    double first, last, firstSent, lastSent, idle = 0;
    Delays delays;

    Sample(const Shard& s, double now)
        : segment(s.segment), first(now), last(now), firstSent(s.sent), lastSent(s.sent) {}

    void Add(const Shard& s, double now)
    {
        if (delays.values.size() == kMaxPackets) return;
        // Serialization of the first shard precedes the first arrival.
        if (!delays.values.empty()) {
            bytes += kHeader + s.size;
            idle = std::max(idle, now - last);
        }
        last = now;
        lastSent = s.sent;
        delays.Add(now - s.sent);
    }

    void Write(uint8_t* p)
    {
        Write16(p, segment);
        Write16(p + 2, static_cast<uint16_t>(delays.values.size()));
        Write32(p + 4, bytes);
        WriteTime(p + 8, first);
        WriteTime(p + 16, last);
        WriteTime(p + 24, firstSent);
        WriteTime(p + 32, lastSent);
        WriteTime(p + 40, delays.Low());
        Write16(p + 48, static_cast<uint16_t>(std::min(65535.0, std::round(idle))));
    }
};

struct Arrival {
    uint32_t frame;
    uint8_t block;
    int total;
    Indices indices;
};

struct Accounting {
    std::array<std::optional<uint32_t>, kMaxPackets> sequences{};
    std::list<Sample> samples;
    std::list<Arrival> arrivals;
    Delays delays;
    std::optional<double> last;
    double sent = 0;
    uint32_t sequence = 0;

    bool Record(const Shard& s, double now)
    {
        auto& slot = sequences[s.sequence % kMaxPackets];
        if (slot == s.sequence) return false;
        slot = s.sequence;
        delays.Add(now - s.sent);
        last = now;
        sent = s.sent;
        auto sample = std::find_if(samples.begin(), samples.end(), [&](const auto& entry) {
            return entry.segment == s.segment;
        });
        if (sample == samples.end()) {
            uint16_t latest = samples.empty() ? s.segment : samples.back().segment;
            auto age = [latest](uint16_t segment) { return static_cast<uint16_t>(latest - segment); };
            uint16_t delta = age(s.segment);
            if (delta >= kMaxSamples && delta <= 0x8000) return true;
            sample = samples.emplace(sample, s, now);
            // A packet may be reordered across a segment boundary, including
            // across the 16-bit wrap. Keep samples oldest to newest.
            if (delta && delta < kMaxSamples) {
                samples.sort([&](const auto& a, const auto& b) {
                    return age(a.segment) > age(b.segment);
                });
            }
        }
        sample->Add(s, now);
        if (samples.size() > kMaxSamples) samples.pop_front();
        if (s.resent) return true;
        // Count original shards even after display, including late parity.
        auto group = std::find_if(arrivals.begin(), arrivals.end(), [&](const auto& entry) {
            return entry.frame == s.frame && entry.block == s.block;
        });
        if (group == arrivals.end()) {
            group = arrivals.insert(group, Arrival{s.frame, s.block, s.data + s.parity, {}});
            if (arrivals.size() > 256) arrivals.pop_front();
        }
        if (s.index < group->total) group->indices.set(s.index);
        return true;
    }

    Coordinates Losses()
    {
        Coordinates losses;
        if (arrivals.empty()) return losses;
        const auto& latest = arrivals.back();
        for (auto it = arrivals.begin(); it != arrivals.end() && losses.size() < kMaxLosses;) {
            if (Newer(latest.frame, it->frame) || (latest.frame == it->frame && latest.block > it->block)) {
                losses.push_back({it->frame, it->block, static_cast<uint8_t>(it->total - it->indices.count())});
                it = arrivals.erase(it);
            } else {
                ++it;
            }
        }
        return losses;
    }

    Bytes Report(double now, std::optional<uint32_t> key, const Coordinates& requests)
    {
        constexpr size_t kBase = 32, kSample = 50;
        auto losses = Losses();
        Bytes out(kBase + kSample * samples.size() + 6 * (requests.size() + losses.size()));
        auto* p = out.data();
        p[0] = 2;
        p[1] = key ? 1 : 0;
        p[2] = static_cast<uint8_t>(samples.size());
        p[3] = static_cast<uint8_t>(requests.size());
        p[4] = static_cast<uint8_t>(losses.size());
        Write32(p + 8, ++sequence);
        Write32(p + 12, key.value_or(0));
        if (last && now - *last <= kMaxRtt) {
            p[1] |= 2;
            Write16(p + 6, static_cast<uint16_t>(std::round(now - *last)));
            WriteTime(p + 16, sent);
        }
        if (!delays.values.empty()) {
            p[1] |= 4;
            WriteTime(p + 24, delays.Low());
            delays.values.clear();
        }
        last.reset();
        p += kBase;
        for (auto& sample : samples) {
            sample.Write(p);
            p += kSample;
        }
        auto append = [&](const Coordinates& entries) {
            for (const auto& entry : entries) {
                Write32(p, entry.frame);
                p[4] = entry.block;
                p[5] = entry.value;
                p += 6;
            }
        };
        append(requests);
        append(losses);
        return out;
    }
};

} // namespace

bool MediaReceiver::ValidShard(const uint8_t* bytes, size_t length)
{
    return DecodeShard(bytes, length).has_value();
}

std::optional<bool> MediaReceiver::PictureKey(const uint8_t* p, size_t length)
{
    if (!p || length < kVideoHeader) return std::nullopt;
    if (p[1] == 1) {
        const size_t payload = Read32(p + 20);
        if (payload > length - kVideoHeader) return std::nullopt;
        const size_t first = kVideoHeader + payload;
        const auto* frame = p + first;
        if (!ValidVideo(p, first) || !ValidVideo(frame, length - first) || frame[1] != 2 ||
            frame[2] != p[2] || (Read16(p + 16) && Read16(frame + 16) != Read16(p + 16)) ||
            (Read16(p + 18) && Read16(frame + 18) != Read16(p + 18))) {
            return std::nullopt;
        }
        return true;
    }
    if (!ValidVideo(p, length) || (p[1] != 2 && p[1] != 3)) return std::nullopt;
    return p[1] == 2;
}

struct MediaReceiver::State {
    Output send;
    Picture show;
    Accounting accounting;
    std::map<uint32_t, Frame> frames;
    std::map<uint32_t, Pending> gaps;
    size_t groups = 0;
    uint32_t next = 1, highest = 0;
    int lastBlock = -1;
    std::optional<uint32_t> needKey;
    double rtt = 100;
    Coordinates repeat;
    double lastReport = kNever;
    std::optional<double> heard, waiting;

    State(Output send, Picture show) : send(std::move(send)), show(std::move(show)) {}

    void Reset(uint32_t id)
    {
        frames.clear();
        gaps.clear();
        groups = 0;
        next = id;
        highest = next - 1;
        lastBlock = -1;
        needKey.reset();
        repeat.clear();
    }

    void Abandon(uint32_t id)
    {
        Reset(id + 1);
        needKey = id;
    }

    bool HasKey(uint32_t id) const
    {
        auto it = frames.find(id);
        return it != frames.end() && it->second.key;
    }

    // A ping can reveal a lost final picture even on an otherwise still desktop.
    void Expect(uint32_t id, double now)
    {
        heard = now;
        if (needKey || (id != next && !Newer(id, next))) return;
        if (!waiting) waiting = now;
        if (id - next >= kWindow) {
            Abandon(id);
        } else if (Newer(id, highest)) {
            highest = id;
            lastBlock = -1;
        }
    }

    void SkipToKey(uint32_t id)
    {
        next = id;
        needKey.reset();
        for (auto it = frames.begin(); it != frames.end();) {
            if (Newer(id, it->first)) {
                groups -= it->second.groups.size();
                it = frames.erase(it);
            } else {
                ++it;
            }
        }
        gaps.clear();
        repeat.clear();
    }

    void Flush(double now)
    {
        while (true) {
            auto it = frames.find(next);
            if (it == frames.end() || it->second.left) return;
            const double captured = it->second.captured;
            Bytes picture = std::move(it->second.picture);
            groups -= it->second.groups.size();
            frames.erase(it);
            if (!frames.empty() || Newer(highest, next)) waiting = now;
            else waiting.reset();
            ++next;
            show(std::move(picture), captured);
        }
    }

    void Receive(const Shard& s, double now)
    {
        if (!accounting.Record(s, now)) return;
        heard = now;
        if (s.rtt) rtt = s.rtt;
        const auto id = s.frame;
        if (id != next && !Newer(id, next)) return;
        if (!waiting) waiting = now;
        if (needKey && !s.key) return;
        if (needKey || id - next >= kWindow || (!frames.count(id) && groups + s.blocks > kMaxGroups)) {
            if (!s.key) {
                // Never evict a large in-flight key to make room for a delta.
                if (!HasKey(next)) Abandon(id);
                return;
            }
            Reset(id);
        }
        if (!s.resent && Newer(id, highest)) {
            highest = id;
            lastBlock = s.block;
        } else if (!s.resent && id == highest) {
            lastBlock = std::max(lastBlock, int(s.block));
        }
        auto [it, inserted] = frames.try_emplace(id, s, now);
        if (inserted) {
            gaps.erase(id);
            groups += s.blocks;
        }
        auto& frame = it->second;
        if (!frame.Add(s, now)) return;
        if (PictureKey(frame.picture.data(), frame.picture.size()) != frame.key) {
            Abandon(id);
            return;
        }
        if (frame.key && id != next) SkipToKey(id);
        Flush(now);
    }

    Coordinates Missing(double now)
    {
        Coordinates requests;
        const double timeout = std::max(600.0, 2.5 * rtt + 150);
        const double retry = rtt + 25;
        // The sender drops its old history when it starts sending a new key.
        uint32_t from = next;
        for (const auto& entry : frames) {
            if (entry.second.key && Newer(entry.first, from)) from = entry.first;
        }
        for (uint32_t offset = 0; offset < kWindow && requests.size() < kMaxRequests; ++offset) {
            const uint32_t id = from + offset;
            if (id != highest && !Newer(highest, id)) break;
            auto it = frames.find(id);
            Frame* frame = it == frames.end() ? nullptr : &it->second;
            if (frame && !frame->left) continue;
            Pending& status = frame ? static_cast<Pending&>(*frame)
                                    : gaps.try_emplace(id, Pending{now}).first->second;
            if (now - status.progress > timeout) {
                if (HasKey(from) && id != from) break;
                Abandon(id);
                return {};
            }
            if (!frame) {
                if (now - status.asked > retry) {
                    requests.push_back({id, kWhole, 0});
                    status.asked = now;
                }
                continue;
            }
            for (uint8_t b = 0; b < frame->groups.size() && requests.size() < kMaxRequests; ++b) {
                auto& group = frame->groups[b];
                if (group.done || (id == highest && b >= lastBlock && now - frame->progress <= 20)) continue;
                if (group.data) {
                    group.Request(id, b, now, retry, requests);
                } else if (now - frame->asked > retry) {
                    requests.push_back({id, b, kWhole});
                    frame->asked = now;
                }
            }
        }
        return requests;
    }

    void Tick(double now, bool hidden)
    {
        if (hidden && now - lastReport < 500) return;
        auto wanted = Missing(now);
        if (wanted.empty() && repeat.empty() && now - lastReport < 40) return;
        // Duplicate requests once to tolerate loss of the feedback itself.
        Coordinates requests = wanted;
        for (const auto& entry : repeat) {
            if (requests.size() == kMaxRequests) break;
            requests.push_back(entry);
        }
        repeat = std::move(wanted);
        lastReport = now;
        send(accounting.Report(now, needKey, requests));
    }
};

MediaReceiver::MediaReceiver(Output send, Output show)
    : MediaReceiver(std::move(send), [out = std::move(show)](Bytes bytes, double) { out(std::move(bytes)); }) {}

MediaReceiver::MediaReceiver(Output send, Picture show)
    : state(std::make_unique<State>(std::move(send), std::move(show))) {}

MediaReceiver::~MediaReceiver() = default;

void MediaReceiver::Receive(const uint8_t* bytes, size_t length, double nowMs)
{
    if (auto frame = DecodePing(bytes, length)) {
        state->Expect(*frame, nowMs);
    } else if (auto shard = DecodeShard(bytes, length)) {
        state->Receive(*shard, nowMs);
    }
}

void MediaReceiver::Tick(double nowMs, bool hidden)
{
    state->Tick(nowMs, hidden);
}

std::optional<double> MediaReceiver::LastReceived() const
{
    return state->heard;
}

std::optional<double> MediaReceiver::WaitingSince() const
{
    return state->waiting;
}

} // namespace yuyu::rd
