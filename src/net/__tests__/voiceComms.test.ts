import { describe, expect, it, vi } from 'vitest';
import WebSocket from 'ws';
import {
  createStarcrestServer,
  DEFAULT_VOICE_ICE_SERVERS,
  resolveVoiceIceServers,
  SECURITY_HEADERS,
} from '../../../server/src/index';
import type { VoicePeerAudioChain } from '../../game/audio';
import type { VoicePeerInfo, VoiceSignalPayload } from '../../game/types';
import { NetClient } from '../client';
import {
  canPeerHearVoice,
  parseClientControlMessage,
  PROTOCOL_VERSION,
  VOICE_ICE_MAX_CHARS,
  VOICE_SDP_MAX_CHARS,
  type ServerControlMessage,
} from '../protocol';
import type { INetTransport } from '../transport';
import {
  PTT_HANGOVER_MS,
  VAD_HANGOVER_MS,
  VoiceChatManager,
  type VoiceAudioSinkElement,
  type VoiceSoundBridge,
} from '../voiceChat';

class FakeMediaStreamTrack {
  readonly kind = 'audio';
  enabled = true;
  stopped = false;
  stop(): void {
    this.stopped = true;
  }
}

class FakeMediaStream {
  readonly tracks: FakeMediaStreamTrack[];
  constructor(tracks: FakeMediaStreamTrack[]) {
    this.tracks = tracks;
  }
  getAudioTracks(): FakeMediaStreamTrack[] {
    return this.tracks;
  }
  getTracks(): FakeMediaStreamTrack[] {
    return this.tracks;
  }
}

class FakeRTCRtpSender {
  track: FakeMediaStreamTrack | null = null;
  readonly replaceHistory: Array<FakeMediaStreamTrack | null> = [];
  async replaceTrack(next: FakeMediaStreamTrack | null): Promise<void> {
    this.track = next;
    this.replaceHistory.push(next);
  }
}

class FakeRTCRtpTransceiver {
  direction: RTCRtpTransceiverDirection;
  readonly sender = new FakeRTCRtpSender();
  readonly receiver = { track: { kind: 'audio' } };
  mid: string | null = '0';
  constructor(direction: RTCRtpTransceiverDirection) {
    this.direction = direction;
  }
}

class FakeRTCPeerConnection {
  static instances: FakeRTCPeerConnection[] = [];
  readonly config: RTCConfiguration;
  signalingState: RTCSignalingState = 'stable';
  connectionState: RTCPeerConnectionState = 'new';
  iceConnectionState: RTCIceConnectionState = 'new';
  localDescription: RTCSessionDescriptionInit | null = null;
  remoteDescription: RTCSessionDescriptionInit | null = null;
  closed = false;
  readonly transceivers: FakeRTCRtpTransceiver[] = [];
  readonly addedIce: RTCIceCandidateInit[] = [];
  onicecandidate: ((ev: { candidate: RTCIceCandidateInit | null }) => void) | null = null;
  ontrack: ((ev: { streams: MediaStream[]; track: MediaStreamTrack }) => void) | null = null;
  oniceconnectionstatechange: (() => void) | null = null;
  onconnectionstatechange: (() => void) | null = null;

  constructor(config: RTCConfiguration) {
    this.config = config;
    FakeRTCPeerConnection.instances.push(this);
  }

  addTransceiver(_kind: string, init?: { direction?: RTCRtpTransceiverDirection }): FakeRTCRtpTransceiver {
    const t = new FakeRTCRtpTransceiver(init?.direction ?? 'sendrecv');
    this.transceivers.push(t);
    return t;
  }

  getTransceivers(): FakeRTCRtpTransceiver[] {
    return this.transceivers;
  }

  async createOffer(opts?: RTCOfferOptions): Promise<RTCSessionDescriptionInit> {
    return {
      type: 'offer',
      sdp: opts?.iceRestart ? 'v=0\r\nICE-RESTART-OFFER' : 'v=0\r\nFAKE-OFFER',
    };
  }

  async createAnswer(): Promise<RTCSessionDescriptionInit> {
    return { type: 'answer', sdp: 'v=0\r\nFAKE-ANSWER' };
  }

  async setLocalDescription(desc: RTCSessionDescriptionInit): Promise<void> {
    this.localDescription = desc;
    this.signalingState = desc.type === 'offer' ? 'have-local-offer' : 'stable';
  }

  async setRemoteDescription(desc: RTCSessionDescriptionInit): Promise<void> {
    this.remoteDescription = desc;
    if (desc.type === 'offer') {
      if (this.transceivers.length === 0) {
        this.transceivers.push(new FakeRTCRtpTransceiver('recvonly'));
      }
      this.signalingState = 'have-remote-offer';
    } else if (desc.type === 'answer') {
      this.signalingState = 'stable';
    }
  }

  async addIceCandidate(cand: RTCIceCandidateInit): Promise<void> {
    this.addedIce.push(cand);
  }

  close(): void {
    this.closed = true;
    this.connectionState = 'closed';
  }
}

function createMockSoundBridge() {
  const squelches: boolean[] = [];
  const duckEvents: boolean[] = [];
  const activeEvents: boolean[] = [];
  const chains: Array<{ gain: number; radio: boolean; spatial: boolean; disposed: boolean; pos: unknown }> = [];
  const fakeCtx = { state: 'running' } as unknown as AudioContext;

  const bridge: VoiceSoundBridge = {
    getAudioContext: () => fakeCtx,
    setVoiceChatActive: (active) => activeEvents.push(active),
    setVoiceDeafened: () => {},
    setLiveVoiceDucking: (active) => duckEvents.push(active),
    playRadioSquelch: (start) => squelches.push(start),
    createVoicePeerNodes: (_stream, opts): VoicePeerAudioChain => {
      const rec = {
        gain: opts.gain,
        radio: opts.radioFilter,
        spatial: opts.spatial,
        disposed: false,
        pos: null as unknown,
      };
      chains.push(rec);
      return {
        setGain: (v) => {
          rec.gain = v;
        },
        setRadioFilter: (on) => {
          rec.radio = on;
        },
        setSpatial: (on, pos) => {
          rec.spatial = on;
          if (pos) rec.pos = pos;
        },
        updatePosition: (pos) => {
          rec.pos = pos;
        },
        getLevel: () => 0.35,
        dispose: () => {
          rec.disposed = true;
        },
      };
    },
  };

  return { bridge, squelches, duckEvents, activeEvents, chains };
}

interface TestWsClient {
  ws: WebSocket;
  clientId: string;
  welcome: Extract<ServerControlMessage, { type: 'welcome' }>;
  messages: ServerControlMessage[];
  sendJson: (msg: unknown) => void;
  waitFor: <T extends ServerControlMessage['type']>(
    type: T,
    predicate?: (m: Extract<ServerControlMessage, { type: T }>) => boolean,
    timeoutMs?: number
  ) => Promise<Extract<ServerControlMessage, { type: T }>>;
  close: () => Promise<void>;
}

async function connectTestClient(port: number, callsign: string): Promise<TestWsClient> {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);
  const messages: ServerControlMessage[] = [];
  const waiters: Array<(m: ServerControlMessage) => boolean> = [];

  ws.on('message', (data, isBinary) => {
    if (isBinary) return;
    const msg = JSON.parse(data.toString('utf8')) as ServerControlMessage;
    messages.push(msg);
    for (let i = waiters.length - 1; i >= 0; i--) {
      if (waiters[i](msg)) {
        waiters.splice(i, 1);
      }
    }
  });

  await new Promise<void>((resolve, reject) => {
    ws.once('open', () => resolve());
    ws.once('error', reject);
  });

  const sendJson = (msg: unknown) => ws.send(JSON.stringify(msg));
  const waitFor = <T extends ServerControlMessage['type']>(
    type: T,
    predicate?: (m: Extract<ServerControlMessage, { type: T }>) => boolean,
    timeoutMs = 3000
  ): Promise<Extract<ServerControlMessage, { type: T }>> => {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(new Error(`Timed out waiting for ${type}`));
      }, timeoutMs);
      waiters.push((m) => {
        if (m.type === type && (!predicate || predicate(m as Extract<ServerControlMessage, { type: T }>))) {
          clearTimeout(timer);
          resolve(m as Extract<ServerControlMessage, { type: T }>);
          return true;
        }
        return false;
      });
    });
  };

  const welcomePromise = waitFor('welcome');
  sendJson({ type: 'hello', protocolVersion: PROTOCOL_VERSION, callsign });
  const welcome = await welcomePromise;

  return {
    ws,
    clientId: welcome.clientId,
    welcome,
    messages,
    sendJson,
    waitFor,
    close: () =>
      new Promise<void>((resolve) => {
        if (ws.readyState === WebSocket.CLOSED) {
          resolve();
          return;
        }
        ws.once('close', () => resolve());
        ws.close();
      }),
  };
}

describe('Live Voice Comms Protocol v5 & Privacy (STARCREST-130)', () => {
  it('keeps PROTOCOL_VERSION === 5 and validates voice_state / voice_signal strictly', () => {
    expect(PROTOCOL_VERSION).toBe(5);

    expect(
      parseClientControlMessage(
        JSON.stringify({ type: 'voice_state', enabled: true, channel: 'team', speaking: true, muted: false })
      )
    ).toEqual({
      type: 'voice_state',
      enabled: true,
      channel: 'team',
      speaking: true,
      muted: false,
    });

    expect(
      parseClientControlMessage(
        JSON.stringify({ type: 'voice_state', enabled: true, channel: 'global', speaking: false, muted: false })
      )
    ).toBeNull();

    expect(
      parseClientControlMessage(
        JSON.stringify({
          type: 'voice_signal',
          targetClientId: 'c2',
          signal: { kind: 'offer', sdp: 'v=0\r\no=- 1 1 IN IP4 127.0.0.1\r\n' },
        })
      )
    ).toEqual({
      type: 'voice_signal',
      targetClientId: 'c2',
      signal: { kind: 'offer', sdp: 'v=0\r\no=- 1 1 IN IP4 127.0.0.1\r\n' },
    });

    expect(
      parseClientControlMessage(
        JSON.stringify({
          type: 'voice_signal',
          targetClientId: 'c2',
          signal: { kind: 'ice', candidate: '', sdpMid: '0', sdpMLineIndex: 0 },
        })
      )
    ).toEqual({
      type: 'voice_signal',
      targetClientId: 'c2',
      signal: { kind: 'ice', candidate: '', sdpMid: '0', sdpMLineIndex: 0 },
    });

    expect(
      parseClientControlMessage(
        JSON.stringify({
          type: 'voice_signal',
          targetClientId: 'c2',
          signal: { kind: 'offer', sdp: 'not-an-sdp-payload' },
        })
      )
    ).toBeNull();

    expect(
      parseClientControlMessage(
        JSON.stringify({
          type: 'voice_signal',
          targetClientId: 'c2',
          signal: { kind: 'offer', sdp: 'v=0\r\n' + 'a'.repeat(VOICE_SDP_MAX_CHARS) },
        })
      )
    ).toBeNull();

    expect(
      parseClientControlMessage(
        JSON.stringify({
          type: 'voice_signal',
          targetClientId: 'c2',
          signal: { kind: 'ice', candidate: 'candidate:' + 'x'.repeat(VOICE_ICE_MAX_CHARS) },
        })
      )
    ).toBeNull();

    expect(
      parseClientControlMessage(
        JSON.stringify({
          type: 'voice_signal',
          targetClientId: '../etc/passwd',
          signal: { kind: 'ice', candidate: '' },
        })
      )
    ).toBeNull();
  });

  it('enforces canPeerHearVoice truth table across team, all, proximity, FFA, and spectators', () => {
    const ctTeam = { clientId: 'c1', team: 'crimson_talon' as const, enabled: true, channel: 'team' as const };
    const ctMate = { clientId: 'c2', team: 'crimson_talon' as const, enabled: true, channel: 'team' as const };
    const asEnemy = { clientId: 'c3', team: 'azure_spire' as const, enabled: true, channel: 'team' as const };
    const spec1 = { clientId: 'c4', team: 'spectator' as const, enabled: true, channel: 'team' as const };
    const spec2 = { clientId: 'c5', team: 'spectator' as const, enabled: true, channel: 'team' as const };

    expect(canPeerHearVoice(ctTeam, ctMate, 'ctf')).toBe(true);
    expect(canPeerHearVoice(ctTeam, asEnemy, 'ctf')).toBe(false);
    expect(canPeerHearVoice(ctTeam, asEnemy, 'cnh')).toBe(false);
    expect(canPeerHearVoice(ctTeam, asEnemy, 'dnd')).toBe(false);
    expect(canPeerHearVoice(ctTeam, spec1, 'ctf')).toBe(false);
    expect(canPeerHearVoice(spec1, spec2, 'ctf')).toBe(true);

    const asAll = { ...asEnemy, channel: 'all' as const };
    expect(canPeerHearVoice(asAll, ctTeam, 'ctf')).toBe(true);
    expect(canPeerHearVoice(ctTeam, asAll, 'ctf')).toBe(false);

    const ctProx = { ...ctTeam, channel: 'proximity' as const };
    expect(canPeerHearVoice(ctProx, asEnemy, 'ctf')).toBe(true);

    expect(canPeerHearVoice(ctTeam, asEnemy, 'dm')).toBe(true);
    expect(canPeerHearVoice(ctTeam, asEnemy, 'rabbit')).toBe(true);

    expect(canPeerHearVoice(ctTeam, ctTeam, 'ctf')).toBe(false);
    expect(canPeerHearVoice({ ...ctTeam, enabled: false }, ctMate, 'ctf')).toBe(false);
    expect(canPeerHearVoice(ctTeam, { ...ctMate, enabled: false }, 'ctf')).toBe(false);
  });

  it('sets Permissions-Policy microphone=(self) and validates ICE server URLs safely', () => {
    expect(SECURITY_HEADERS['Permissions-Policy']).toBe('camera=(), microphone=(self), geolocation=()');

    const custom = resolveVoiceIceServers({
      VOICE_ICE_SERVERS_JSON: JSON.stringify([
        { urls: 'stun:stun.example.com:3478' },
        { urls: 'turns:turn.example.com:5349', username: 'u', credential: 'p' },
      ]),
    });
    expect(custom).toHaveLength(2);
    expect(custom[1].urls).toBe('turns:turn.example.com:5349');

    const badScheme = resolveVoiceIceServers({
      VOICE_ICE_SERVERS_JSON: JSON.stringify([{ urls: 'javascript:alert(1)' }]),
    });
    expect(badScheme).toEqual(DEFAULT_VOICE_ICE_SERVERS);

    const badJson = resolveVoiceIceServers({ VOICE_ICE_SERVERS_JSON: '{not-json' });
    expect(badJson).toEqual(DEFAULT_VOICE_ICE_SERVERS);

    const withTurn = resolveVoiceIceServers({
      TURN_URL: 'turn:relay.example.com:3478',
      TURN_USERNAME: 'star',
      TURN_CREDENTIAL: 'crest',
    });
    expect(withTurn.length).toBe(DEFAULT_VOICE_ICE_SERVERS.length + 1);
    expect(withTurn[withTurn.length - 1]).toEqual({
      urls: 'turn:relay.example.com:3478',
      username: 'star',
      credential: 'crest',
    });

    const badTurn = resolveVoiceIceServers({ TURN_URL: 'http://not-a-turn-url' });
    expect(badTurn).toEqual(DEFAULT_VOICE_ICE_SERVERS);
  });
});

describe('Server Live Voice Relay, Privacy Masking & Rate Limits (STARCREST-130)', () => {
  it('relays voice_peers & voice_signal point-to-point, blocks cross-room & enemy TEAM signaling, masks enemy speaking, and rate-limits floods', async () => {
    const handle = await createStarcrestServer({
      port: 0,
      host: '127.0.0.1',
      disableTelemetry: true,
      roomCreateCooldownMs: 0,
      iceServers: [{ urls: 'stun:stun.test.local:3478' }],
    });

    const c1 = await connectTestClient(handle.port, 'Alpha');
    const c2 = await connectTestClient(handle.port, 'Bravo');
    const c3 = await connectTestClient(handle.port, 'OtherRoom');

    try {
      expect(c1.welcome.iceServers).toEqual([{ urls: 'stun:stun.test.local:3478' }]);

      const c1JoinedP = c1.waitFor('room_joined');
      c1.sendJson({
        type: 'room_create',
        name: 'VoiceTest',
        privacy: 'private',
        botBackfill: false,
        mode: 'ctf',
      });
      const c1Joined = await c1JoinedP;
      const roomCode = c1Joined.room.code;

      const c3JoinedP = c3.waitFor('room_joined');
      c3.sendJson({
        type: 'room_create',
        name: 'Separate',
        privacy: 'private',
        botBackfill: false,
        mode: 'ctf',
      });
      await c3JoinedP;

      const c1PeersAfterJoinP = c1.waitFor('voice_peers', (m) => m.peers.length === 2);
      const c2PeersAfterJoinP = c2.waitFor('voice_peers', (m) => m.peers.length === 2);
      c2.sendJson({
        type: 'room_join',
        code: roomCode,
        preferredTeam: 'crimson_talon',
      });
      const [c1Peers, c2Peers] = await Promise.all([c1PeersAfterJoinP, c2PeersAfterJoinP]);
      expect(c1Peers.peers.map((p) => p.clientId).sort()).toEqual([c1.clientId, c2.clientId].sort());
      expect(c2Peers.peers.map((p) => p.clientId).sort()).toEqual([c1.clientId, c2.clientId].sort());

      const sigRecvP = c2.waitFor('voice_signal');
      c1.sendJson({
        type: 'voice_signal',
        targetClientId: c2.clientId,
        signal: { kind: 'offer', sdp: 'v=0\r\nTEST-OFFER' },
      });
      const sigRecv = await sigRecvP;
      expect(sigRecv.fromClientId).toBe(c1.clientId);
      expect(sigRecv.signal).toEqual({ kind: 'offer', sdp: 'v=0\r\nTEST-OFFER' });

      const c1SigBefore = c1.messages.filter((m) => m.type === 'voice_signal').length;
      c3.sendJson({
        type: 'voice_signal',
        targetClientId: c1.clientId,
        signal: { kind: 'offer', sdp: 'v=0\r\nCROSS-ROOM' },
      });

      const c2TeamSwitchP = c2.waitFor(
        'voice_peers',
        (m) => m.peers.find((p) => p.clientId === c2.clientId)?.team === 'azure_spire'
      );
      c2.sendJson({ type: 'team_switch', team: 'azure_spire' });
      await c2TeamSwitchP;

      const c1SpeakingSelfP = c1.waitFor(
        'voice_peers',
        (m) => m.peers.find((p) => p.clientId === c1.clientId)?.speaking === true
      );
      const c2MaskedP = c2.waitFor(
        'voice_peers',
        (m) => m.peers.length === 2 && m.peers.find((p) => p.clientId === c2.clientId)?.team === 'azure_spire'
      );
      c1.sendJson({
        type: 'voice_state',
        enabled: true,
        channel: 'team',
        speaking: true,
        muted: false,
      });
      await c1SpeakingSelfP;
      const c2Masked = await c2MaskedP;
      expect(c2Masked.peers.find((p) => p.clientId === c1.clientId)?.speaking).toBe(false);

      const c2SigBefore = c2.messages.filter((m) => m.type === 'voice_signal').length;
      c1.sendJson({
        type: 'voice_signal',
        targetClientId: c2.clientId,
        signal: { kind: 'offer', sdp: 'v=0\r\nBLOCKED-TEAM-LEAK' },
      });
      await new Promise((r) => setTimeout(r, 60));
      expect(c2.messages.filter((m) => m.type === 'voice_signal').length).toBe(c2SigBefore);
      expect(c1.messages.filter((m) => m.type === 'voice_signal').length).toBe(c1SigBefore);

      const c2AllVisibleP = c2.waitFor(
        'voice_peers',
        (m) => m.peers.find((p) => p.clientId === c1.clientId)?.channel === 'all'
      );
      c1.sendJson({
        type: 'voice_state',
        enabled: true,
        channel: 'all',
        speaking: true,
        muted: false,
      });
      const c2AllVisible = await c2AllVisibleP;
      expect(c2AllVisible.peers.find((p) => p.clientId === c1.clientId)?.speaking).toBe(true);

      for (let i = 0; i < 85; i++) {
        c1.sendJson({
          type: 'voice_signal',
          targetClientId: c2.clientId,
          signal: { kind: 'ice', candidate: `candidate:${i}` },
        });
      }
      await new Promise((r) => setTimeout(r, 120));
      const c2SigCount = c2.messages.filter((m) => m.type === 'voice_signal').length;
      expect(c2SigCount).toBeGreaterThanOrEqual(50);
      expect(c2SigCount).toBeLessThanOrEqual(70);

      // P0-REV-V18.2-1: Spectate toggle preserves client voice channel/muted state (with speaking cleared)
      // At this point c1 has channel="all", speaking=true, muted=false
      const c1SpecVoiceP = c1.waitFor(
        'voice_peers',
        (m) => m.peers.find((p) => p.clientId === c1.clientId)?.team === 'spectator'
      );
      c1.sendJson({ type: 'spectate_toggle', spectate: true });
      const c1SpecVoice = await c1SpecVoiceP;
      const specPeer = c1SpecVoice.peers.find((p) => p.clientId === c1.clientId);
      expect(specPeer?.channel).toBe('all');
      expect(specPeer?.muted).toBe(false);
      expect(specPeer?.speaking).toBe(false);

      const c1MutedProxP = c1.waitFor(
        'voice_peers',
        (m) => {
          const me = m.peers.find((p) => p.clientId === c1.clientId);
          return me?.channel === 'proximity' && me?.muted === true;
        }
      );
      c1.sendJson({
        type: 'voice_state',
        enabled: true,
        channel: 'proximity',
        speaking: false,
        muted: true,
      });
      await c1MutedProxP;

      const c1RejoinVoiceP = c1.waitFor(
        'voice_peers',
        (m) => {
          const me = m.peers.find((p) => p.clientId === c1.clientId);
          return Boolean(me && me.team !== 'spectator');
        }
      );
      c1.sendJson({ type: 'spectate_toggle', spectate: false });
      const c1RejoinVoice = await c1RejoinVoiceP;
      const rejoinedPeer = c1RejoinVoice.peers.find((p) => p.clientId === c1.clientId);
      expect(rejoinedPeer?.channel).toBe('proximity');
      expect(rejoinedPeer?.muted).toBe(true);
      expect(rejoinedPeer?.speaking).toBe(false);

      const c1AfterLeaveP = c1.waitFor('voice_peers', (m) => m.peers.length === 1);
      c2.sendJson({ type: 'room_leave' });
      const c1AfterLeave = await c1AfterLeaveP;
      expect(c1AfterLeave.peers.map((p) => p.clientId)).toEqual([c1.clientId]);
    } finally {
      await Promise.all([c1.close(), c2.close(), c3.close()]);
      await handle.close();
    }
  });
});

describe('NetClient Early Voice Buffering (STARCREST-130)', () => {
  it('buffers early voice_peers and voice_signal until setCallbacks attaches', () => {
    let jsonCb: ((raw: unknown) => void) | null = null;
    const fakeTransport: INetTransport = {
      readyState: 'open',
      sendJson: vi.fn(),
      sendBinary: vi.fn(),
      onBinary: () => {},
      onJson: (cb) => {
        jsonCb = cb;
      },
      onClose: () => {},
      onError: () => {},
      close: () => {},
    };

    const client = new NetClient({}, 'ws://fake', (_url, onOpen) => {
      queueMicrotask(onOpen);
      return fakeTransport;
    });
    void client.connect('Pilot');

    jsonCb!({
      type: 'welcome',
      protocolVersion: PROTOCOL_VERSION,
      clientId: 'c1',
      serverTimeMs: 1000,
      iceServers: [{ urls: 'stun:stun.example.org:3478' }],
    });
    const peers: VoicePeerInfo[] = [
      {
        clientId: 'c1',
        actorId: 'human_c1',
        callsign: 'Pilot',
        team: 'crimson_talon',
        enabled: true,
        channel: 'team',
        speaking: false,
        muted: false,
      },
    ];
    jsonCb!({ type: 'voice_peers', peers });
    jsonCb!({
      type: 'voice_signal',
      fromClientId: 'c2',
      signal: { kind: 'offer', sdp: 'v=0\r\nEARLY-OFFER' },
    });

    expect(client.getIceServers()).toEqual([{ urls: 'stun:stun.example.org:3478' }]);

    const gotPeers: VoicePeerInfo[][] = [];
    const gotSignals: Array<{ from: string; sig: VoiceSignalPayload }> = [];
    client.setCallbacks({
      onVoicePeers: (p) => gotPeers.push(p),
      onVoiceSignal: (from, sig) => gotSignals.push({ from, sig }),
    });

    expect(gotPeers).toEqual([peers]);
    expect(gotSignals).toEqual([
      { from: 'c2', sig: { kind: 'offer', sdp: 'v=0\r\nEARLY-OFFER' } },
    ]);
    client.disconnect();
  });
});

describe('VoiceChatManager WebRTC Mesh, Sender-Side TEAM Privacy & Edge Cases (STARCREST-131)', () => {
  it('supports listen-first sendrecv, answerer sendrecv upgrade, glare resolution, sender-side TEAM privacy, PTT/VAD hangovers, and clean teardown', async () => {
    FakeRTCPeerConnection.instances = [];
    let clockMs = 1000;
    let fakeLocalRms = 0;
    const sinks: VoiceAudioSinkElement[] = [];
    const sentSignals: Array<{ to: string; sig: VoiceSignalPayload }> = [];
    const sentStates: Array<{ enabled: boolean; channel: string; speaking: boolean; muted: boolean }> = [];
    const createdTracks: FakeMediaStreamTrack[] = [];

    const soundMock = createMockSoundBridge();
    const mgr = new VoiceChatManager(
      soundMock.bridge,
      {
        createPeerConnection: (cfg) => new FakeRTCPeerConnection(cfg) as unknown as RTCPeerConnection,
        getUserMedia: async () => {
          const track = new FakeMediaStreamTrack();
          createdTracks.push(track);
          return new FakeMediaStream([track]) as unknown as MediaStream;
        },
        createAudioElement: () => {
          const el: VoiceAudioSinkElement = {
            muted: true,
            autoplay: true,
            playsInline: true,
            srcObject: null,
            play: vi.fn(),
            pause: vi.fn(),
          };
          sinks.push(el);
          return el;
        },
        createLocalMeter: () => ({
          getRms: () => fakeLocalRms,
          dispose: vi.fn(),
        }),
        isSecureContext: () => true,
        nowMs: () => clockMs,
      },
      { enabled: true, inputMode: 'ptt', channel: 'team', deafened: false, radioFilter: true }
    );

    mgr.enterRoom({
      localClientId: 'c2',
      mode: 'ctf',
      iceServers: [{ urls: 'stun:stun.test:3478' }],
      localCallsign: 'Bravo',
      localActorId: 'human_c2',
      localTeam: 'crimson_talon',
      sendState: (s) => sentStates.push(s),
      sendSignal: (to, sig) => sentSignals.push({ to, sig }),
    });

    expect(createdTracks.length).toBe(0);
    expect(mgr.getMicState()).toBe('idle');

    const peerList: VoicePeerInfo[] = [
      {
        clientId: 'c1',
        actorId: 'human_c1',
        callsign: 'Alpha',
        team: 'crimson_talon',
        enabled: true,
        channel: 'team',
        speaking: false,
        muted: false,
      },
      {
        clientId: 'c2',
        actorId: 'human_c2',
        callsign: 'Bravo',
        team: 'crimson_talon',
        enabled: true,
        channel: 'team',
        speaking: false,
        muted: false,
      },
      {
        clientId: 'c3',
        actorId: 'human_c3',
        callsign: 'EnemyAll',
        team: 'azure_spire',
        enabled: true,
        channel: 'all',
        speaking: true,
        muted: false,
      },
    ];

    mgr.updatePeers(peerList);
    await Promise.resolve();
    await Promise.resolve();

    expect(sentSignals.some((s) => s.to === 'c1' && s.sig.kind === 'offer')).toBe(true);
    expect(sentSignals.some((s) => s.to === 'c3' && s.sig.kind === 'offer')).toBe(false);
    const pcToC1 = FakeRTCPeerConnection.instances[0];
    expect(pcToC1.transceivers[0].direction).toBe('sendrecv');

    await mgr.handleSignal('c3', { kind: 'offer', sdp: 'v=0\r\nC3-OFFER' });
    const pcToC3 = FakeRTCPeerConnection.instances[1];
    expect(pcToC3.transceivers[0].direction).toBe('sendrecv');
    expect(sentSignals.some((s) => s.to === 'c3' && s.sig.kind === 'answer')).toBe(true);

    const remoteStream = new FakeMediaStream([new FakeMediaStreamTrack()]) as unknown as MediaStream;
    pcToC3.ontrack?.({ streams: [remoteStream], track: remoteStream.getAudioTracks()[0] });
    expect(sinks.length).toBe(1);
    expect(sinks[0].muted).toBe(true);
    expect(sinks[0].autoplay).toBe(true);
    expect(sinks[0].playsInline).toBe(true);
    expect(sinks[0].srcObject).toBe(remoteStream);
    expect(soundMock.chains.length).toBe(1);

    mgr.setPttHeld(true);
    await Promise.resolve();
    await Promise.resolve();
    expect(createdTracks.length).toBe(1);
    expect(mgr.getMicState()).toBe('ready');
    expect(pcToC1.transceivers[0].sender.track).toBe(createdTracks[0]);
    expect(pcToC3.transceivers[0].sender.track).toBeNull();

    mgr.tick(0.016);
    expect(createdTracks[0].enabled).toBe(true);
    expect(mgr.isTransmitting()).toBe(true);
    expect(soundMock.squelches).toEqual([true]);

    mgr.setPttHeld(false);
    clockMs += PTT_HANGOVER_MS - 40;
    mgr.tick(0.016);
    expect(createdTracks[0].enabled).toBe(true);
    clockMs += 60;
    mgr.tick(0.016);
    expect(createdTracks[0].enabled).toBe(false);
    expect(mgr.isTransmitting()).toBe(false);
    expect(soundMock.squelches).toEqual([true, false]);

    mgr.setSettings({ channel: 'all' }, false);
    expect(pcToC3.transceivers[0].sender.track).toBe(createdTracks[0]);
    mgr.setSettings({ channel: 'team' }, false);
    expect(pcToC3.transceivers[0].sender.track).toBeNull();

    mgr.setPttHeld(true);
    mgr.tick(0.016);
    expect(mgr.isTransmitting()).toBe(true);
    mgr.forceReleasePtt();
    expect(createdTracks[0].enabled).toBe(false);
    expect(mgr.isTransmitting()).toBe(false);

    mgr.setSettings({ inputMode: 'vad', vadThresholdDb: -40 }, false);
    fakeLocalRms = 0.05;
    mgr.tick(0.016);
    expect(mgr.isTransmitting()).toBe(true);
    fakeLocalRms = 0.0001;
    clockMs += VAD_HANGOVER_MS - 40;
    mgr.tick(0.016);
    expect(mgr.isTransmitting()).toBe(true);
    clockMs += 60;
    mgr.tick(0.016);
    expect(mgr.isTransmitting()).toBe(false);

    mgr.leaveRoom();
    expect(pcToC1.closed).toBe(true);
    expect(pcToC3.closed).toBe(true);
    expect(createdTracks[0].stopped).toBe(true);
    expect(soundMock.chains[0].disposed).toBe(true);
    expect(sinks[0].srcObject).toBeNull();
    mgr.dispose();
  });

  it('degrades gracefully on mic errors and stops leaked tracks if leaveRoom fires mid-getUserMedia', async () => {
    const soundMock = createMockSoundBridge();

    const deniedMgr = new VoiceChatManager(soundMock.bridge, {
      isSecureContext: () => true,
      getUserMedia: async () => {
        const err = new Error('denied');
        err.name = 'NotAllowedError';
        throw err;
      },
    });
    expect(await deniedMgr.requestMicrophone()).toBe('denied');
    deniedMgr.dispose();

    const noDevMgr = new VoiceChatManager(soundMock.bridge, {
      isSecureContext: () => true,
      getUserMedia: async () => {
        const err = new Error('missing');
        err.name = 'NotFoundError';
        throw err;
      },
    });
    expect(await noDevMgr.requestMicrophone()).toBe('no_device');
    noDevMgr.dispose();

    const httpMgr = new VoiceChatManager(soundMock.bridge, {
      isSecureContext: () => false,
    });
    expect(await httpMgr.requestMicrophone()).toBe('insecure_context');
    httpMgr.dispose();

    let resolveGum!: (s: MediaStream) => void;
    const raceMgr = new VoiceChatManager(soundMock.bridge, {
      isSecureContext: () => true,
      getUserMedia: () =>
        new Promise<MediaStream>((res) => {
          resolveGum = res;
        }),
    });
    raceMgr.enterRoom({
      localClientId: 'c1',
      mode: 'ctf',
      iceServers: [],
      sendState: () => {},
      sendSignal: () => {},
    });
    const pendingReq = raceMgr.requestMicrophone();
    raceMgr.leaveRoom();
    const leakedTrack = new FakeMediaStreamTrack();
    resolveGum(new FakeMediaStream([leakedTrack]) as unknown as MediaStream);
    expect(await pendingReq).toBe('idle');
    expect(leakedTrack.stopped).toBe(true);
    raceMgr.dispose();
  });

  it('preserves connected PCs and active mic across same-clientId enterRoom (spectate toggle / rematch) while reconciling eligibility (P0-REV-V18.2-1)', async () => {
    FakeRTCPeerConnection.instances = [];
    const createdTracks: FakeMediaStreamTrack[] = [];
    const sentSignals: Array<{ to: string; sig: VoiceSignalPayload }> = [];
    const soundMock = createMockSoundBridge();

    const mgr = new VoiceChatManager(
      soundMock.bridge,
      {
        createPeerConnection: (cfg) => new FakeRTCPeerConnection(cfg) as unknown as RTCPeerConnection,
        getUserMedia: async () => {
          const track = new FakeMediaStreamTrack();
          createdTracks.push(track);
          return new FakeMediaStream([track]) as unknown as MediaStream;
        },
        createLocalMeter: () => ({ getRms: () => 0, dispose: vi.fn() }),
        isSecureContext: () => true,
      },
      { enabled: true, inputMode: 'ptt', channel: 'team', deafened: false, radioFilter: true }
    );

    const baseCtx = {
      localClientId: 'c1',
      mode: 'ctf' as const,
      iceServers: [{ urls: 'stun:stun.test:3478' }],
      localCallsign: 'Alpha',
      localActorId: 'human_c1' as string | null,
      localTeam: 'crimson_talon' as const,
      sendState: () => {},
      sendSignal: (to: string, sig: VoiceSignalPayload) => sentSignals.push({ to, sig }),
    };
    mgr.enterRoom(baseCtx);
    expect(await mgr.requestMicrophone()).toBe('ready');
    expect(createdTracks.length).toBe(1);

    mgr.updatePeers([
      {
        clientId: 'c1',
        actorId: 'human_c1',
        callsign: 'Alpha',
        team: 'crimson_talon',
        enabled: true,
        channel: 'team',
        speaking: false,
        muted: false,
      },
      {
        clientId: 'c2',
        actorId: 'human_c2',
        callsign: 'BravoAll',
        team: 'azure_spire',
        enabled: true,
        channel: 'all',
        speaking: false,
        muted: false,
      },
      {
        clientId: 'c3',
        actorId: 'human_c3',
        callsign: 'CharlieTeam',
        team: 'crimson_talon',
        enabled: true,
        channel: 'team',
        speaking: false,
        muted: false,
      },
    ]);
    await Promise.resolve();

    // c1 is polite answerer for both c2 (ALL) and c3 (TEAM)
    await mgr.handleSignal('c2', { kind: 'offer', sdp: 'v=0\r\nC2-OFFER' });
    await mgr.handleSignal('c3', { kind: 'offer', sdp: 'v=0\r\nC3-OFFER' });
    const pcC2 = FakeRTCPeerConnection.instances[0];
    const pcC3 = FakeRTCPeerConnection.instances[1];
    expect(pcC2.closed).toBe(false);
    expect(pcC3.closed).toBe(false);

    // Spectate toggle: same localClientId, now spectator (no actorId, team = spectator)
    mgr.enterRoom({
      ...baseCtx,
      localCallsign: 'Spectator',
      localActorId: null,
      localTeam: 'spectator',
    });
    // Local mic stream MUST stay alive (not stopped)
    expect(createdTracks[0].stopped).toBe(false);
    expect(mgr.getMicState()).toBe('ready');
    // Connection to c2 (ALL) stays alive (no offer deadlock!)
    expect(pcC2.closed).toBe(false);
    // Connection to c3 (TEAM-only crimson_talon) is closed because spectator cannot hear/send TEAM
    expect(pcC3.closed).toBe(true);

    // Post-match rematch rotation to DM mode with same clientId keeps mic and c2 PC intact
    mgr.enterRoom({
      ...baseCtx,
      mode: 'dm',
      localTeam: 'crimson_talon',
    });
    expect(createdTracks[0].stopped).toBe(false);
    expect(pcC2.closed).toBe(false);
    expect(FakeRTCPeerConnection.instances.length).toBe(3); // c3 re-created in DM, c2 preserved

    mgr.dispose();
  });

  it('clears conn.ignoreOffer on valid answer so remote ICE candidates succeed after impolite glare (P1-REV-V18.2-2)', async () => {
    FakeRTCPeerConnection.instances = [];
    const sentSignals: Array<{ to: string; sig: VoiceSignalPayload }> = [];
    const soundMock = createMockSoundBridge();

    const mgr = new VoiceChatManager(
      soundMock.bridge,
      {
        createPeerConnection: (cfg) => new FakeRTCPeerConnection(cfg) as unknown as RTCPeerConnection,
        isSecureContext: () => true,
      },
      { enabled: true, inputMode: 'ptt', channel: 'all', deafened: false, radioFilter: true }
    );

    // c2 > c1 => c2 is impolite offerer
    mgr.enterRoom({
      localClientId: 'c2',
      mode: 'ctf',
      iceServers: [],
      localTeam: 'crimson_talon',
      sendState: () => {},
      sendSignal: (to, sig) => sentSignals.push({ to, sig }),
    });
    mgr.updatePeers([
      {
        clientId: 'c1',
        actorId: 'human_c1',
        callsign: 'Alpha',
        team: 'crimson_talon',
        enabled: true,
        channel: 'all',
        speaking: false,
        muted: false,
      },
      {
        clientId: 'c2',
        actorId: 'human_c2',
        callsign: 'Bravo',
        team: 'crimson_talon',
        enabled: true,
        channel: 'all',
        speaking: false,
        muted: false,
      },
    ]);
    await Promise.resolve();
    await Promise.resolve();

    const pc = FakeRTCPeerConnection.instances[0];
    expect(pc.signalingState).toBe('have-local-offer');

    // Colliding offer from polite peer c1 -> impolite c2 ignores it and any ICE from that ignored offer
    await mgr.handleSignal('c1', { kind: 'offer', sdp: 'v=0\r\nCOLLIDING-OFFER' });
    await mgr.handleSignal('c1', { kind: 'ice', candidate: 'candidate:ignored-glare' });
    expect(pc.addedIce.length).toBe(0);

    // Polite peer c1 accepts our offer and sends answer -> must clear ignoreOffer
    await mgr.handleSignal('c1', { kind: 'answer', sdp: 'v=0\r\nVALID-ANSWER' });
    expect(pc.signalingState).toBe('stable');

    // Subsequent ICE candidates from c1 MUST be accepted
    await mgr.handleSignal('c1', { kind: 'ice', candidate: 'candidate:post-answer-1', sdpMid: '0', sdpMLineIndex: 0 });
    expect(pc.addedIce.length).toBe(1);
    expect(pc.addedIce[0].candidate).toBe('candidate:post-answer-1');

    mgr.dispose();
  });

  it('emits voice_state before new offers on setSettings (P2-REV-V18.2-1) and keeps ready lobby mic on fresh enterRoom (P2-REV-V18.2-2)', async () => {
    FakeRTCPeerConnection.instances = [];
    const createdTracks: FakeMediaStreamTrack[] = [];
    const eventOrder: string[] = [];
    const soundMock = createMockSoundBridge();

    const mgr = new VoiceChatManager(
      soundMock.bridge,
      {
        createPeerConnection: (cfg) => new FakeRTCPeerConnection(cfg) as unknown as RTCPeerConnection,
        getUserMedia: async () => {
          const track = new FakeMediaStreamTrack();
          createdTracks.push(track);
          return new FakeMediaStream([track]) as unknown as MediaStream;
        },
        createLocalMeter: () => ({ getRms: () => 0, dispose: vi.fn() }),
        isSecureContext: () => true,
      },
      { enabled: true, inputMode: 'ptt', channel: 'team', deafened: false, radioFilter: true }
    );

    // Pre-room lobby ENABLE MIC
    expect(await mgr.requestMicrophone()).toBe('ready');
    expect(createdTracks.length).toBe(1);
    createdTracks[0].enabled = true;

    // Fresh enterRoom should preserve the ready lobby mic (muted initially, no second getUserMedia)
    mgr.enterRoom({
      localClientId: 'c2',
      mode: 'ctf',
      iceServers: [],
      localTeam: 'crimson_talon',
      sendState: () => eventOrder.push('voice_state'),
      sendSignal: (_to, sig) => eventOrder.push(`voice_signal:${sig.kind}`),
    });
    expect(createdTracks[0].stopped).toBe(false);
    expect(createdTracks[0].enabled).toBe(false);
    expect(mgr.getMicState()).toBe('ready');

    // Add opposite-team peer on TEAM (ineligible until we switch to ALL)
    mgr.updatePeers([
      {
        clientId: 'c1',
        actorId: 'human_c1',
        callsign: 'Enemy',
        team: 'azure_spire',
        enabled: true,
        channel: 'team',
        speaking: false,
        muted: false,
      },
      {
        clientId: 'c2',
        actorId: 'human_c2',
        callsign: 'Local',
        team: 'crimson_talon',
        enabled: true,
        channel: 'team',
        speaking: false,
        muted: false,
      },
    ]);
    eventOrder.length = 0;

    // Switch channel to ALL: voice_state MUST fire before voice_signal:offer
    mgr.setSettings({ channel: 'all' }, false);
    await Promise.resolve();
    await Promise.resolve();
    expect(eventOrder[0]).toBe('voice_state');
    expect(eventOrder).toContain('voice_signal:offer');
    expect(eventOrder.indexOf('voice_state')).toBeLessThan(eventOrder.indexOf('voice_signal:offer'));

    mgr.dispose();
  });

  it('keeps meterTrack enabled=true with cloned sendTrack for VAD and idle MIC LEVEL metering and wires analyser->zeroGain->destination (P1-V18.2-1)', async () => {
    FakeRTCPeerConnection.instances = [];
    class CloneableFakeTrack extends FakeMediaStreamTrack {
      readonly clones: CloneableFakeTrack[] = [];
      clone(): CloneableFakeTrack {
        const copy = new CloneableFakeTrack();
        copy.enabled = this.enabled;
        this.clones.push(copy);
        return copy;
      }
    }

    const meterTracks: CloneableFakeTrack[] = [];
    const connectedPairs: Array<[string, string]> = [];
    const disconnectedNodes: string[] = [];
    const fakeDestination = { name: 'destination' };
    const zeroGainNode = {
      gain: { value: 1 },
      connect: (dest: { name?: string }) => connectedPairs.push(['zeroGain', dest?.name ?? 'unknown']),
      disconnect: () => disconnectedNodes.push('zeroGain'),
    };
    const analyserNode = {
      fftSize: 256,
      smoothingTimeConstant: 0.35,
      connect: (dest: unknown) =>
        connectedPairs.push(['analyser', dest === zeroGainNode ? 'zeroGain' : 'unknown']),
      disconnect: () => disconnectedNodes.push('analyser'),
      getFloatTimeDomainData: (buf: Float32Array) => {
        // Real-browser MediaStreamAudioSourceNode behavior: outputs silence when meterTrack.enabled === false!
        const activeTrack = meterTracks[0];
        const amp = activeTrack && activeTrack.enabled && !activeTrack.stopped ? 0.12 : 0;
        buf.fill(amp);
      },
    };
    const sourceNode = {
      connect: (dest: unknown) =>
        connectedPairs.push(['source', dest === analyserNode ? 'analyser' : 'unknown']),
      disconnect: () => disconnectedNodes.push('source'),
    };
    const fakeAudioCtx = {
      state: 'running',
      destination: fakeDestination,
      createMediaStreamSource: () => sourceNode,
      createAnalyser: () => analyserNode,
      createGain: () => zeroGainNode,
    } as unknown as AudioContext;

    const soundMock = createMockSoundBridge();
    const bridgeWithRealMeter: VoiceSoundBridge = {
      ...soundMock.bridge,
      getAudioContext: () => fakeAudioCtx,
    };

    const mgr = new VoiceChatManager(
      bridgeWithRealMeter,
      {
        createPeerConnection: (cfg) => new FakeRTCPeerConnection(cfg) as unknown as RTCPeerConnection,
        getUserMedia: async () => {
          const track = new CloneableFakeTrack();
          meterTracks.push(track);
          return new FakeMediaStream([track]) as unknown as MediaStream;
        },
        isSecureContext: () => true,
      },
      { enabled: true, inputMode: 'ptt', channel: 'all', deafened: false, radioFilter: true, vadThresholdDb: -42 }
    );

    mgr.enterRoom({
      localClientId: 'c2',
      mode: 'ctf',
      iceServers: [],
      localTeam: 'crimson_talon',
      sendState: () => {},
      sendSignal: () => {},
    });
    mgr.updatePeers([
      {
        clientId: 'c1',
        actorId: 'human_c1',
        callsign: 'Alpha',
        team: 'crimson_talon',
        enabled: true,
        channel: 'all',
        speaking: false,
        muted: false,
      },
      {
        clientId: 'c2',
        actorId: 'human_c2',
        callsign: 'Bravo',
        team: 'crimson_talon',
        enabled: true,
        channel: 'all',
        speaking: false,
        muted: false,
      },
    ]);
    await Promise.resolve();
    await Promise.resolve();

    expect(await mgr.requestMicrophone()).toBe('ready');
    const meterTrack = meterTracks[0];
    expect(meterTrack.clones.length).toBe(1);
    const sendTrack = meterTrack.clones[0];

    // meterTrack stays enabled=true while idle; cloned sendTrack starts muted (enabled=false) and is attached to sender
    expect(meterTrack.enabled).toBe(true);
    expect(sendTrack.enabled).toBe(false);
    expect(FakeRTCPeerConnection.instances[0].transceivers[0].sender.track).toBe(sendTrack);

    // defaultCreateLocalMeter wired source -> analyser -> zeroGain(0) -> destination
    expect(zeroGainNode.gain.value).toBe(0);
    expect(connectedPairs).toEqual([
      ['source', 'analyser'],
      ['analyser', 'zeroGain'],
      ['zeroGain', 'destination'],
    ]);

    // Idle PTT tick still reads live Pause MIC LEVEL (> 0) without transmitting
    mgr.tick(0.016);
    expect(mgr.isTransmitting()).toBe(false);
    expect(sendTrack.enabled).toBe(false);
    expect(mgr.getHudSnapshot('V', 'N').localLevel).toBeGreaterThan(0.2);

    // Switch to Open Mic (VAD): live audio unlocks transmission immediately (zero deadlock!)
    mgr.setSettings({ inputMode: 'vad' }, false);
    mgr.tick(0.016);
    expect(mgr.isTransmitting()).toBe(true);
    expect(sendTrack.enabled).toBe(true);
    expect(meterTrack.enabled).toBe(true);

    // Teardown stops BOTH meterTrack and cloned sendTrack and disconnects all 3 audio nodes
    mgr.leaveRoom();
    expect(meterTrack.stopped).toBe(true);
    expect(sendTrack.stopped).toBe(true);
    expect(disconnectedNodes).toEqual(['source', 'analyser', 'zeroGain']);
    mgr.dispose();
  });
});
