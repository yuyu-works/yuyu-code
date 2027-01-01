#include <jni.h>
#include <rtc/rtc.hpp>
#include <array>
#include <memory>
#include <stdexcept>
#include <string>
#include <variant>

namespace {

// A track callback runs on a library worker. Attach that worker once and detach
// at thread exit. Threads already owned by the VM must stay attached.
struct Attachment {
    JavaVM *owner = nullptr;
    ~Attachment() { if (owner) owner->DetachCurrentThread(); }
};

JNIEnv *environment(JavaVM *vm) {
    thread_local Attachment attachment;
    JNIEnv *env = nullptr;
    if (vm->GetEnv(reinterpret_cast<void **>(&env), JNI_VERSION_1_6) == JNI_EDETACHED) {
        if (vm->AttachCurrentThreadAsDaemon(&env, nullptr) != JNI_OK) return nullptr;
        attachment.owner = vm;
    }
    return env;
}

std::string stringValue(JNIEnv *env, jstring value) {
    const char *text = env->GetStringUTFChars(value, nullptr);
    if (!text) throw std::runtime_error("No description");
    std::string copy(text);
    env->ReleaseStringUTFChars(value, text);
    return copy;
}

// Callbacks own no peer or track reference. An in-flight delivery may finish
// after close, in which case its original coroutine has already sealed the queue.
struct Sink {
    JavaVM *vm = nullptr;
    jobject target;
    jmethodID receive;

    Sink(JNIEnv *env, jobject instance) {
        env->GetJavaVM(&vm);
        auto type = env->GetObjectClass(instance);
        receive = env->GetMethodID(type, "receive", "(ILjava/lang/String;[B)V");
        env->DeleteLocalRef(type);
        if (!receive) throw std::runtime_error("No callback");
        target = env->NewGlobalRef(instance);
        if (!target) throw std::runtime_error("No callback reference");
    }
    ~Sink() {
        if (auto env = environment(vm)) env->DeleteGlobalRef(target);
    }

    void post(jint kind, const char *text = nullptr, const rtc::binary *bytes = nullptr) const {
        JNIEnv *env = environment(vm);
        if (!env || env->PushLocalFrame(4) != JNI_OK) return;
        jstring value = text ? env->NewStringUTF(text) : nullptr;
        jbyteArray packet = nullptr;
        if (bytes) {
            auto size = static_cast<jsize>(bytes->size());
            packet = env->NewByteArray(size);
            if (packet) env->SetByteArrayRegion(packet, 0, size, reinterpret_cast<const jbyte *>(bytes->data()));
        }
        if (!env->ExceptionCheck()) env->CallVoidMethod(target, receive, kind, value, packet);
        if (env->ExceptionCheck()) env->ExceptionClear();
        env->PopLocalFrame(nullptr);
    }
};

struct Peer {
    std::shared_ptr<Sink> sink;
    std::shared_ptr<rtc::PeerConnection> pc;
    std::shared_ptr<rtc::Track> track;

    ~Peer() {
        sink.reset();
        try { if (track) track->close(); } catch (...) {}
        try { if (pc) pc->close(); } catch (...) {}
    }

    void start(rtc::Configuration config, uint32_t ssrc) {
        config.disableAutoNegotiation = true;
        pc = std::make_shared<rtc::PeerConnection>(config);
        std::weak_ptr<Sink> weak = sink;
        pc->onLocalDescription([weak](rtc::Description sdp) {
            if (auto out = weak.lock()) out->post(1, std::string(sdp).c_str());
        });
        pc->onLocalCandidate([weak](rtc::Candidate candidate) {
            if (candidate.mid() != "v") return;
            if (auto out = weak.lock()) out->post(2, std::string(candidate).c_str());
        });
        auto failed = [weak] { if (auto out = weak.lock()) out->post(0); };
        pc->onStateChange([failed](rtc::PeerConnection::State state) {
            using State = rtc::PeerConnection::State;
            if (state == State::Failed || state == State::Closed) failed();
        });
        pc->onIceStateChange([failed](rtc::PeerConnection::IceState state) {
            using State = rtc::PeerConnection::IceState;
            if (state == State::Failed || state == State::Closed) failed();
        });
        rtc::Description::Video video("v", rtc::Description::Direction::SendRecv);
        video.addH264Codec(96);
        video.addSSRC(ssrc, "v");
        track = pc->addTrack(video);
        track->onOpen([weak] { if (auto out = weak.lock()) out->post(3); });
        track->onClosed(failed);
        track->onError([failed](std::string) { failed(); });
        track->onMessage([weak](rtc::message_variant message) {
            auto bytes = std::get_if<rtc::binary>(&message);
            if (!bytes || bytes->size() <= 12 || bytes->size() > 1112) return;
            if (auto out = weak.lock()) out->post(4, nullptr, bytes);
        });
        pc->setLocalDescription(rtc::Description::Type::Offer);
    }
};

} // namespace

#define METHOD(name) Java_com_anzhiyu_yuyucode_android_system_DesktopMediaPeer_##name

extern "C" JNIEXPORT jlong JNICALL METHOD(createPeer)(JNIEnv *env, jobject self, jobjectArray servers, jlong ssrc) {
    try {
        auto peer = std::make_unique<Peer>();
        peer->sink = std::make_shared<Sink>(env, self);
        rtc::Configuration config;
        for (jsize i = 0; i < env->GetArrayLength(servers); ++i) {
            auto value = static_cast<jstring>(env->GetObjectArrayElement(servers, i));
            config.iceServers.emplace_back(stringValue(env, value));
            env->DeleteLocalRef(value);
        }
        peer->start(config, static_cast<uint32_t>(ssrc));
        return reinterpret_cast<jlong>(peer.release());
    } catch (...) {
        return 0;
    }
}

extern "C" JNIEXPORT jboolean JNICALL METHOD(describe)(JNIEnv *env, jobject, jlong handle, jstring text, jboolean candidate) {
    if (!handle) return false;
    try {
        const auto &pc = reinterpret_cast<Peer *>(handle)->pc;
        auto value = stringValue(env, text);
        if (candidate) pc->addRemoteCandidate(rtc::Candidate(value, "v"));
        else pc->setRemoteDescription(rtc::Description(value, rtc::Description::Type::Answer));
        return true;
    } catch (...) {
        return false;
    }
}

extern "C" JNIEXPORT jboolean JNICALL METHOD(transmit)(JNIEnv *env, jobject, jlong handle, jbyteArray data) {
    if (!handle) return false;
    try {
        std::array<rtc::byte, 1112> packet;
        auto size = env->GetArrayLength(data);
        if (size < 13 || size > 1112) return false;
        env->GetByteArrayRegion(data, 0, size, reinterpret_cast<jbyte *>(packet.data()));
        // A full socket buffer drops one datagram. Only a closed track fails the line.
        reinterpret_cast<Peer *>(handle)->track->send(packet.data(), size);
        return true;
    } catch (...) {
        return false;
    }
}

extern "C" JNIEXPORT void JNICALL METHOD(destroy)(JNIEnv *, jobject, jlong handle) {
    delete reinterpret_cast<Peer *>(handle);
}
