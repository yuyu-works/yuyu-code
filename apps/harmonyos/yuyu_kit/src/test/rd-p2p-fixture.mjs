import assert from 'node:assert/strict';

export const sdp = 'v=0\r\nm=application 9 UDP/DTLS/SCTP webrtc-datachannel\r\na=mid:0\r\n';
export const candidate = 'candidate:1 1 UDP 100 local.invalid 12001 typ host';

export class FakeChannel {
  isOpen = false;
  isClosed = false;
  ordered = true;
  writes = [];
  attached = 0;
  constructor(label) { this.label = label; }
  setCallbacks(callbacks) {
    this.events = callbacks;
    if (callbacks?.onOpen) this.register?.(callbacks);
    if (callbacks?.onMessage) {
      this.attached++;
      this.attach?.(callbacks);
    }
  }
  open() {
    this.isOpen = true;
    this.events?.onOpen?.();
  }
  async send(data) { this.writes.push(data); }
  close() {
    this.isOpen = false;
    this.isClosed = true;
    this.events?.onClose();
  }
}

export class FakePeer {
  channels = [];
  remoteIce = [];
  answers = [];
  isClosed = false;
  setCallbacks(callbacks) { this.events = callbacks; }
  createDataChannel(label, ordered) {
    assert.equal(ordered, true);
    const channel = new FakeChannel(label);
    this.setup?.(channel);
    this.channels.push(channel);
    return channel;
  }
  createOffer() {
    this.events.onIceCandidate('a=' + candidate, '0');
    this.events.onLocalOffer(sdp);
  }
  setRemoteAnswer(sdp) { this.answers.push(sdp); }
  addIceCandidate(candidate, mid) { this.remoteIce.push([candidate, mid]); }
  close() { this.isClosed = true; }
}

export function peerSystem() {
  const peers = [];
  return {
    peers,
    stunServers: () => ['a.invalid:17001', 'turn:blocked.invalid:17002'],
    createPeerConnection(servers) {
      assert.deepEqual(servers, ['stun:a.invalid:17001']);
      const peer = new FakePeer();
      peers.push(peer);
      return peer;
    },
  };
}
