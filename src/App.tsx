import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import {
  AudioPresets,
  Room,
  RoomEvent,
  Track,
  VideoPresets,
  type RemoteParticipant,
  type TrackPublishOptions,
} from 'livekit-client';
import { io, type Socket } from 'socket.io-client';
import './index.css';

// ============================================================================
// 1. TYPES & PERSIAN HELPERS
// ============================================================================
type AppRoute =
  | 'home'
  | 'student-login'
  | 'teacher-login'
  | 'teacher-dashboard'
  | 'teacher-classes'
  | 'create-class'
  | 'teacher-students'
  | 'change-password'
  | 'classroom';

type UserRole = 'teacher' | 'student' | null;
type ClassroomViewMode = 'dark-grid' | 'light-presentation';
type InfoModalType = 'about' | 'guide' | 'privacy' | 'support' | 'settings' | null;

interface ClassSession {
  id: string;
  title: string;
  code: string;
  status: 'active' | 'ended';
  studentCount: number;
  schedule: string;
  weekdays: string[];
  classDate: string;
  startTime: string;
  endTime: string;
  buttonVariant: 'tertiary' | 'primary';
  teacherName: string;
  globalChatEnabled: boolean;
  createdAt: string;
}

const PERSIAN_WEEKDAYS = [
  'شنبه',
  'یکشنبه',
  'دوشنبه',
  'سه‌شنبه',
  'چهارشنبه',
  'پنج‌شنبه',
  'جمعه',
] as const;

interface RosterStudent {
  id: string;
  classId: string;
  classTitle?: string;
  classCode?: string;
  name: string;
  grade: string;
  micAllowed: boolean;
}

interface LiveParticipant {
  socketId: string;
  userId: string;
  name: string;
  role: 'teacher' | 'student';
  avatar?: string;
  micAllowed: boolean;
  micOn: boolean;
  cameraOn: boolean;
  handRaised: boolean;
  screenSharing: boolean;
  screenStreamId?: string | null;
  online: boolean;
}

interface ChatMessage {
  id: string;
  classId: string;
  senderUserId?: string;
  senderName: string;
  senderRole: 'teacher' | 'student';
  text: string;
  time: string;
}

interface NotificationItem {
  id: string;
  title: string;
  time: string;
  unread: boolean;
}

function toPersianDigits(input: number | string): string {
  const persianDigits = ['۰', '۱', '۲', '۳', '۴', '۵', '۶', '۷', '۸', '۹'];
  return String(input).replace(/\d/g, (digit) => persianDigits[Number(digit)] ?? digit);
}

function toEnglishDigits(input: string): string {
  return input
    .replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x06f0))
    .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660));
}

async function copyTextToClipboard(text: string): Promise<boolean> {
  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fallback to execCommand below for iframes / non-secure contexts
    }
  }
  if (typeof document === 'undefined') return false;
  try {
    const textarea = document.createElement('textarea');
    textarea.value = text;
    textarea.setAttribute('readonly', '');
    textarea.style.position = 'fixed';
    textarea.style.top = '-9999px';
    textarea.style.opacity = '0';
    document.body.appendChild(textarea);
    textarea.focus();
    textarea.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(textarea);
    return ok;
  } catch {
    return false;
  }
}

function formatDurationPersian(totalSeconds: number): string {
  const hrs = Math.floor(totalSeconds / 3600);
  const mins = Math.floor((totalSeconds % 3600) / 60);
  const secs = totalSeconds % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  return toPersianDigits(`${pad(hrs)}:${pad(mins)}:${pad(secs)}`);
}

function formatIsoDateToPersian(isoDate: string): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(isoDate)) return '';
  const dt = new Date(`${isoDate}T12:00:00Z`);
  if (Number.isNaN(dt.getTime())) return '';
  try {
    return new Intl.DateTimeFormat('fa-IR', {
      year: 'numeric',
      month: 'long',
      day: 'numeric',
    }).format(dt);
  } catch {
    return toPersianDigits(isoDate);
  }
}

function buildSchedulePreview(params: {
  weekdays: string[];
  classDate: string;
  startTime: string;
  endTime: string;
}): string {
  const parts: string[] = [];
  if (params.weekdays.length > 0) {
    parts.push(params.weekdays.join(' و '));
  }
  if (params.classDate) {
    const formattedDate = formatIsoDateToPersian(params.classDate);
    if (formattedDate) parts.push(formattedDate);
  }
  if (params.startTime && params.endTime) {
    parts.push(`ساعت ${toPersianDigits(params.startTime)} تا ${toPersianDigits(params.endTime)}`);
  } else if (params.startTime) {
    parts.push(`شروع ساعت ${toPersianDigits(params.startTime)}`);
  } else if (params.endTime) {
    parts.push(`پایان ساعت ${toPersianDigits(params.endTime)}`);
  }
  return parts.join(' • ') || 'برگزاری آنلاین';
}

const IMAGES = {
  teacherHeaderAvatar:
    'https://lh3.googleusercontent.com/aida-public/AB6AXuD1e_tr-P1auOY-qyWWaRiqtpi3m1p5qdfqaF0f0z3t2GBVyCMohLwMcl1SvK9ogVMKiMqcaamGUb4mA1C5WjE6qRSZoiUeZJvZZgYB8HU2MS93e0fN17zQPcfxnSCbszftfMyFW4K4j3stlHjfouvCPdMnXBsjITqwjcB4b8vZOEEVLe2AtEdna7XKLUxTCVhL0b10WybE7XFHP0XTr5y1B-Mjo8A3uHLIqyBvNAu0',
  teacherFeaturedTile:
    'https://lh3.googleusercontent.com/aida-public/AB6AXuCljGfswblhmBMa1si_XLfx4YtR6cpjUKrMf0762Iwz5keu1wSiZL_9RiMSyJ03tzTslPnrf_kXpmvYMTaho5iaD8cF1TTBGgj7Gkna2q0t65Hbwhfc62B3D9-Oct1wdivfRTDpmYIdbFZilAcJlkTqqiP94RfW3JRMDmB7x77u1ZEc_wFRGBnmUdO4cWE0Wfb7CCasPGdEHnGmy5b9pWEiljldl69B77IQluViAf6u',
  presentationSlide:
    'https://lh3.googleusercontent.com/aida-public/AB6AXuBwxAJB6gNio1gD6m5Sqwww5E1ZtGuYHneAysJS2KNXJoMW6KH22d-81w1G_jgU0SmgdxxojNURXVA82lleIfIqS2PxuAe8SyjbTv7uAlh72zwZDpSDeItRgrEIMqprwi6JyFyf2IjM9l7ZD7nq8V-LCRFkCOT1rSnn_1DbE14iTUakB57CQmbbsLpoVZaZ9ff0SLbeq1TsidtzdyI9-Qg_pcSG2P1CqWaBJDA9JJda',
};

const DEFAULT_STUDENT_PROFILES = [
  {
    id: 'sara-mohammadi',
    name: 'سارا محمدی',
    grade: 'پایه نهم',
    avatar:
      'https://lh3.googleusercontent.com/aida-public/AB6AXuA-mEBsj-HGL-tvJb1yP7dh0Y92m44bLQFS3KWg-uEGXZJNpdxKyphLpMKtUE6unj-2KzO11PDkjAOGKERxcpCcoETCpv8WpNl9-FZwhMVle2GpGvXhxwxifTZbZjtnhUDZAbYX-lOsEV5-Nj-H0OSOmuhaCl3Q6d2qNziqcdIPsI2ksoORUFIm5XJXVr3fQClOyHUdvYi5Hwe0J_tS6VqhiqCH3AK3p7y4T62GOQUh',
  },
  {
    id: 'ali-rezaei',
    name: 'علی رضایی',
    grade: 'پایه نهم',
    avatar:
      'https://lh3.googleusercontent.com/aida-public/AB6AXuCb3y-mpK9miCa12eFFMErO52lkVuIjQfnORXc58jCVQ3ICff3K1IiOD86N9QUVuGpm8wWPOUuSnAnC6yxPGTaML_41Id0HJL1DEwU0Q-497_cE-eqk23_6u54VF77y-8x4hiTvs3dS6mQenmAHXugbQ3qcS5128yhAh30RHug-Irg-bGI_WrPVpUU9jHbULS0gx9r5sxYsa6VMy2qEoTCAkm06mRFZh3WdssO_PCg0',
  },
  {
    id: 'negar-karimi',
    name: 'نگار کریمی',
    grade: 'پایه دهم',
    avatar:
      'https://lh3.googleusercontent.com/aida-public/AB6AXuCoYiRk4S-eA10M9kGNclPxFcJVxRpbqR8dyPRvfBUvrK4ckXUR6VZJArcchA2iAYtOFy1oX7kKxw-7F0R5_AIfGGsvc22yfGgBFfke37xFF4WinC_kc27Bmfm94f2N2CZYniQ8wur0nDRPkOWu6ID5q2skyzCIRbRP_pcPk1CEG75FMfWnDRwP794be3uwu1Asp77o8_0KnqpuHV-FrRh-idzzArAP-chNt84ttSbZ',
  },
];

// ============================================================================
// 2. API CLIENT
// ============================================================================
const API_BASE = (import.meta.env.VITE_API_URL || '').replace(/\/$/, '');
const SOCKET_URL =
  (import.meta.env.VITE_SOCKET_URL || import.meta.env.VITE_API_URL || '').replace(/\/$/, '') ||
  undefined;

interface ApiClassRow {
  id: string;
  title: string;
  code: string;
  teacher_id: number;
  teacher_name: string;
  status: 'active' | 'ended';
  schedule: string;
  weekdays?: string;
  class_date?: string;
  start_time?: string;
  end_time?: string;
  global_chat_enabled: boolean;
  created_at: string;
  student_count?: number;
}

interface ApiStudentRow {
  id: string;
  class_id: string;
  name: string;
  grade: string;
  mic_allowed: boolean;
  classTitle?: string;
  classCode?: string;
}

async function requestJson<T>(
  path: string,
  options: RequestInit = {},
  token?: string | null
): Promise<T> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...((options.headers as Record<string, string>) || {}),
  };
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }
  const res = await fetch(`${API_BASE}${path}`, { ...options, headers });
  const contentType = res.headers.get('content-type') || '';
  const data = contentType.includes('application/json')
    ? await res.json().catch(() => ({}))
    : {};
  if (!res.ok) {
    if (
      !API_BASE &&
      typeof window !== 'undefined' &&
      window.location.hostname.endsWith('.github.io') &&
      res.status === 404
    ) {
      throw new Error(
        'سرور بک‌اند کلاس‌یار به نسخه گیت‌هاب پیجز متصل نشده است. لطفاً متغیر VITE_API_URL را تنظیم کنید یا از آدرس سرور اصلی استفاده نمایید.'
      );
    }
    throw new Error(typeof data?.error === 'string' ? data.error : 'خطا در ارتباط با سرور');
  }
  return data as T;
}

function mapApiClass(row: ApiClassRow, idx = 0): ClassSession {
  const weekdays = (row.weekdays || '')
    .split(/[،,]/)
    .map((d) => d.trim())
    .filter(Boolean);
  return {
    id: row.id,
    title: row.title,
    code: row.code,
    status: row.status,
    studentCount: Number(row.student_count ?? 0),
    schedule: row.schedule,
    weekdays,
    classDate: row.class_date || '',
    startTime: row.start_time || '',
    endTime: row.end_time || '',
    buttonVariant: idx % 2 === 0 ? 'tertiary' : 'primary',
    teacherName: row.teacher_name,
    globalChatEnabled: Boolean(row.global_chat_enabled),
    createdAt: row.created_at,
  };
}

function mapApiStudent(row: ApiStudentRow): RosterStudent {
  return {
    id: row.id,
    classId: row.class_id,
    classTitle: row.classTitle,
    classCode: row.classCode,
    name: row.name,
    grade: row.grade,
    micAllowed: Boolean(row.mic_allowed),
  };
}

// ============================================================================
// 3. REALTIME SOCKET.IO & WEBRTC HOOK
// ============================================================================
interface RoomRosterItem {
  id: string;
  name: string;
  grade: string;
  micAllowed: boolean;
}

interface PeerSenderBundle {
  audio?: RTCRtpSender;
  camera?: RTCRtpSender;
  screen?: RTCRtpSender;
}

interface RemotePeerMedia {
  audioStream: MediaStream | null;
  videoEntries: Array<{ id: string; trackId: string; stream: MediaStream }>;
  revision: number;
}

interface PeerRuntimeState {
  isInitiator: boolean;
  suppressNegotiation: boolean;
  isSyncingTracks: boolean;
  makingOffer: boolean;
  isHandlingRemoteOffer: boolean;
  ignoreOffer: boolean;
  isSettingRemoteAnswerPending: boolean;
  needsNegotiation: boolean;
  hasConnectedOnce: boolean;
  iceRestartCount: number;
  disconnectTimer: number | null;
  watchdogTimer: number | null;
  reconnectTimer: number | null;
  pendingCandidates: RTCIceCandidateInit[];
}

function getFriendlyMediaError(err: unknown, kind: 'audio' | 'video'): string {
  if (typeof window !== 'undefined' && !window.isSecureContext) {
    return 'دسترسی به دوربین و میکروفون فقط روی آدرس امن HTTPS امکان‌پذیر است.';
  }
  const name = err instanceof DOMException || err instanceof Error ? err.name : '';
  const deviceLabel = kind === 'audio' ? 'میکروفون' : 'دوربین';
  if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
    return `اجازه دسترسی به ${deviceLabel} داده نشد. لطفاً از تنظیمات مرورگر یا گوشی مجوز ${deviceLabel} را فعال کنید.`;
  }
  if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
    return `${deviceLabel} فعالی روی این دستگاه یافت نشد.`;
  }
  if (name === 'NotReadableError' || name === 'TrackStartError') {
    return `${deviceLabel} در حال استفاده توسط برنامه دیگری است. لطفاً آن را ببندید و دوباره تلاش کنید.`;
  }
  return `خطا در راه‌اندازی ${deviceLabel}. لطفاً مجوزهای مرورگر را بررسی کنید.`;
}

function useClassroomRealtime({
  token,
  classId,
  role,
  onNotify,
  onRoomClosed,
}: {
  token: string | null;
  classId: string | null;
  role: UserRole;
  onNotify: (msg: string) => void;
  onRoomClosed: () => void;
}) {
  const [connected, setConnected] = useState(false);
  const [roomClassCode, setRoomClassCode] = useState<string | null>(null);
  const [participants, setParticipants] = useState<LiveParticipant[]>([]);
  const [roster, setRoster] = useState<RoomRosterItem[]>([]);
  const [globalChatEnabled, setGlobalChatEnabled] = useState(true);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [selfSocketId, setSelfSocketId] = useState<string | null>(null);

  const [micAllowed, setMicAllowed] = useState<boolean>(role === 'teacher');
  const [micOn, setMicOn] = useState<boolean>(false);
  const [cameraOn, setCameraOn] = useState<boolean>(false);
  const [handRaised, setHandRaised] = useState<boolean>(false);
  const [screenSharing, setScreenSharing] = useState<boolean>(false);

  const [localStream, setLocalStream] = useState<MediaStream | null>(null);
  const [localScreenStream, setLocalScreenStream] = useState<MediaStream | null>(null);
  const [remoteMedia, setRemoteMedia] = useState<Record<string, RemotePeerMedia>>({});

  const socketRef = useRef<Socket | null>(null);
  const prevSocketIdRef = useRef<string | null>(null);
  const peersRef = useRef<Map<string, RTCPeerConnection>>(new Map());
  const peerSendersRef = useRef<Map<string, PeerSenderBundle>>(new Map());
  const peerStateRef = useRef<Map<string, PeerRuntimeState>>(new Map());
  const peerNegotiateRef = useRef<Map<string, (iceRestart?: boolean) => Promise<void>>>(new Map());
  const remoteTracksRef = useRef<
    Map<string, Map<string, { track: MediaStreamTrack; streamId: string }>>
  >(new Map());
  const boundRemoteTracksRef = useRef<WeakSet<MediaStreamTrack>>(new WeakSet());
  const remoteAudioStreamCacheRef = useRef<Map<string, MediaStream>>(new Map());
  const remoteVideoStreamCacheRef = useRef<Map<string, MediaStream>>(new Map());
  const iceServersRef = useRef<RTCIceServer[]>([
    {
      urls: [
        'stun:stun.l.google.com:19302',
        'stun:stun1.l.google.com:19302',
        'stun:stun2.l.google.com:19302',
        'stun:stun.cloudflare.com:3478',
        'stun:stun.relay.metered.ca:80',
      ],
    },
  ]);
  const iceTransportPolicyRef = useRef<RTCIceTransportPolicy>('all');
  const turnConfiguredRef = useRef<boolean>(false);
  const livekitModeRef = useRef<boolean>(false);
  const livekitRoomRef = useRef<Room | null>(null);
  const livekitSyncChainRef = useRef<Promise<void>>(Promise.resolve());
  const warnedTurnOnceRef = useRef<boolean>(false);
  const participantsRef = useRef<LiveParticipant[]>([]);
  const localStreamRef = useRef<MediaStream | null>(null);
  const localScreenRef = useRef<MediaStream | null>(null);
  const micOnRef = useRef<boolean>(false);
  const cameraOnRef = useRef<boolean>(false);
  const handRaisedRef = useRef<boolean>(false);
  const screenSharingRef = useRef<boolean>(false);
  const onNotifyRef = useRef(onNotify);
  const onRoomClosedRef = useRef(onRoomClosed);

  useEffect(() => {
    onNotifyRef.current = onNotify;
  }, [onNotify]);

  useEffect(() => {
    onRoomClosedRef.current = onRoomClosed;
  }, [onRoomClosed]);

  useEffect(() => {
    micOnRef.current = micOn;
  }, [micOn]);

  useEffect(() => {
    cameraOnRef.current = cameraOn;
  }, [cameraOn]);

  useEffect(() => {
    handRaisedRef.current = handRaised;
  }, [handRaised]);

  useEffect(() => {
    screenSharingRef.current = screenSharing;
  }, [screenSharing]);

  const rebuildRemotePeerMedia = useCallback((remoteSocketId: string) => {
    const pc = peersRef.current.get(remoteSocketId);
    let trackMap = remoteTracksRef.current.get(remoteSocketId);

    // Reconcile against live RTCRtpTransceiver receivers as the authoritative source of truth
    // so SDP renegotiation / msid updates NEVER drop still-live remote audio or video tracks.
    if (pc && pc.connectionState !== 'closed' && pc.signalingState !== 'closed') {
      const transceivers = typeof pc.getTransceivers === 'function' ? pc.getTransceivers() : [];
      for (const tr of transceivers) {
        if (tr.direction === 'stopped' || tr.currentDirection === 'stopped') continue;
        const receiverTrack = tr.receiver?.track;
        if (!receiverTrack || receiverTrack.readyState === 'ended') continue;
        if (!trackMap) {
          trackMap = new Map();
          remoteTracksRef.current.set(remoteSocketId, trackMap);
        }
        const existing = trackMap.get(receiverTrack.id);
        if (!existing || existing.track !== receiverTrack) {
          trackMap.set(receiverTrack.id, {
            track: receiverTrack,
            streamId: existing?.streamId || '__default__',
          });
        }
      }
    }

    if (!trackMap) {
      remoteAudioStreamCacheRef.current.delete(remoteSocketId);
      setRemoteMedia((prev) => {
        if (!(remoteSocketId in prev)) return prev;
        const next = { ...prev };
        delete next[remoteSocketId];
        return next;
      });
      return;
    }

    const liveAudioTracks: MediaStreamTrack[] = [];
    const liveVideoEntries: Array<{ id: string; trackId: string; stream: MediaStream }> = [];

    for (const [trackId, info] of Array.from(trackMap.entries())) {
      if (info.track.readyState === 'ended') {
        trackMap.delete(trackId);
        remoteVideoStreamCacheRef.current.delete(`${remoteSocketId}:${trackId}`);
        continue;
      }
      if (info.track.kind === 'audio') {
        liveAudioTracks.push(info.track);
      } else if (info.track.kind === 'video') {
        const cacheKey = `${remoteSocketId}:${info.track.id}`;
        let cachedVideoStream = remoteVideoStreamCacheRef.current.get(cacheKey);
        if (!cachedVideoStream || !cachedVideoStream.getVideoTracks().includes(info.track)) {
          cachedVideoStream = new MediaStream([info.track]);
          remoteVideoStreamCacheRef.current.set(cacheKey, cachedVideoStream);
        }
        liveVideoEntries.push({
          id: info.streamId,
          trackId: info.track.id,
          stream: cachedVideoStream,
        });
      }
    }

    let audioStream: MediaStream | null = null;
    if (liveAudioTracks.length > 0) {
      const existing = remoteAudioStreamCacheRef.current.get(remoteSocketId);
      const existingIds = existing
        ? existing
            .getAudioTracks()
            .map((t) => t.id)
            .sort()
            .join(',')
        : '';
      const nextIds = liveAudioTracks
        .map((t) => t.id)
        .sort()
        .join(',');
      if (existing && existingIds === nextIds) {
        audioStream = existing;
      } else {
        audioStream = new MediaStream(liveAudioTracks);
        remoteAudioStreamCacheRef.current.set(remoteSocketId, audioStream);
      }
    } else {
      remoteAudioStreamCacheRef.current.delete(remoteSocketId);
    }

    setRemoteMedia((prev) => ({
      ...prev,
      [remoteSocketId]: {
        audioStream,
        videoEntries: liveVideoEntries,
        revision: (prev[remoteSocketId]?.revision ?? 0) + 1,
      },
    }));
  }, []);

  const cleanupPeer = useCallback((remoteSocketId: string) => {
    const state = peerStateRef.current.get(remoteSocketId);
    if (state) {
      if (state.disconnectTimer !== null) window.clearTimeout(state.disconnectTimer);
      if (state.watchdogTimer !== null) window.clearTimeout(state.watchdogTimer);
      if (state.reconnectTimer !== null) window.clearTimeout(state.reconnectTimer);
    }
    const pc = peersRef.current.get(remoteSocketId);
    if (pc) {
      pc.onicecandidate = null;
      pc.ontrack = null;
      pc.onconnectionstatechange = null;
      pc.oniceconnectionstatechange = null;
      pc.onnegotiationneeded = null;
      pc.onsignalingstatechange = null;
      pc.close();
      peersRef.current.delete(remoteSocketId);
    }
    peerSendersRef.current.delete(remoteSocketId);
    peerStateRef.current.delete(remoteSocketId);
    peerNegotiateRef.current.delete(remoteSocketId);
    remoteTracksRef.current.delete(remoteSocketId);
    remoteAudioStreamCacheRef.current.delete(remoteSocketId);
    for (const key of Array.from(remoteVideoStreamCacheRef.current.keys())) {
      if (key.startsWith(`${remoteSocketId}:`)) {
        remoteVideoStreamCacheRef.current.delete(key);
      }
    }
    setRemoteMedia((prev) => {
      if (!(remoteSocketId in prev)) return prev;
      const next = { ...prev };
      delete next[remoteSocketId];
      return next;
    });
  }, []);

  const syncTracksToLiveKit = useCallback(
    (lkRoom: Room, stream: MediaStream | null, screen: MediaStream | null) => {
      const camTrack = stream?.getVideoTracks().find((t) => t.readyState === 'live') || null;
      const screenTrack = screen?.getVideoTracks().find((t) => t.readyState === 'live') || null;
      const audioTrack =
        stream?.getAudioTracks().find((t) => t.readyState === 'live' && t.enabled) || null;

      livekitSyncChainRef.current = livekitSyncChainRef.current
        .then(async () => {
          if (livekitRoomRef.current !== lkRoom || lkRoom.state !== 'connected') return;
          const lp = lkRoom.localParticipant;

          const syncOne = async (
            source: Track.Source,
            track: MediaStreamTrack | null,
            publishOpts: TrackPublishOptions
          ) => {
            const existingPub = lp.getTrackPublication(source);
            const existingTrack = existingPub?.track?.mediaStreamTrack || null;
            if (track) {
              if (existingTrack === track) return;
              if (existingTrack) {
                await lp.unpublishTrack(existingTrack, false).catch(() => {});
              }
              await lp.publishTrack(track, publishOpts).catch(() => {});
            } else if (existingTrack) {
              await lp.unpublishTrack(existingTrack, false).catch(() => {});
            }
          };

          await syncOne(Track.Source.Microphone, audioTrack, {
            source: Track.Source.Microphone,
            audioPreset: AudioPresets.speech,
            dtx: true,
            red: true,
          });
          await syncOne(Track.Source.Camera, camTrack, {
            source: Track.Source.Camera,
            simulcast: true,
            videoEncoding: { maxBitrate: 300_000, maxFramerate: 15 },
          });
          await syncOne(Track.Source.ScreenShare, screenTrack, {
            source: Track.Source.ScreenShare,
            simulcast: false,
            videoEncoding: { maxBitrate: 500_000, maxFramerate: 12 },
          });
        })
        .catch(() => {});
    },
    []
  );

  const syncTracksToPeers = useCallback(
    (stream: MediaStream | null, screen: MediaStream | null) => {
      if (livekitModeRef.current) {
        const lkRoom = livekitRoomRef.current;
        if (lkRoom) {
          syncTracksToLiveKit(lkRoom, stream, screen);
        }
        return;
      }

      const camTrack = stream?.getVideoTracks().find((t) => t.readyState === 'live') || null;
      const screenTrack = screen?.getVideoTracks().find((t) => t.readyState === 'live') || null;
      const audioTrack =
        stream?.getAudioTracks().find((t) => t.readyState === 'live' && t.enabled) || null;

      const peerCount = Math.max(1, participantsRef.current.length);
      // Audio-first bandwidth budget: keep video lightweight so speech never stutters on mobile data
      const targetVideoBitrate =
        peerCount <= 4 ? 260_000 : peerCount <= 10 ? 150_000 : 100_000;

      const applySenderQuality = async (
        sender: RTCRtpSender,
        kind: 'audio' | 'video',
        maxBitrate?: number
      ) => {
        try {
          const params = sender.getParameters();
          if (!params.encodings || params.encodings.length === 0) {
            params.encodings = [{}];
          }
          let changed = false;
          const enc = params.encodings[0] as RTCRtpEncodingParameters & { priority?: string };
          const desiredPriority = kind === 'audio' ? 'high' : 'low';
          if (enc.priority !== desiredPriority) {
            enc.priority = desiredPriority;
            changed = true;
          }
          if (kind === 'video' && maxBitrate && enc.maxBitrate !== maxBitrate) {
            enc.maxBitrate = maxBitrate;
            enc.maxFramerate = 15;
            changed = true;
          }
          if (changed) {
            await sender.setParameters(params);
          }
        } catch {
          // Some mobile browsers ignore dynamic setParameters before ICE connects
        }
      };

      const attachSenderTrack = async (
        pc: RTCPeerConnection,
        sender: RTCRtpSender,
        track: MediaStreamTrack | null,
        ownerStream: MediaStream | null,
        preferredDirection: RTCRtpTransceiverDirection
      ): Promise<boolean> => {
        const hadNoTrack = !sender.track;
        const trackChanged = sender.track !== track;
        if (trackChanged) {
          await sender.replaceTrack(track).catch(() => {});
          if (track && ownerStream && typeof sender.setStreams === 'function') {
            try {
              sender.setStreams(ownerStream);
            } catch {
              // Older browsers may ignore setStreams on replaced senders
            }
          }
        }
        if (track && (track.kind === 'video' || track.kind === 'audio')) {
          await applySenderQuality(
            sender,
            track.kind,
            track.kind === 'video' ? targetVideoBitrate : undefined
          );
        }
        const transceiver = pc.getTransceivers().find((tr) => tr.sender === sender);
      let requiresOffer = false;
      if (track && transceiver) {
        if (transceiver.direction !== preferredDirection && transceiver.direction !== 'sendrecv') {
          transceiver.direction = preferredDirection;
          requiresOffer = true;
        }
        const curDir = transceiver.currentDirection;
        if (curDir !== 'sendrecv' && curDir !== 'sendonly') {
          requiresOffer = true;
        }
        // Transitioning a previously trackless transceiver to a live track requires SDP renegotiation
        // so Safari / iOS / Android Chrome negotiate SSRC + msid cleanly and unmute the remote track.
        if (hadNoTrack) {
          requiresOffer = true;
        }
      }
      return requiresOffer;
    };

    for (const [remoteSocketId, pc] of peersRef.current.entries()) {
      if (pc.connectionState === 'closed' || pc.signalingState === 'closed') continue;
      const state = peerStateRef.current.get(remoteSocketId);
      // Wait for answerer's initial remote offer before attaching tracks to avoid m-line mismatch
      if (state && !state.isInitiator && !pc.remoteDescription) continue;

      const bundle = peerSendersRef.current.get(remoteSocketId) || {};
      peerSendersRef.current.set(remoteSocketId, bundle);

      void (async () => {
        if (pc.connectionState === 'closed' || pc.signalingState === 'closed') return;
        let needsRenegotiate = false;
        if (state) state.isSyncingTracks = true;
        try {
          if (camTrack && stream) {
            if (bundle.camera) {
              if (await attachSenderTrack(pc, bundle.camera, camTrack, stream, 'sendrecv')) {
                needsRenegotiate = true;
              }
            } else {
              try {
                const tr = pc.addTransceiver(camTrack, { direction: 'sendrecv', streams: [stream] });
                bundle.camera = tr.sender;
                needsRenegotiate = true;
              } catch {
                // ignore closed pc
              }
            }
          } else if (bundle.camera && bundle.camera.track) {
            await bundle.camera.replaceTrack(null).catch(() => {});
          }

          if (screenTrack && screen) {
            if (bundle.screen) {
              if (await attachSenderTrack(pc, bundle.screen, screenTrack, screen, 'sendonly')) {
                needsRenegotiate = true;
              }
            } else {
              try {
                bundle.screen = pc.addTrack(screenTrack, screen);
                needsRenegotiate = true;
              } catch {
                // ignore closed pc
              }
            }
          } else if (bundle.screen && bundle.screen.track) {
            await bundle.screen.replaceTrack(null).catch(() => {});
          }

          if (audioTrack && stream) {
            if (bundle.audio) {
              if (await attachSenderTrack(pc, bundle.audio, audioTrack, stream, 'sendrecv')) {
                needsRenegotiate = true;
              }
            } else {
              try {
                const tr = pc.addTransceiver(audioTrack, { direction: 'sendrecv', streams: [stream] });
                bundle.audio = tr.sender;
                needsRenegotiate = true;
              } catch {
                // ignore closed pc
              }
            }
          } else if (bundle.audio && bundle.audio.track) {
            await bundle.audio.replaceTrack(null).catch(() => {});
          }
        } finally {
          if (state) state.isSyncingTracks = false;
        }

        const postConn = pc.connectionState as RTCPeerConnectionState;
        const postSig = pc.signalingState as RTCSignalingState;
        if (needsRenegotiate && postConn !== 'closed' && postSig !== 'closed') {
          const runOffer = peerNegotiateRef.current.get(remoteSocketId);
          if (runOffer) void runOffer(false);
        }
      })();
    }
  }, [syncTracksToLiveKit]);

  const createPeerConnection = useCallback(
    (remoteSocketId: string, isInitiator: boolean) => {
      const existing = peersRef.current.get(remoteSocketId);
      if (existing && existing.connectionState !== 'closed' && existing.signalingState !== 'closed') {
        return existing;
      }
      if (existing) {
        cleanupPeer(remoteSocketId);
      }

      const pc = new RTCPeerConnection({
        iceServers: iceServersRef.current,
        iceTransportPolicy: iceTransportPolicyRef.current,
        iceCandidatePoolSize: 6,
      });
      peersRef.current.set(remoteSocketId, pc);

      const state: PeerRuntimeState = {
        isInitiator,
        suppressNegotiation: true,
        isSyncingTracks: false,
        makingOffer: false,
        isHandlingRemoteOffer: false,
        ignoreOffer: false,
        isSettingRemoteAnswerPending: false,
        needsNegotiation: false,
        hasConnectedOnce: false,
        iceRestartCount: 0,
        disconnectTimer: null,
        watchdogTimer: null,
        reconnectTimer: null,
        pendingCandidates: [],
      };
      peerStateRef.current.set(remoteSocketId, state);

      const runOfferNegotiation = async (iceRestart = false) => {
        if (pc.connectionState === 'closed' || pc.signalingState === 'closed') return;
        if (state.suppressNegotiation && !iceRestart) return;
        if (state.makingOffer || state.isHandlingRemoteOffer || pc.signalingState !== 'stable') {
          state.needsNegotiation = true;
          return;
        }
        state.needsNegotiation = false;
        try {
          state.makingOffer = true;
          const offer = await pc.createOffer(iceRestart ? { iceRestart: true } : undefined);
          if (state.isHandlingRemoteOffer || (pc.signalingState as RTCSignalingState) !== 'stable') {
            state.needsNegotiation = true;
            return;
          }
          await pc.setLocalDescription(offer);
          if (pc.localDescription && socketRef.current?.connected) {
            socketRef.current.emit('webrtc:offer', {
              toSocketId: remoteSocketId,
              sdp: {
                type: pc.localDescription.type,
                sdp: pc.localDescription.sdp,
              },
            });
          }
        } catch {
          // transient negotiation errors will be retried when signaling returns to stable
        } finally {
          state.makingOffer = false;
          const postSig = pc.signalingState as RTCSignalingState;
          if (state.needsNegotiation && !state.isHandlingRemoteOffer && postSig === 'stable') {
            void runOfferNegotiation(false);
          }
        }
      };

      peerNegotiateRef.current.set(remoteSocketId, runOfferNegotiation);

      const bundle: PeerSenderBundle = {};
      if (isInitiator) {
        const stream = localStreamRef.current;
        const screen = localScreenRef.current;
        const audioTrack =
          stream?.getAudioTracks().find((t) => t.readyState === 'live' && t.enabled) || null;
        const camTrack = stream?.getVideoTracks().find((t) => t.readyState === 'live') || null;
        const screenTrack = screen?.getVideoTracks().find((t) => t.readyState === 'live') || null;

        // Pre-allocate bidirectional sendrecv transceivers on stable m-lines.
        const audioTr = pc.addTransceiver(audioTrack || 'audio', {
          direction: 'sendrecv',
          ...(audioTrack && stream ? { streams: [stream] } : {}),
        });
        const cameraTr = pc.addTransceiver(camTrack || 'video', {
          direction: 'sendrecv',
          ...(camTrack && stream ? { streams: [stream] } : {}),
        });
        bundle.audio = audioTr.sender;
        bundle.camera = cameraTr.sender;

        if (screenTrack && screen) {
          bundle.screen = pc.addTrack(screenTrack, screen);
        }
      }
      peerSendersRef.current.set(remoteSocketId, bundle);

      pc.onicecandidate = (event) => {
        if (event.candidate && socketRef.current?.connected) {
          socketRef.current.emit('webrtc:ice-candidate', {
            toSocketId: remoteSocketId,
            candidate:
              typeof event.candidate.toJSON === 'function'
                ? event.candidate.toJSON()
                : event.candidate,
          });
        }
      };

      pc.ontrack = (event) => {
        const track = event.track;
        if (!track) return;
        const incomingStream = event.streams?.[0];

        let trackMap = remoteTracksRef.current.get(remoteSocketId);
        if (!trackMap) {
          trackMap = new Map();
          remoteTracksRef.current.set(remoteSocketId, trackMap);
        }
        const prevEntry = trackMap.get(track.id);
        const streamId = incomingStream?.id || prevEntry?.streamId || '__default__';
        trackMap.set(track.id, { track, streamId });

        const refresh = () => rebuildRemotePeerMedia(remoteSocketId);
        if (!boundRemoteTracksRef.current.has(track)) {
          boundRemoteTracksRef.current.add(track);
          track.addEventListener('unmute', refresh);
          track.addEventListener('mute', refresh);
          track.addEventListener('ended', () => {
            remoteTracksRef.current.get(remoteSocketId)?.delete(track.id);
            refresh();
          });
        }
        refresh();
      };

      const triggerIceRestartOrRequest = () => {
        if (pc.connectionState === 'closed' || pc.signalingState === 'closed') return;
        if (state.isInitiator) {
          state.suppressNegotiation = false;
          void runOfferNegotiation(true);
        } else if (socketRef.current?.connected) {
          socketRef.current.emit('webrtc:reconnect-request', { toSocketId: remoteSocketId });
        }
      };

      // Watchdog: if initial connection never reaches connected within 12s, re-trigger ICE/offer
      state.watchdogTimer = window.setTimeout(() => {
        state.watchdogTimer = null;
        if (
          !state.hasConnectedOnce &&
          pc.connectionState !== 'connected' &&
          pc.iceConnectionState !== 'connected' &&
          pc.iceConnectionState !== 'completed' &&
          pc.connectionState !== 'closed'
        ) {
          if (state.iceRestartCount < 2) {
            state.iceRestartCount += 1;
            triggerIceRestartOrRequest();
          }
        }
      }, 12000);

      const handleNetworkState = () => {
        const conn = pc.connectionState;
        const ice = pc.iceConnectionState;

        if (conn === 'connected' || ice === 'connected' || ice === 'completed') {
          state.hasConnectedOnce = true;
          state.iceRestartCount = 0;
          if (state.disconnectTimer !== null) {
            window.clearTimeout(state.disconnectTimer);
            state.disconnectTimer = null;
          }
          if (state.watchdogTimer !== null) {
            window.clearTimeout(state.watchdogTimer);
            state.watchdogTimer = null;
          }
          if (state.reconnectTimer !== null) {
            window.clearTimeout(state.reconnectTimer);
            state.reconnectTimer = null;
          }
          return;
        }

        if (conn === 'disconnected' || ice === 'disconnected') {
          if (state.disconnectTimer === null) {
            const delayMs = state.isInitiator ? 3500 : 5000;
            state.disconnectTimer = window.setTimeout(() => {
              state.disconnectTimer = null;
              if (
                pc.connectionState === 'disconnected' ||
                pc.connectionState === 'failed' ||
                pc.iceConnectionState === 'disconnected' ||
                pc.iceConnectionState === 'failed'
              ) {
                if (state.iceRestartCount < 2) {
                  state.iceRestartCount += 1;
                  triggerIceRestartOrRequest();
                }
              }
            }, delayMs);
          }
          return;
        }

        if (conn === 'failed' || ice === 'failed') {
          if (state.iceRestartCount < 2) {
            state.iceRestartCount += 1;
            const staggerMs = state.isInitiator ? 300 : 1600;
            if (state.reconnectTimer === null) {
              state.reconnectTimer = window.setTimeout(() => {
                state.reconnectTimer = null;
                triggerIceRestartOrRequest();
              }, staggerMs);
            }
          } else {
            if (!turnConfiguredRef.current && !warnedTurnOnceRef.current) {
              warnedTurnOnceRef.current = true;
              onNotifyRef.current(
                'اتصال مستقیم صوت و تصویر بین دو شبکه اینترنت متفاوت برقرار نشد. برای ارتباط بین سیم‌کارت و وای‌فای باید سرور TURN روی سرور تنظیم شود.'
              );
            }
            // Rebuild peer connection after backoff instead of leaving it permanently dead
            if (state.reconnectTimer === null) {
              state.reconnectTimer = window.setTimeout(() => {
                const stillPresent = participantsRef.current.some(
                  (p) => p.socketId === remoteSocketId
                );
                cleanupPeer(remoteSocketId);
                if (stillPresent && socketRef.current?.connected && socketRef.current.id) {
                  const shouldInit = socketRef.current.id > remoteSocketId;
                  const freshPc = createPeerConnection(remoteSocketId, shouldInit);
                  const freshState = peerStateRef.current.get(remoteSocketId);
                  if (shouldInit && freshState && freshPc.signalingState === 'stable') {
                    freshState.suppressNegotiation = false;
                    const runOffer = peerNegotiateRef.current.get(remoteSocketId);
                    if (runOffer) void runOffer(false);
                  } else if (!shouldInit) {
                    socketRef.current.emit('webrtc:reconnect-request', {
                      toSocketId: remoteSocketId,
                    });
                  }
                }
              }, 4000);
            }
          }
          return;
        }

        if (conn === 'closed' || ice === 'closed') {
          cleanupPeer(remoteSocketId);
        }
      };

      pc.onconnectionstatechange = handleNetworkState;
      pc.oniceconnectionstatechange = handleNetworkState;

      pc.onnegotiationneeded = () => {
        if (
          state.suppressNegotiation ||
          state.isSyncingTracks ||
          state.makingOffer ||
          state.isHandlingRemoteOffer
        ) {
          return;
        }
        void runOfferNegotiation(false);
      };

      pc.onsignalingstatechange = () => {
        if (pc.signalingState === 'stable' && !state.isHandlingRemoteOffer) {
          state.ignoreOffer = false;
          if (state.needsNegotiation && !state.suppressNegotiation && !state.makingOffer) {
            void runOfferNegotiation(false);
          }
        }
      };

      return pc;
    },
    [cleanupPeer, rebuildRemotePeerMedia]
  );

  useEffect(() => {
    if (!token || !classId) return;

    let isDisposed = false;
    let activeSocket: Socket | null = null;
    warnedTurnOnceRef.current = false;

    const refreshIceConfig = async () => {
      try {
        const cfg = await requestJson<{
          iceServers: RTCIceServer[];
          turnConfigured?: boolean;
          iceTransportPolicy?: RTCIceTransportPolicy;
          livekitConfigured?: boolean;
        }>('/api/webrtc/ice-config', {}, token);
        if (!isDisposed && Array.isArray(cfg.iceServers) && cfg.iceServers.length > 0) {
          iceServersRef.current = cfg.iceServers;
          turnConfiguredRef.current = Boolean(cfg.turnConfigured);
          iceTransportPolicyRef.current =
            cfg.iceTransportPolicy === 'relay' ? 'relay' : 'all';
        }
        return Boolean(cfg.livekitConfigured);
      } catch {
        // Fallback to default STUN servers
        return false;
      }
    };

    const rebuildLiveKitParticipant = (participant: RemoteParticipant) => {
      const identityKey = participant.identity;
      if (!identityKey) return;
      const liveAudioTracks: MediaStreamTrack[] = [];
      const liveVideoEntries: Array<{ id: string; trackId: string; stream: MediaStream }> = [];

      for (const pub of participant.trackPublications.values()) {
        const mediaTrack = pub.track?.mediaStreamTrack;
        if (!mediaTrack || mediaTrack.readyState === 'ended') continue;
        if (pub.kind === Track.Kind.Audio) {
          liveAudioTracks.push(mediaTrack);
        } else if (pub.kind === Track.Kind.Video) {
          const cacheKey = `${identityKey}:${mediaTrack.id}`;
          let cachedVideoStream = remoteVideoStreamCacheRef.current.get(cacheKey);
          if (!cachedVideoStream || !cachedVideoStream.getVideoTracks().includes(mediaTrack)) {
            cachedVideoStream = new MediaStream([mediaTrack]);
            remoteVideoStreamCacheRef.current.set(cacheKey, cachedVideoStream);
          }
          liveVideoEntries.push({
            id: pub.source === Track.Source.ScreenShare ? '__screen__' : '__camera__',
            trackId: mediaTrack.id,
            stream: cachedVideoStream,
          });
        }
      }

      let audioStream: MediaStream | null = null;
      if (liveAudioTracks.length > 0) {
        const existing = remoteAudioStreamCacheRef.current.get(identityKey);
        const existingIds = existing
          ? existing
              .getAudioTracks()
              .map((t) => t.id)
              .sort()
              .join(',')
          : '';
        const nextIds = liveAudioTracks
          .map((t) => t.id)
          .sort()
          .join(',');
        if (existing && existingIds === nextIds) {
          audioStream = existing;
        } else {
          audioStream = new MediaStream(liveAudioTracks);
          remoteAudioStreamCacheRef.current.set(identityKey, audioStream);
        }
      } else {
        remoteAudioStreamCacheRef.current.delete(identityKey);
      }

      setRemoteMedia((prev) => ({
        ...prev,
        [identityKey]: {
          audioStream,
          videoEntries: liveVideoEntries,
          revision: (prev[identityKey]?.revision ?? 0) + 1,
        },
      }));
    };

    const removeLiveKitParticipant = (identityKey: string) => {
      remoteAudioStreamCacheRef.current.delete(identityKey);
      for (const key of Array.from(remoteVideoStreamCacheRef.current.keys())) {
        if (key.startsWith(`${identityKey}:`)) {
          remoteVideoStreamCacheRef.current.delete(key);
        }
      }
      setRemoteMedia((prev) => {
        if (!(identityKey in prev)) return prev;
        const next = { ...prev };
        delete next[identityKey];
        return next;
      });
    };

    const connectLiveKitSfu = async (): Promise<boolean> => {
      try {
        const lkInfo = await requestJson<{
          url: string;
          token: string;
          roomName: string;
          identity: string;
          iceTransportPolicy?: RTCIceTransportPolicy;
        }>(
          '/api/webrtc/livekit-token',
          {
            method: 'POST',
            body: JSON.stringify({ classId }),
          },
          token
        );
        if (isDisposed || !lkInfo?.url || !lkInfo?.token) return false;

        const lkRoom = new Room({
          adaptiveStream: true,
          dynacast: true,
          videoCaptureDefaults: {
            resolution: VideoPresets.h360.resolution,
          },
          publishDefaults: {
            audioPreset: AudioPresets.speech,
            videoEncoding: { maxBitrate: 300_000, maxFramerate: 15 },
            simulcast: true,
            dtx: true,
            red: true,
          },
        });

        lkRoom.on(RoomEvent.TrackSubscribed, (_track, _pub, participant) => {
          rebuildLiveKitParticipant(participant);
        });
        lkRoom.on(RoomEvent.TrackUnsubscribed, (_track, _pub, participant) => {
          rebuildLiveKitParticipant(participant);
        });
        lkRoom.on(RoomEvent.TrackMuted, (_pub, participant) => {
          if (participant !== lkRoom.localParticipant) {
            rebuildLiveKitParticipant(participant as RemoteParticipant);
          }
        });
        lkRoom.on(RoomEvent.TrackUnmuted, (_pub, participant) => {
          if (participant !== lkRoom.localParticipant) {
            rebuildLiveKitParticipant(participant as RemoteParticipant);
          }
        });
        lkRoom.on(RoomEvent.ParticipantDisconnected, (participant) => {
          removeLiveKitParticipant(participant.identity);
        });
        lkRoom.on(RoomEvent.Reconnected, () => {
          for (const rp of lkRoom.remoteParticipants.values()) {
            rebuildLiveKitParticipant(rp);
          }
          syncTracksToLiveKit(lkRoom, localStreamRef.current, localScreenRef.current);
        });

        await lkRoom.connect(lkInfo.url, lkInfo.token, {
          rtcConfig: {
            iceTransportPolicy: lkInfo.iceTransportPolicy === 'relay' ? 'relay' : 'all',
          },
        });
        if (isDisposed) {
          await lkRoom.disconnect();
          return false;
        }

        livekitModeRef.current = true;
        livekitRoomRef.current = lkRoom;

        for (const rp of lkRoom.remoteParticipants.values()) {
          rebuildLiveKitParticipant(rp);
        }
        syncTracksToLiveKit(lkRoom, localStreamRef.current, localScreenRef.current);
        return true;
      } catch {
        livekitModeRef.current = false;
        livekitRoomRef.current = null;
        return false;
      }
    };

    const initRealtime = async () => {
      const hasLiveKit = await refreshIceConfig();
      if (isDisposed) return;

      if (hasLiveKit) {
        await connectLiveKitSfu();
        if (isDisposed) return;
      }

      const socket = io(SOCKET_URL, {
        auth: { token, classId },
        reconnection: true,
        reconnectionAttempts: 20,
        reconnectionDelay: 1000,
        reconnectionDelayMax: 5000,
      });
      activeSocket = socket;
      socketRef.current = socket;

      const ensurePeerWithDeterministicOffer = (remoteSocketId: string) => {
        if (livekitModeRef.current) return;
        if (!remoteSocketId || !socket.id || remoteSocketId === socket.id) return;
        const alreadyExists = peersRef.current.has(remoteSocketId);
        // Deterministic initiator: higher socketId pre-allocates sendrecv transceivers & sends the initial offer
        const shouldInitiate = socket.id > remoteSocketId;
        const pc = createPeerConnection(remoteSocketId, shouldInitiate);
        const state = peerStateRef.current.get(remoteSocketId);
        if (!alreadyExists && shouldInitiate && state) {
          state.suppressNegotiation = false;
          if (pc.signalingState === 'stable') {
            const runOffer = peerNegotiateRef.current.get(remoteSocketId);
            if (runOffer) void runOffer(false);
          }
        }
      };

      socket.on('connect', () => {
        const nextId = socket.id ?? null;
        if (prevSocketIdRef.current && nextId && prevSocketIdRef.current !== nextId) {
          // Socket reconnected with a brand-new socketId; refresh ICE config and discard stale PeerConnections
          void refreshIceConfig();
          for (const sid of Array.from(peersRef.current.keys())) {
            cleanupPeer(sid);
          }
        }
        prevSocketIdRef.current = nextId;
        setConnected(true);
        setSelfSocketId(nextId);

        // Restore active local media status on server after reconnect
        if (
          micOnRef.current ||
          cameraOnRef.current ||
          handRaisedRef.current ||
          screenSharingRef.current
        ) {
          socket.emit('media:update', {
            micOn: micOnRef.current,
            cameraOn: cameraOnRef.current,
            handRaised: handRaisedRef.current,
            screenSharing: screenSharingRef.current,
            screenStreamId: localScreenRef.current?.id ?? null,
          });
        }
      });

      socket.on('disconnect', () => setConnected(false));

      socket.on('room:error', (p: { error?: string }) => {
        if (p?.error) onNotifyRef.current(p.error);
      });

      socket.on('room:ended', (p: { reason?: string }) => {
        socket.io.opts.reconnection = false;
        socket.disconnect();
        onNotifyRef.current(p?.reason || 'کلاس به پایان رسید.');
        onRoomClosedRef.current();
      });

      socket.on('room:kicked', (p: { reason?: string }) => {
        socket.io.opts.reconnection = false;
        socket.disconnect();
        onNotifyRef.current(p?.reason || 'دسترسی شما به این کلاس حذف شد.');
        onRoomClosedRef.current();
      });

      socket.on('permission:denied', (p: { reason?: string }) => {
        if (p?.reason) onNotifyRef.current(p.reason);
      });

      socket.on('permission:mic-updated', (p: { allowed?: boolean }) => {
        const allowed = Boolean(p?.allowed);
        setMicAllowed(allowed);
        if (!allowed) {
          setMicOn(false);
          const audioTrack = localStreamRef.current?.getAudioTracks()[0];
          if (audioTrack) audioTrack.enabled = false;
          syncTracksToPeers(localStreamRef.current, localScreenRef.current);
          onNotifyRef.current('مدرس دسترسی میکروفون شما را بست');
        } else {
          onNotifyRef.current('مدرس اجازه استفاده از میکروفون را به شما داد');
        }
      });

      socket.on(
        'room:state',
        (payload: {
          classInfo: { code?: string; globalChatEnabled: boolean };
          participants: LiveParticipant[];
          roster: RoomRosterItem[];
        }) => {
          const list = payload.participants || [];
          participantsRef.current = list;
          setParticipants(list);
          setRoster(payload.roster || []);
          setGlobalChatEnabled(Boolean(payload.classInfo?.globalChatEnabled));
          if (payload.classInfo?.code) {
            setRoomClassCode(payload.classInfo.code);
          }

          const me = list.find((p) => p.socketId === socket.id);
          if (me) {
            setMicAllowed(me.micAllowed);
            setHandRaised(me.handRaised);

            // Enforce server mic revocation immediately, but avoid clobbering active local tracks
            // due to an out-of-order room:state broadcast right after toggling camera/mic.
            if (!me.micAllowed && micOnRef.current) {
              setMicOn(false);
              localStreamRef.current?.getAudioTracks().forEach((t) => {
                t.enabled = false;
              });
              syncTracksToPeers(localStreamRef.current, localScreenRef.current);
            } else {
              const hasLocalLiveAudio = Boolean(
                localStreamRef.current
                  ?.getAudioTracks()
                  .some((t) => t.readyState === 'live' && t.enabled)
              );
              if (me.micAllowed && hasLocalLiveAudio && !me.micOn && micOnRef.current) {
                socket.emit('media:update', { micOn: true });
              } else if (!hasLocalLiveAudio) {
                setMicOn(me.micOn);
              }
            }

            const hasLocalLiveCam = Boolean(
              localStreamRef.current?.getVideoTracks().some((t) => t.readyState === 'live')
            );
            if (hasLocalLiveCam && !me.cameraOn && cameraOnRef.current) {
              socket.emit('media:update', { cameraOn: true });
            } else if (!hasLocalLiveCam) {
              setCameraOn(me.cameraOn);
            }

            const hasLocalLiveScreen = Boolean(
              localScreenRef.current?.getVideoTracks().some((t) => t.readyState === 'live')
            );
            if (!hasLocalLiveScreen) {
              setScreenSharing(me.screenSharing);
            }
          }

          // Reconcile PeerConnections with live participants list:
          const activeIds = new Set(list.map((p) => p.socketId));
          for (const sid of Array.from(peersRef.current.keys())) {
            if (!activeIds.has(sid)) {
              cleanupPeer(sid);
            }
          }
          for (const p of list) {
            if (p.socketId !== socket.id) {
              ensurePeerWithDeterministicOffer(p.socketId);
            }
          }
        }
      );

      socket.on('chat:history', (p: { messages: ChatMessage[] }) => setMessages(p.messages || []));

      socket.on('chat:message', (msg: ChatMessage) => {
        setMessages((prev) => (prev.some((m) => m.id === msg.id) ? prev : [...prev, msg]));
      });

      socket.on('room:peer-joined', (payload: { socketId: string }) => {
        if (!payload?.socketId || payload.socketId === socket.id) return;
        ensurePeerWithDeterministicOffer(payload.socketId);
      });

      socket.on(
        'webrtc:offer',
        async (payload: { fromSocketId: string; sdp: RTCSessionDescriptionInit }) => {
          if (livekitModeRef.current) return;
          if (!payload?.fromSocketId || !payload?.sdp || payload.fromSocketId === socket.id) return;
          const isInitiator = Boolean(socket.id && socket.id > payload.fromSocketId);
          const pc = createPeerConnection(payload.fromSocketId, isInitiator);
          const state = peerStateRef.current.get(payload.fromSocketId);
          if (!state) return;

          const polite = Boolean(socket.id && socket.id < payload.fromSocketId);
          const readyForOffer =
            !state.makingOffer &&
            (pc.signalingState === 'stable' || state.isSettingRemoteAnswerPending);
          const offerCollision = !readyForOffer;
          state.ignoreOffer = !polite && offerCollision;
          if (state.ignoreOffer) return;

          try {
            state.isHandlingRemoteOffer = true;
            if (offerCollision && pc.signalingState !== 'stable') {
              await pc.setLocalDescription({ type: 'rollback' });
            }
            await pc.setRemoteDescription(new RTCSessionDescription(payload.sdp));
            state.ignoreOffer = false;

            // Pair incoming transceivers into our sender bundle and set bidirectional sendrecv
            // so the answerer immediately streams its active mic/camera on the matched m-lines.
            const bundle = peerSendersRef.current.get(payload.fromSocketId) || {};
            peerSendersRef.current.set(payload.fromSocketId, bundle);
            const transceivers = pc.getTransceivers();
            const audioTr = transceivers.find((t) => t.receiver.track?.kind === 'audio');
            const videoTrs = transceivers.filter((t) => t.receiver.track?.kind === 'video');

            if (audioTr && !bundle.audio) {
              bundle.audio = audioTr.sender;
            }
            if (videoTrs[0] && !bundle.camera) {
              bundle.camera = videoTrs[0].sender;
            }
            if (audioTr && audioTr.direction !== 'sendrecv') {
              audioTr.direction = 'sendrecv';
            }
            if (videoTrs[0] && videoTrs[0].direction !== 'sendrecv') {
              videoTrs[0].direction = 'sendrecv';
            }

            const localStreamNow = localStreamRef.current;
            const liveAudio =
              localStreamNow?.getAudioTracks().find((t) => t.readyState === 'live' && t.enabled) ||
              null;
            const liveCam =
              localStreamNow?.getVideoTracks().find((t) => t.readyState === 'live') || null;
            if (bundle.audio && liveAudio && bundle.audio.track !== liveAudio) {
              await bundle.audio.replaceTrack(liveAudio).catch(() => {});
              if (localStreamNow && typeof bundle.audio.setStreams === 'function') {
                try {
                  bundle.audio.setStreams(localStreamNow);
                } catch {
                  // ignore
                }
              }
            }
            if (bundle.camera && liveCam && bundle.camera.track !== liveCam) {
              await bundle.camera.replaceTrack(liveCam).catch(() => {});
              if (localStreamNow && typeof bundle.camera.setStreams === 'function') {
                try {
                  bundle.camera.setStreams(localStreamNow);
                } catch {
                  // ignore
                }
              }
            }

            rebuildRemotePeerMedia(payload.fromSocketId);

            if (state.pendingCandidates.length) {
              const queued = state.pendingCandidates.splice(0);
              for (const cand of queued) {
                await pc.addIceCandidate(new RTCIceCandidate(cand)).catch(() => {});
              }
            }
            const answer = await pc.createAnswer();
            await pc.setLocalDescription(answer);
            state.suppressNegotiation = false;
            if (pc.localDescription) {
              socket.emit('webrtc:answer', {
                toSocketId: payload.fromSocketId,
                sdp: {
                  type: pc.localDescription.type,
                  sdp: pc.localDescription.sdp,
                },
              });
            }

            // If answerer is already screen sharing, attach screen track now that initial handshake is stable
            if (localScreenRef.current?.getVideoTracks().some((t) => t.readyState === 'live')) {
              syncTracksToPeers(localStreamRef.current, localScreenRef.current);
            }
          } catch {
            // If signaling gets out of sync, next renegotiation or reconnect recovers cleanly
          } finally {
            state.isHandlingRemoteOffer = false;
            const postSig = pc.signalingState as RTCSignalingState;
            if (state.needsNegotiation && !state.suppressNegotiation && postSig === 'stable') {
              const runOffer = peerNegotiateRef.current.get(payload.fromSocketId);
              if (runOffer) void runOffer(false);
            }
          }
        }
      );

      socket.on(
        'webrtc:answer',
        async (payload: { fromSocketId: string; sdp: RTCSessionDescriptionInit }) => {
          const pc = peersRef.current.get(payload.fromSocketId);
          const state = peerStateRef.current.get(payload.fromSocketId);
          if (!pc || !state || !payload?.sdp) return;
          if (pc.signalingState !== 'have-local-offer') return;
          try {
            state.isSettingRemoteAnswerPending = true;
            await pc.setRemoteDescription(new RTCSessionDescription(payload.sdp));
            state.ignoreOffer = false;
            state.suppressNegotiation = false;
            rebuildRemotePeerMedia(payload.fromSocketId);
            if (state.pendingCandidates.length) {
              const queued = state.pendingCandidates.splice(0);
              for (const cand of queued) {
                await pc.addIceCandidate(new RTCIceCandidate(cand)).catch(() => {});
              }
            }
            const postSig = pc.signalingState as RTCSignalingState;
            if (state.needsNegotiation && postSig === 'stable') {
              const runOffer = peerNegotiateRef.current.get(payload.fromSocketId);
              if (runOffer) void runOffer(false);
            }
          } catch {
            // ignore stale answers
          } finally {
            state.isSettingRemoteAnswerPending = false;
          }
        }
      );

      socket.on(
        'webrtc:ice-candidate',
        async (payload: { fromSocketId: string; candidate: RTCIceCandidateInit }) => {
          if (livekitModeRef.current) return;
          if (!payload?.fromSocketId || !payload?.candidate || payload.fromSocketId === socket.id) {
            return;
          }
          const isInitiator = Boolean(socket.id && socket.id > payload.fromSocketId);
          const pc = createPeerConnection(payload.fromSocketId, isInitiator);
          const state = peerStateRef.current.get(payload.fromSocketId);
          if (!state || state.ignoreOffer) return;
          if (!pc.remoteDescription || !pc.remoteDescription.type) {
            state.pendingCandidates.push(payload.candidate);
            return;
          }
          try {
            await pc.addIceCandidate(new RTCIceCandidate(payload.candidate));
          } catch {
            // ignore candidates for rolled-back generations
          }
        }
      );

      socket.on('webrtc:reconnect-request', (payload: { fromSocketId?: string }) => {
        if (livekitModeRef.current) return;
        const remoteId = payload?.fromSocketId;
        if (!remoteId || !socket.id || remoteId === socket.id) return;
        const isInit = socket.id > remoteId;
        const existingPc = peersRef.current.get(remoteId);
        if (!existingPc || existingPc.connectionState === 'closed') {
          const freshPc = createPeerConnection(remoteId, isInit);
          const freshState = peerStateRef.current.get(remoteId);
          if (freshState && freshPc.signalingState === 'stable') {
            freshState.suppressNegotiation = false;
            const runOffer = peerNegotiateRef.current.get(remoteId);
            if (runOffer) void runOffer(false);
          }
          return;
        }
        const st = peerStateRef.current.get(remoteId);
        if (st) {
          st.suppressNegotiation = false;
          st.iceRestartCount = 0;
        }
        const runOffer = peerNegotiateRef.current.get(remoteId);
        if (runOffer) void runOffer(true);
      });

      socket.on('room:peer-left', (p: { socketId: string }) => {
        if (p?.socketId) cleanupPeer(p.socketId);
      });
    };

    const handleOnline = () => {
      if (isDisposed) return;
      void refreshIceConfig();
      for (const [sid, pc] of peersRef.current.entries()) {
        if (
          pc.connectionState === 'disconnected' ||
          pc.connectionState === 'failed' ||
          pc.iceConnectionState === 'disconnected' ||
          pc.iceConnectionState === 'failed'
        ) {
          const st = peerStateRef.current.get(sid);
          if (st) {
            st.iceRestartCount = 0;
            st.suppressNegotiation = false;
          }
          const runOffer = peerNegotiateRef.current.get(sid);
          if (runOffer) void runOffer(true);
        }
      }
    };
    window.addEventListener('online', handleOnline);

    void initRealtime();

    return () => {
      isDisposed = true;
      window.removeEventListener('online', handleOnline);
      prevSocketIdRef.current = null;
      participantsRef.current = [];
      if (activeSocket) {
        activeSocket.io.opts.reconnection = false;
        activeSocket.disconnect();
      }
      socketRef.current = null;
      setRoomClassCode(null);
      if (livekitRoomRef.current) {
        void livekitRoomRef.current.disconnect().catch(() => {});
        livekitRoomRef.current = null;
      }
      livekitModeRef.current = false;
      for (const sid of Array.from(peersRef.current.keys())) cleanupPeer(sid);
      setRemoteMedia({});
      if (localStreamRef.current) {
        localStreamRef.current.getTracks().forEach((t) => t.stop());
        localStreamRef.current = null;
        setLocalStream(null);
      }
      if (localScreenRef.current) {
        localScreenRef.current.getTracks().forEach((t) => t.stop());
        localScreenRef.current = null;
        setLocalScreenStream(null);
      }
      setConnected(false);
    };
  }, [token, classId, cleanupPeer, createPeerConnection, syncTracksToLiveKit, syncTracksToPeers]);

  const ensureMediaStream = useCallback(async (wantAudio: boolean, wantVideo: boolean) => {
    if (!navigator.mediaDevices?.getUserMedia) {
      throw new Error('مرورگر شما از دسترسی دوربین و میکروفون پشتیبانی نمی‌کند.');
    }
    const current = localStreamRef.current || new MediaStream();
    // Prune any ended tracks (e.g. unplugged headset or reclaimed Android camera)
    current.getTracks().forEach((t) => {
      if (t.readyState === 'ended') {
        current.removeTrack(t);
      }
    });

    const needsAudio = wantAudio && current.getAudioTracks().length === 0;
    const needsVideo = wantVideo && current.getVideoTracks().length === 0;
    if (needsAudio || needsVideo) {
      const preferredConstraints: MediaStreamConstraints = {
        audio: needsAudio
          ? {
              echoCancellation: true,
              noiseSuppression: true,
              autoGainControl: true,
              channelCount: 1,
            }
          : false,
        video: needsVideo
          ? {
              facingMode: 'user',
              width: { ideal: 480, max: 640 },
              height: { ideal: 360, max: 480 },
              frameRate: { ideal: 15, max: 20 },
            }
          : false,
      };
      let fresh: MediaStream;
      try {
        fresh = await navigator.mediaDevices.getUserMedia(preferredConstraints);
      } catch (err) {
        const name = err instanceof DOMException || err instanceof Error ? err.name : '';
        if (name === 'OverconstrainedError' || name === 'ConstraintNotSatisfiedError') {
          fresh = await navigator.mediaDevices.getUserMedia({
            audio: needsAudio,
            video: needsVideo,
          });
        } else {
          throw err;
        }
      }
      fresh.getTracks().forEach((track) => current.addTrack(track));
      localStreamRef.current = current;
      setLocalStream(new MediaStream(current.getTracks()));
    }
    return current;
  }, []);

  const toggleMic = useCallback(async () => {
    if (role === 'student' && !micAllowed) {
      onNotifyRef.current('ابتدا باید مجوز میکروفون را از مدرس دریافت کنید.');
      return;
    }
    const nextMic = !micOn;
    if (nextMic) {
      try {
        const stream = await ensureMediaStream(true, false);
        stream.getAudioTracks().forEach((t) => {
          t.enabled = true;
        });
        syncTracksToPeers(stream, localScreenRef.current);
      } catch (err) {
        onNotifyRef.current(getFriendlyMediaError(err, 'audio'));
        setMicOn(false);
        socketRef.current?.emit('media:update', { micOn: false });
        return;
      }
    } else if (localStreamRef.current) {
      localStreamRef.current.getAudioTracks().forEach((t) => {
        t.enabled = false;
      });
      syncTracksToPeers(localStreamRef.current, localScreenRef.current);
    }
    setMicOn(nextMic);
    socketRef.current?.emit('media:update', { micOn: nextMic });
  }, [role, micAllowed, micOn, ensureMediaStream, syncTracksToPeers]);

  const toggleCamera = useCallback(async () => {
    const nextCam = !cameraOn;
    if (nextCam) {
      try {
        const stream = await ensureMediaStream(false, true);
        stream.getVideoTracks().forEach((t) => {
          t.enabled = true;
        });
        setLocalStream(new MediaStream(stream.getTracks()));
        syncTracksToPeers(stream, localScreenRef.current);
      } catch (err) {
        onNotifyRef.current(getFriendlyMediaError(err, 'video'));
        setCameraOn(false);
        socketRef.current?.emit('media:update', { cameraOn: false });
        return;
      }
    } else if (localStreamRef.current) {
      localStreamRef.current.getVideoTracks().forEach((t) => {
        t.stop();
        localStreamRef.current?.removeTrack(t);
      });
      setLocalStream(
        localStreamRef.current.getTracks().length > 0
          ? new MediaStream(localStreamRef.current.getTracks())
          : null
      );
      syncTracksToPeers(localStreamRef.current, localScreenRef.current);
    }
    setCameraOn(nextCam);
    socketRef.current?.emit('media:update', { cameraOn: nextCam });
  }, [cameraOn, ensureMediaStream, syncTracksToPeers]);

  const toggleScreenShare = useCallback(async (): Promise<boolean> => {
    if (role !== 'teacher') {
      onNotifyRef.current('فقط مدرس مجاز به اشتراک‌گذاری صفحه نمایش است.');
      return false;
    }
    if (screenSharing) {
      if (localScreenRef.current) {
        localScreenRef.current.getTracks().forEach((t) => t.stop());
        localScreenRef.current = null;
        setLocalScreenStream(null);
      }
      setScreenSharing(false);
      syncTracksToPeers(localStreamRef.current, null);
      socketRef.current?.emit('media:update', { screenSharing: false, screenStreamId: null });
      return false;
    }
    if (!navigator.mediaDevices?.getDisplayMedia) {
      onNotifyRef.current('اشتراک‌گذاری صفحه نمایش در مرورگر این دستگاه پشتیبانی نمی‌شود.');
      return false;
    }
    try {
      const screen = await navigator.mediaDevices.getDisplayMedia({ video: true });
      localScreenRef.current = screen;
      setLocalScreenStream(screen);
      setScreenSharing(true);
      syncTracksToPeers(localStreamRef.current, screen);
      socketRef.current?.emit('media:update', {
        screenSharing: true,
        screenStreamId: screen.id,
      });
      const videoTrack = screen.getVideoTracks()[0];
      if (videoTrack) {
        videoTrack.onended = () => {
          localScreenRef.current = null;
          setLocalScreenStream(null);
          setScreenSharing(false);
          syncTracksToPeers(localStreamRef.current, null);
          socketRef.current?.emit('media:update', { screenSharing: false, screenStreamId: null });
        };
      }
      return true;
    } catch {
      onNotifyRef.current('اشتراک‌گذاری صفحه لغو شد.');
      return false;
    }
  }, [role, screenSharing, syncTracksToPeers]);

  const toggleHandRaise = useCallback(() => {
    const next = !handRaised;
    setHandRaised(next);
    socketRef.current?.emit('media:update', { handRaised: next });
  }, [handRaised]);

  const setStudentMicPermission = useCallback((targetUserId: string, allowed: boolean) => {
    socketRef.current?.emit('teacher:set-student-mic', { targetUserId, allowed });
  }, []);

  const muteAllStudents = useCallback(() => {
    socketRef.current?.emit('teacher:mute-all');
  }, []);

  const setGlobalChat = useCallback((enabled: boolean) => {
    socketRef.current?.emit('teacher:set-global-chat', { enabled });
  }, []);

  const sendChatMessage = useCallback((text: string) => {
    const clean = text.trim();
    if (!clean) return;
    socketRef.current?.emit('chat:send', { text: clean });
  }, []);

  const unlockRemoteAudio = useCallback(() => {
    unlockAllRemoteAudioElements();
    if (livekitRoomRef.current) {
      void livekitRoomRef.current.startAudio().catch(() => {});
    }
  }, []);

  return {
    connected,
    roomClassCode,
    selfSocketId,
    participants,
    roster,
    globalChatEnabled,
    messages,
    micAllowed,
    micOn,
    cameraOn,
    handRaised,
    screenSharing,
    localStream,
    localScreenStream,
    remoteMedia,
    toggleMic,
    toggleCamera,
    toggleScreenShare,
    toggleHandRaise,
    setStudentMicPermission,
    muteAllStudents,
    setGlobalChat,
    sendChatMessage,
    unlockRemoteAudio,
  };
}

// ============================================================================
// 4. APPLICATION CONTEXT
// ============================================================================
interface AppContextValue {
  route: AppRoute;
  navigate: (route: AppRoute) => void;
  role: UserRole;
  selfUserId: string | null;
  sessionToken: string | null;
  teacherName: string;
  teacherAuthenticated: boolean;
  mustChangePassword: boolean;
  studentName: string;
  classes: ClassSession[];
  rosterStudents: RosterStudent[];
  activeClass: ClassSession | null;
  classroomViewMode: ClassroomViewMode;
  setClassroomViewMode: (mode: ClassroomViewMode) => void;
  loginTeacher: (name: string, password: string) => Promise<{ ok: boolean; error?: string }>;
  logoutTeacher: () => void;
  refreshTeacherData: () => Promise<void>;
  updateTeacherPassword: (
    currentPass: string,
    newPass: string
  ) => Promise<{ ok: boolean; error?: string }>;
  createNewClass: (input: {
    title: string;
    weekdays: string[];
    classDate: string;
    startTime: string;
    endTime: string;
  }) => Promise<ClassSession>;
  regenerateClassCodeAction: (id: string) => Promise<ClassSession | null>;
  toggleClassStatus: (id: string) => Promise<void>;
  deleteClass: (id: string) => Promise<void>;
  addParticipant: (name: string, grade: string, classId: string) => Promise<void>;
  toggleRosterStudentMic: (classId: string, studentId: string, allowed: boolean) => Promise<void>;
  removeParticipant: (classId: string, studentId: string) => Promise<void>;
  enterClassroomAsTeacher: (classId?: string) => void;
  joinClassroomAsStudent: (
    studentName: string,
    code: string,
    avatar?: string
  ) => Promise<{ ok: boolean; error?: string }>;
  leaveClassroom: () => void;
  endActiveClassroom: () => Promise<void>;
  notifications: NotificationItem[];
  markAllNotificationsRead: () => void;
  toastMessage: string | null;
  showToast: (msg: string) => void;
  activeModal: InfoModalType;
  setActiveModal: (modal: InfoModalType) => void;
  darkModeUi: boolean;
  setDarkModeUi: (dark: boolean) => void;
}

const AppContext = createContext<AppContextValue | undefined>(undefined);

function useApp() {
  const ctx = useContext(AppContext);
  if (!ctx) throw new Error('useApp must be used inside AppProvider');
  return ctx;
}

const AppProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [route, setRoute] = useState<AppRoute>('home');
  const [role, setRole] = useState<UserRole>(null);
  const [selfUserId, setSelfUserId] = useState<string | null>(null);
  const [sessionToken, setSessionToken] = useState<string | null>(null);
  const [teacherAuthenticated, setTeacherAuthenticated] = useState<boolean>(false);
  const [teacherName, setTeacherName] = useState<string>('');
  const [mustChangePassword, setMustChangePassword] = useState<boolean>(false);
  const [studentName, setStudentName] = useState<string>('سارا محمدی');
  const [classes, setClasses] = useState<ClassSession[]>([]);
  const [rosterStudents, setRosterStudents] = useState<RosterStudent[]>([]);
  const [activeClass, setActiveClass] = useState<ClassSession | null>(null);
  const [classroomViewMode, setClassroomViewMode] = useState<ClassroomViewMode>('dark-grid');
  const [notifications, setNotifications] = useState<NotificationItem[]>([]);
  const [toastMessage, setToastMessage] = useState<string | null>(null);
  const [activeModal, setActiveModal] = useState<InfoModalType>(null);
  const [darkModeUi, setDarkModeUi] = useState<boolean>(false);
  const toastTimerRef = useRef<number | null>(null);

  useEffect(() => {
    document.documentElement.classList.toggle('dark', darkModeUi);
  }, [darkModeUi]);

  useEffect(() => {
    if (route !== 'classroom') return;
    const handleBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
    };
    window.addEventListener('beforeunload', handleBeforeUnload);
    return () => window.removeEventListener('beforeunload', handleBeforeUnload);
  }, [route]);

  const pushNotification = useCallback((title: string) => {
    setNotifications((prev) => [
      { id: `notif-${Date.now()}`, title, time: 'هم‌اکنون', unread: true },
      ...prev.slice(0, 9),
    ]);
  }, []);

  const showToast = useCallback((msg: string) => {
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
    }
    setToastMessage(msg);
    toastTimerRef.current = window.setTimeout(() => {
      setToastMessage(null);
      toastTimerRef.current = null;
    }, 3200);
  }, []);

  const refreshTeacherDataWithToken = useCallback(async (token: string) => {
    const [clsRes, stuRes] = await Promise.all([
      requestJson<{ classes: ApiClassRow[] }>('/api/teacher/classes', {}, token),
      requestJson<{ students: ApiStudentRow[] }>('/api/teacher/students', {}, token),
    ]);
    setClasses(clsRes.classes.map((row, idx) => mapApiClass(row, idx)));
    setRosterStudents(stuRes.students.map(mapApiStudent));
  }, []);

  const refreshTeacherData = useCallback(async () => {
    if (!sessionToken || role !== 'teacher') return;
    await refreshTeacherDataWithToken(sessionToken);
  }, [sessionToken, role, refreshTeacherDataWithToken]);

  const navigate = useCallback(
    (nextRoute: AppRoute) => {
      const protectedRoutes: AppRoute[] = [
        'teacher-dashboard',
        'teacher-classes',
        'create-class',
        'teacher-students',
        'change-password',
      ];
      if (protectedRoutes.includes(nextRoute) && !teacherAuthenticated) {
        setRoute('teacher-login');
        return;
      }
      setRoute(nextRoute);
      window.scrollTo({ top: 0, behavior: 'smooth' });
    },
    [teacherAuthenticated]
  );

  const loginTeacher = async (name: string, password: string) => {
    try {
      const res = await requestJson<{
        token: string;
        teacher: { id: number; name: string; mustChangePassword: boolean };
      }>('/api/auth/teacher/login', {
        method: 'POST',
        body: JSON.stringify({ name, password }),
      });
      setSessionToken(res.token);
      setSelfUserId(`teacher-${res.teacher.id}`);
      setTeacherName(res.teacher.name);
      setMustChangePassword(res.teacher.mustChangePassword);
      setTeacherAuthenticated(true);
      setRole('teacher');
      await refreshTeacherDataWithToken(res.token);
      setRoute('teacher-dashboard');
      pushNotification(`ورود موفق به پنل ${res.teacher.name}`);
      if (res.teacher.mustChangePassword) {
        pushNotification('برای امنیت بیشتر، لطفاً رمز عبور اولیه حساب خود را تغییر دهید.');
      }
      showToast(`خوش آمدید ${res.teacher.name}`);
      return { ok: true };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : 'خطا در ورود مدرس' };
    }
  };

  const logoutTeacher = () => {
    setSessionToken(null);
    setSelfUserId(null);
    setTeacherAuthenticated(false);
    setTeacherName('');
    setRole(null);
    setClasses([]);
    setRosterStudents([]);
    setActiveClass(null);
    setRoute('home');
    showToast('از پنل مدرس خارج شدید');
  };

  const updateTeacherPassword = async (currentPassword: string, newPassword: string) => {
    if (!sessionToken) return { ok: false, error: 'نشست کاربری یافت نشد.' };
    try {
      const res = await requestJson<{ ok: boolean; message: string; token?: string }>(
        '/api/teacher/change-password',
        { method: 'POST', body: JSON.stringify({ currentPassword, newPassword }) },
        sessionToken
      );
      if (res.token) {
        setSessionToken(res.token);
      }
      setMustChangePassword(false);
      pushNotification('رمز عبور حساب کاربری شما با موفقیت تغییر یافت.');
      showToast('رمز عبور با موفقیت تغییر یافت');
      return { ok: true };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : 'خطا در تغییر رمز عبور' };
    }
  };

  const createNewClass = async (input: {
    title: string;
    weekdays: string[];
    classDate: string;
    startTime: string;
    endTime: string;
  }) => {
    if (!sessionToken) throw new Error('لطفاً ابتدا وارد پنل مدرس شوید.');
    const res = await requestJson<{ classSession: ApiClassRow }>(
      '/api/teacher/classes',
      {
        method: 'POST',
        body: JSON.stringify({
          title: input.title,
          weekdays: input.weekdays,
          classDate: input.classDate,
          startTime: input.startTime,
          endTime: input.endTime,
        }),
      },
      sessionToken
    );
    const mapped = mapApiClass(res.classSession, 0);
    setClasses((prev) => [mapped, ...prev]);
    pushNotification(`کلاس «${mapped.title}» با کد ${mapped.code} ایجاد شد.`);
    showToast(`کلاس «${mapped.title}» با کد متغیر ${mapped.code} ساخته شد`);
    return mapped;
  };

  const regenerateClassCodeAction = async (id: string) => {
    if (!sessionToken) return null;
    const res = await requestJson<{ classSession: ApiClassRow }>(
      `/api/teacher/classes/${encodeURIComponent(id)}/regenerate-code`,
      { method: 'POST' },
      sessionToken
    );
    const updated = mapApiClass(res.classSession, 0);
    setClasses((prev) =>
      prev.map((c) => (c.id === id ? { ...updated, studentCount: c.studentCount } : c))
    );
    setActiveClass((prev) => (prev && prev.id === id ? { ...updated, studentCount: prev.studentCount } : prev));
    showToast(`کد جدید و یکتا برای کلاس صادر شد: ${updated.code}`);
    return updated;
  };

  const toggleClassStatus = async (id: string) => {
    if (!sessionToken) return;
    const target = classes.find((c) => c.id === id);
    if (!target) return;
    const nextStatus = target.status === 'active' ? 'ended' : 'active';
    await requestJson<{ classSession: ApiClassRow }>(
      `/api/teacher/classes/${encodeURIComponent(id)}/status`,
      { method: 'PATCH', body: JSON.stringify({ status: nextStatus }) },
      sessionToken
    );
    await refreshTeacherData();
    showToast(nextStatus === 'ended' ? 'کلاس به پایان رسید' : 'کلاس مجدداً فعال شد');
  };

  const deleteClass = async (id: string) => {
    if (!sessionToken) return;
    await requestJson<{ ok: boolean }>(
      `/api/teacher/classes/${encodeURIComponent(id)}`,
      { method: 'DELETE' },
      sessionToken
    );
    setClasses((prev) => prev.filter((c) => c.id !== id));
    setRosterStudents((prev) => prev.filter((s) => s.classId !== id));
    showToast('کلاس از فهرست حذف شد');
  };

  const addParticipant = async (name: string, grade: string, classId: string) => {
    if (!sessionToken) return;
    await requestJson<{ student: ApiStudentRow }>(
      `/api/teacher/classes/${encodeURIComponent(classId)}/students`,
      { method: 'POST', body: JSON.stringify({ name, grade }) },
      sessionToken
    );
    await refreshTeacherData();
    showToast(`دانش‌آموز «${name}» اضافه شد`);
  };

  const toggleRosterStudentMic = async (classId: string, studentId: string, allowed: boolean) => {
    if (!sessionToken) return;
    await requestJson<{ ok: boolean; allowed: boolean }>(
      `/api/teacher/classes/${encodeURIComponent(classId)}/students/${encodeURIComponent(studentId)}/mic`,
      { method: 'PATCH', body: JSON.stringify({ allowed }) },
      sessionToken
    );
    setRosterStudents((prev) =>
      prev.map((s) => (s.id === studentId ? { ...s, micAllowed: allowed } : s))
    );
  };

  const removeParticipant = async (classId: string, studentId: string) => {
    if (!sessionToken) return;
    await requestJson<{ ok: boolean }>(
      `/api/teacher/classes/${encodeURIComponent(classId)}/students/${encodeURIComponent(studentId)}`,
      { method: 'DELETE' },
      sessionToken
    );
    setRosterStudents((prev) => prev.filter((s) => s.id !== studentId));
    setClasses((prev) =>
      prev.map((c) =>
        c.id === classId ? { ...c, studentCount: Math.max(0, c.studentCount - 1) } : c
      )
    );
    showToast('دانش‌آموز از لیست حذف شد');
  };

  const enterClassroomAsTeacher = (classId?: string) => {
    const target = classId
      ? classes.find((c) => c.id === classId) || classes[0]
      : classes.find((c) => c.status === 'active') || classes[0];
    if (!target) {
      showToast('کلاس فعالی برای ورود یافت نشد. ابتدا یک کلاس بسازید.');
      return;
    }
    setActiveClass(target);
    setRole('teacher');
    setClassroomViewMode('light-presentation');
    setRoute('classroom');
  };

  const joinClassroomAsStudent = async (name: string, code: string, avatar?: string) => {
    try {
      const res = await requestJson<{
        token: string;
        classSession: ApiClassRow;
        student: { id: string; name: string; micAllowed: boolean; avatar?: string };
      }>('/api/auth/student/join', {
        method: 'POST',
        body: JSON.stringify({ studentName: name, code, avatar }),
      });
      setSessionToken(res.token);
      setSelfUserId(res.student.id);
      setStudentName(res.student.name);
      setActiveClass(mapApiClass(res.classSession, 0));
      setRole('student');
      setTeacherAuthenticated(false);
      setClassroomViewMode('dark-grid');
      setRoute('classroom');
      showToast(`وارد کلاس «${res.classSession.title}» شدید`);
      return { ok: true };
    } catch (err) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : 'کد کلاس وارد شده معتبر نیست',
      };
    }
  };

  const leaveClassroom = useCallback(() => {
    if (role === 'teacher' && teacherAuthenticated) {
      refreshTeacherData().catch(() => {});
      setActiveClass(null);
      setRoute('teacher-dashboard');
    } else {
      setSessionToken(null);
      setSelfUserId(null);
      setRole(null);
      setActiveClass(null);
      setRoute('home');
    }
  }, [role, teacherAuthenticated, refreshTeacherData]);

  const endActiveClassroom = useCallback(async () => {
    if (!sessionToken || role !== 'teacher' || !activeClass) {
      leaveClassroom();
      return;
    }
    try {
      await requestJson<{ classSession: ApiClassRow }>(
        `/api/teacher/classes/${encodeURIComponent(activeClass.id)}/status`,
        { method: 'PATCH', body: JSON.stringify({ status: 'ended' }) },
        sessionToken
      );
      await refreshTeacherData();
      setActiveClass(null);
      setRoute('teacher-dashboard');
      showToast('کلاس برای تمام شرکت‌کنندگان به پایان رسید');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'خطا در پایان دادن کلاس');
    }
  }, [sessionToken, role, activeClass, leaveClassroom, refreshTeacherData, showToast]);

  const markAllNotificationsRead = () => {
    setNotifications((prev) => prev.map((n) => ({ ...n, unread: false })));
  };

  return (
    <AppContext.Provider
      value={{
        route,
        navigate,
        role,
        selfUserId,
        sessionToken,
        teacherName,
        teacherAuthenticated,
        mustChangePassword,
        studentName,
        classes,
        rosterStudents,
        activeClass,
        classroomViewMode,
        setClassroomViewMode,
        loginTeacher,
        logoutTeacher,
        refreshTeacherData,
        updateTeacherPassword,
        createNewClass,
        regenerateClassCodeAction,
        toggleClassStatus,
        deleteClass,
        addParticipant,
        toggleRosterStudentMic,
        removeParticipant,
        enterClassroomAsTeacher,
        joinClassroomAsStudent,
        leaveClassroom,
        endActiveClassroom,
        notifications,
        markAllNotificationsRead,
        toastMessage,
        showToast,
        activeModal,
        setActiveModal,
        darkModeUi,
        setDarkModeUi,
      }}
    >
      {children}
    </AppContext.Provider>
  );
};

// ============================================================================
// 5. SHARED UI COMPONENTS
// ============================================================================
const AvatarImage: React.FC<{
  src?: string;
  alt: string;
  fallbackText: string;
  className?: string;
  fallbackClassName?: string;
}> = ({
  src,
  alt,
  fallbackText,
  className = 'w-full h-full object-cover',
  fallbackClassName = 'w-full h-full bg-secondary-container text-on-secondary-fixed flex items-center justify-center font-semibold',
}) => {
  const [hasError, setHasError] = useState(false);

  useEffect(() => {
    setHasError(false);
  }, [src]);

  if (!src || hasError) {
    return (
      <div className={fallbackClassName} aria-label={alt}>
        {fallbackText.slice(0, 1)}
      </div>
    );
  }
  return (
    <img
      src={src}
      alt={alt}
      referrerPolicy="no-referrer"
      className={className}
      onError={() => setHasError(true)}
    />
  );
};

const SiteFooter: React.FC = () => {
  const { setActiveModal } = useApp();
  return (
    <footer className="w-full bg-surface-container-low dark:bg-inverse-surface mt-auto">
      <div className="flex flex-col md:flex-row justify-between items-center w-full px-6 py-4 max-w-7xl mx-auto gap-4">
        <p className="text-body-sm text-on-surface-variant dark:text-surface-variant">
          © ۲۰۲۵ کلاس‌یار. تمامی حقوق محفوظ است.
        </p>
        <nav className="flex flex-wrap items-center justify-center gap-6">
          {(
            [
              { id: 'about', label: 'درباره ما' },
              { id: 'guide', label: 'راهنمای استفاده' },
              { id: 'privacy', label: 'حریم خصوصی' },
              { id: 'support', label: 'تماس با پشتیبانی' },
            ] as const
          ).map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => setActiveModal(item.id)}
              className="text-label-md text-on-surface-variant dark:text-surface-variant hover:text-primary dark:hover:text-inverse-primary transition-colors"
            >
              {item.label}
            </button>
          ))}
        </nav>
      </div>
    </footer>
  );
};

const TopNavBar: React.FC<{ variant?: 'home' | 'teacher'; onOpenMobileSidebar?: () => void }> = ({
  variant = 'home',
  onOpenMobileSidebar,
}) => {
  const {
    route,
    navigate,
    teacherAuthenticated,
    teacherName,
    notifications,
    markAllNotificationsRead,
    setActiveModal,
  } = useApp();
  const [notifOpen, setNotifOpen] = useState(false);
  const [homeMobileMenuOpen, setHomeMobileMenuOpen] = useState(false);
  const unreadCount = notifications.filter((n) => n.unread).length;
  const isTeacherRoute = [
    'teacher-dashboard',
    'teacher-classes',
    'create-class',
    'teacher-students',
    'change-password',
  ].includes(route);

  const navLinks = [
    { id: 'home', label: 'صفحه اصلی', active: route === 'home' },
    { id: 'student-login', label: 'ورود دانش‌آموز', active: route === 'student-login' },
    { id: 'teacher-login', label: 'ورود مدرس', active: route === 'teacher-login' },
    {
      id: teacherAuthenticated ? 'teacher-dashboard' : 'teacher-login',
      label: 'داشبورد مدرس',
      active: isTeacherRoute,
    },
  ] as const;

  return (
    <header className="sticky top-0 z-30 w-full bg-surface-container-lowest dark:bg-inverse-surface shadow-sm dark:shadow-none">
      <div className="flex justify-between items-center w-full px-4 md:px-6 max-w-7xl mx-auto h-16">
        <div className="flex items-center gap-2 sm:gap-3">
          {variant === 'teacher' && onOpenMobileSidebar ? (
            <button
              type="button"
              aria-label="باز کردن منو"
              onClick={onOpenMobileSidebar}
              className="lg:hidden min-w-[44px] min-h-[44px] flex items-center justify-center rounded-lg text-on-surface-variant dark:text-surface-variant hover:bg-surface-container-low dark:hover:bg-surface-dim/20 transition-colors"
            >
              <span className="material-symbols-outlined">menu</span>
            </button>
          ) : (
            <button
              type="button"
              aria-label="باز کردن منوی ناوبری"
              onClick={() => setHomeMobileMenuOpen((p) => !p)}
              className="md:hidden min-w-[44px] min-h-[44px] flex items-center justify-center rounded-lg text-on-surface-variant dark:text-surface-variant hover:bg-surface-container-low dark:hover:bg-surface-dim/20 transition-colors"
            >
              <span className="material-symbols-outlined">
                {homeMobileMenuOpen ? 'close' : 'menu'}
              </span>
            </button>
          )}
          <button
            type="button"
            onClick={() => navigate('home')}
            className="flex items-center gap-2.5 text-title-lg font-bold text-primary dark:text-inverse-primary tracking-tight group shrink-0 min-h-[44px]"
          >
            <span
              className={`w-9 h-9 ${
                variant === 'home' ? 'rounded-lg bg-primary group-hover:bg-primary-container' : 'rounded-xl bg-primary'
              } text-on-primary flex items-center justify-center shadow-sm transition-colors`}
            >
              <span className="material-symbols-outlined text-[20px] material-symbols-filled">
                {variant === 'home' ? 'video_camera_front' : 'school'}
              </span>
            </span>
            <span className="whitespace-nowrap">کلاس‌یار</span>
          </button>
        </div>

        <nav className="hidden md:flex items-center gap-6">
          {navLinks.map((nav, i) => (
            <button
              key={i}
              type="button"
              onClick={() => navigate(nav.id)}
              className={`text-label-lg whitespace-nowrap px-2.5 py-1.5 rounded-lg transition-all duration-200 ${
                nav.active
                  ? 'text-primary dark:text-inverse-primary font-bold border-b-2 border-primary rounded-none pb-1'
                  : 'text-on-surface-variant dark:text-surface-variant hover:bg-surface-container-low dark:hover:bg-surface-dim/20 hover:text-on-surface'
              }`}
            >
              {nav.label}
            </button>
          ))}
        </nav>

        <div className="flex items-center gap-1.5 sm:gap-3 shrink-0 relative">
          <button
            type="button"
            onClick={() => navigate(teacherAuthenticated ? 'create-class' : 'teacher-login')}
            className="hidden sm:inline-flex items-center gap-1.5 bg-primary hover:bg-primary-container text-on-primary text-label-lg px-4 min-h-[44px] rounded-lg shadow-sm transition-all duration-200 active:scale-95 whitespace-nowrap"
          >
            {variant === 'teacher' && (
              <span className="material-symbols-outlined text-[18px]">add_circle</span>
            )}
            <span>ایجاد کلاس</span>
          </button>

          <div className="relative">
            <button
              type="button"
              aria-label="اعلان‌ها"
              onClick={() => {
                setNotifOpen((p) => !p);
                if (!notifOpen && unreadCount > 0) markAllNotificationsRead();
              }}
              className="min-w-[44px] min-h-[44px] flex items-center justify-center rounded-lg text-on-surface-variant dark:text-surface-variant hover:bg-surface-container-low dark:hover:bg-surface-dim/20 transition-colors relative"
            >
              <span className="material-symbols-outlined text-[22px]">notifications</span>
              {unreadCount > 0 && (
                <span className="absolute top-2.5 right-2.5 w-2 h-2 rounded-full bg-error"></span>
              )}
            </button>

            {notifOpen && (
              <div className="absolute left-0 mt-2 w-72 max-w-[calc(100vw-2rem)] bg-surface-container-lowest rounded-xl border border-outline-variant/50 shadow-xl p-3 z-50 space-y-2">
                <div className="flex items-center justify-between pb-2 border-b border-outline-variant/40">
                  <span className="text-title-md text-on-surface">اعلان‌ها</span>
                  <button
                    type="button"
                    onClick={() => setNotifOpen(false)}
                    className="text-label-md text-primary hover:underline"
                  >
                    بستن
                  </button>
                </div>
                {notifications.length === 0 ? (
                  <p className="text-body-sm text-on-surface-variant py-3 text-center">
                    اعلان جدیدی ثبت نشده است.
                  </p>
                ) : (
                  <div className="space-y-2 max-h-60 overflow-y-auto">
                    {notifications.map((n) => (
                      <div key={n.id} className="p-2.5 rounded-lg bg-surface-container-low/70">
                        <p className="text-body-sm text-on-surface">{n.title}</p>
                        <span className="text-label-sm text-on-surface-variant block mt-1">
                          {n.time}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>

          <button
            type="button"
            aria-label="تنظیمات"
            onClick={() => setActiveModal('settings')}
            className="min-w-[44px] min-h-[44px] flex items-center justify-center rounded-lg text-on-surface-variant dark:text-surface-variant hover:bg-surface-container-low dark:hover:bg-surface-dim/20 transition-colors"
          >
            <span className="material-symbols-outlined text-[22px]">settings</span>
          </button>

          {variant === 'teacher' && (
            <button
              type="button"
              onClick={() => navigate('teacher-dashboard')}
              title={teacherName}
              className="w-9 h-9 rounded-full overflow-hidden border border-outline-variant/60 shrink-0"
            >
              <AvatarImage
                src={IMAGES.teacherHeaderAvatar}
                alt="تصویر پروفایل مدرس"
                fallbackText={teacherName}
              />
            </button>
          )}
        </div>
      </div>

      {variant === 'home' && homeMobileMenuOpen && (
        <nav className="md:hidden border-t border-outline-variant/40 bg-surface-container-lowest dark:bg-inverse-surface px-4 py-3 space-y-1.5 shadow-md">
          {navLinks.map((nav, i) => (
            <button
              key={i}
              type="button"
              onClick={() => {
                setHomeMobileMenuOpen(false);
                navigate(nav.id);
              }}
              className={`w-full text-right px-3.5 min-h-[44px] rounded-xl text-label-lg flex items-center justify-between transition-colors ${
                nav.active
                  ? 'bg-primary-fixed text-on-primary-fixed font-bold'
                  : 'text-on-surface dark:text-inverse-on-surface hover:bg-surface-container-low dark:hover:bg-surface-dim/20'
              }`}
            >
              <span>{nav.label}</span>
              <span className="material-symbols-outlined text-[18px]">chevron_left</span>
            </button>
          ))}
          <button
            type="button"
            onClick={() => {
              setHomeMobileMenuOpen(false);
              navigate(teacherAuthenticated ? 'create-class' : 'teacher-login');
            }}
            className="w-full min-h-[44px] px-3.5 rounded-xl bg-primary text-on-primary text-label-lg flex items-center justify-center gap-2 mt-1"
          >
            <span className="material-symbols-outlined text-[18px]">add_circle</span>
            <span>ایجاد کلاس جدید</span>
          </button>
        </nav>
      )}
    </header>
  );
};

const TeacherShell: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const { route, navigate, logoutTeacher, teacherName } = useApp();
  const [mobileOpen, setMobileOpen] = useState(false);

  const navItems: { id: AppRoute; label: string; icon: string }[] = [
    { id: 'teacher-dashboard', label: 'داشبورد', icon: 'dashboard' },
    { id: 'teacher-classes', label: 'کلاس‌های من', icon: 'video_camera_front' },
    { id: 'create-class', label: 'ایجاد کلاس', icon: 'add_circle' },
    { id: 'teacher-students', label: 'مدیریت دانش‌آموزان', icon: 'group' },
  ];

  const handleNav = (id: AppRoute) => {
    navigate(id);
    setMobileOpen(false);
  };

  return (
    <div className="bg-background text-on-background min-h-screen flex flex-col overflow-x-hidden">
      <TopNavBar variant="teacher" onOpenMobileSidebar={() => setMobileOpen(true)} />
      <div className="flex-1 flex max-w-7xl w-full mx-auto relative">
        {mobileOpen && (
          <div
            className="fixed inset-0 bg-on-surface/40 z-40 lg:hidden backdrop-blur-xs"
            onClick={() => setMobileOpen(false)}
          />
        )}
        <aside
          className={`fixed lg:sticky top-0 lg:top-16 right-0 z-50 lg:z-20 h-screen lg:h-[calc(100vh-4rem)] w-64 shrink-0 bg-surface-container-low dark:bg-inverse-surface transform transition-transform duration-300 ease-out flex flex-col justify-between p-4 ${
            mobileOpen ? 'translate-x-0' : 'translate-x-full lg:translate-x-0'
          }`}
        >
          <div className="space-y-6">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-3 min-w-0">
                <div className="w-11 h-11 rounded-full overflow-hidden border border-outline-variant/60 shrink-0">
                  <AvatarImage
                    src={IMAGES.teacherHeaderAvatar}
                    alt="آواتار مدرس"
                    fallbackText={teacherName}
                  />
                </div>
                <div className="min-w-0">
                  <h2 className="text-title-md text-on-surface dark:text-inverse-on-surface truncate">
                    پنل مدرس
                  </h2>
                  <p className="text-body-sm text-on-surface-variant dark:text-surface-variant truncate">
                    {teacherName}
                  </p>
                </div>
              </div>
              <button
                type="button"
                aria-label="بستن منو"
                onClick={() => setMobileOpen(false)}
                className="lg:hidden p-1.5 rounded-lg text-on-surface-variant hover:bg-surface-container"
              >
                <span className="material-symbols-outlined">close</span>
              </button>
            </div>

            <button
              type="button"
              onClick={() => handleNav('create-class')}
              className="w-full flex items-center justify-center gap-2 bg-primary hover:bg-primary-container text-on-primary text-label-lg py-2.5 px-4 rounded-xl shadow-sm transition-all duration-200 active:scale-95"
            >
              <span className="material-symbols-outlined text-[20px]">add_circle</span>
              <span>کلاس جدید</span>
            </button>

            <nav className="space-y-1.5">
              {navItems.map((item) => {
                const isActive = route === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => handleNav(item.id)}
                    className={`w-full flex items-center gap-3 px-3.5 py-2.5 rounded-xl text-label-lg transition-all duration-200 active:scale-95 ${
                      isActive
                        ? 'bg-surface-container-lowest text-primary font-bold shadow-xs'
                        : 'text-on-surface-variant dark:text-surface-variant hover:bg-surface-container hover:text-on-surface'
                    }`}
                  >
                    <span
                      className={`material-symbols-outlined text-[20px] ${
                        isActive ? 'material-symbols-filled' : ''
                      }`}
                    >
                      {item.icon}
                    </span>
                    <span>{item.label}</span>
                  </button>
                );
              })}
            </nav>
          </div>

          <div className="pt-4 border-t border-outline-variant/40 space-y-1.5">
            <button
              type="button"
              onClick={() => handleNav('change-password')}
              className={`w-full flex items-center gap-3 px-3.5 py-2.5 rounded-xl text-label-lg transition-all duration-200 active:scale-95 ${
                route === 'change-password'
                  ? 'bg-surface-container-lowest text-primary font-bold shadow-xs'
                  : 'text-on-surface-variant dark:text-surface-variant hover:bg-surface-container hover:text-on-surface'
              }`}
            >
              <span className="material-symbols-outlined text-[20px]">lock_reset</span>
              <span>تغییر رمز عبور</span>
            </button>
            <button
              type="button"
              onClick={logoutTeacher}
              className="w-full flex items-center gap-3 px-3.5 py-2.5 rounded-xl text-error hover:bg-error-container/50 transition-all duration-200 active:scale-95 text-label-lg"
            >
              <span className="material-symbols-outlined text-[20px]">logout</span>
              <span>خروج</span>
            </button>
          </div>
        </aside>
        <main className="flex-1 p-4 md:p-6 min-w-0">{children}</main>
      </div>
      <SiteFooter />
    </div>
  );
};

const GlobalOverlays: React.FC = () => {
  const { toastMessage, activeModal, setActiveModal, darkModeUi, setDarkModeUi } = useApp();
  const modalContent: Record<
    Exclude<InfoModalType, null | 'settings'>,
    { title: string; body: string; icon: string }
  > = {
    about: {
      title: 'درباره کلاس‌یار',
      icon: 'school',
      body: '«کلاس‌یار» یک سامانه بومی و سبک برای برگزاری کلاس‌های آنلاین تعاملی است. مدرسان می‌توانند در چند ثانیه کلاس جدید بسازند، کد ۶ رقمی اختصاصی دریافت کنند و دسترسی صوتی و متنی دانش‌آموزان را به‌صورت لحظه‌ای مدیریت نمایند.',
    },
    guide: {
      title: 'راهنمای استفاده سریع',
      icon: 'menu_book',
      body: '۱) مدرس با نام و رمز عبور اختصاصی خود وارد پنل می‌شود و کلاس جدید می‌سازد.\n۲) کد ۶ رقمی ساخته‌شده را برای دانش‌آموزان ارسال می‌کند.\n۳) دانش‌آموز از بخش «ورود دانش‌آموز»، پروفایل خود را انتخاب کرده و با وارد کردن کد ۶ رقمی مستقیم وارد کلاس آنلاین می‌شود.',
    },
    privacy: {
      title: 'حریم خصوصی و امنیت',
      icon: 'verified_user',
      body: 'تمام جلسات کلاس‌یار با کد دعوت ۶ رقمی اختصاصی محافظت می‌شوند و کنترل کامل میکروفون، دوربین و گفتگوی متنی شرکت‌کنندگان در اختیار مدرس میزبان و سرور است.',
    },
    support: {
      title: 'تماس با پشتیبانی',
      icon: 'support_agent',
      body: 'پشتیبانی فنی کلاس‌یار همه‌روزه از ساعت ۸ تا ۲۰ آماده پاسخگویی به مدرسان و دانش‌آموزان گرامی است.\nتلفن تماس: ۰۲۱-۸۸۰۰۱۲۳۴\nایمیل پشتیبانی: support@kelasyar.ir',
    },
  };

  return (
    <>
      {toastMessage && (
        <div
          role="status"
          aria-live="polite"
          className="fixed bottom-6 left-6 z-[70] flex items-center gap-2.5 bg-inverse-surface text-inverse-on-surface px-4 py-3 rounded-xl shadow-lg text-label-lg border border-outline-variant/20"
        >
          <span className="material-symbols-outlined text-tertiary-fixed-dim text-[20px]">
            check_circle
          </span>
          <span>{toastMessage}</span>
        </div>
      )}

      {activeModal && (
        <div
          className="fixed inset-0 z-[80] flex items-center justify-center p-4 bg-on-surface/40 backdrop-blur-xs"
          onClick={() => setActiveModal(null)}
        >
          <div
            className="w-full max-w-md bg-surface-container-lowest rounded-xl border border-outline-variant/50 shadow-xl p-6 space-y-4"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2.5">
                <div className="w-10 h-10 rounded-xl bg-primary-fixed text-primary flex items-center justify-center">
                  <span className="material-symbols-outlined text-[22px]">
                    {activeModal === 'settings' ? 'settings' : modalContent[activeModal].icon}
                  </span>
                </div>
                <h3 className="text-title-lg text-on-surface">
                  {activeModal === 'settings' ? 'تنظیمات سامانه' : modalContent[activeModal].title}
                </h3>
              </div>
              <button
                type="button"
                aria-label="بستن"
                onClick={() => setActiveModal(null)}
                className="p-1.5 rounded-lg text-on-surface-variant hover:bg-surface-container-low transition-colors"
              >
                <span className="material-symbols-outlined text-[20px]">close</span>
              </button>
            </div>

            {activeModal === 'settings' ? (
              <div className="space-y-4 pt-1">
                <div className="flex items-center justify-between p-3.5 rounded-xl bg-surface-container-low border border-outline-variant/40">
                  <div>
                    <p className="text-label-lg text-on-surface">حالت نمایش تاریک</p>
                    <p className="text-body-sm text-on-surface-variant">
                      تغییر تم ظاهری نوار بالایی و پاورقی
                    </p>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={darkModeUi}
                    onClick={() => setDarkModeUi(!darkModeUi)}
                    className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors duration-200 ${
                      darkModeUi ? 'bg-primary' : 'bg-outline'
                    }`}
                  >
                    <span
                      className={`pointer-events-none inline-block h-5 w-5 transform rounded-full bg-on-primary shadow transition duration-200 ${
                        darkModeUi ? '-translate-x-5' : 'translate-x-0'
                      }`}
                    />
                  </button>
                </div>
              </div>
            ) : (
              <p className="text-body-md text-on-surface-variant leading-relaxed whitespace-pre-line">
                {modalContent[activeModal].body}
              </p>
            )}

            <div className="pt-2 flex justify-end">
              <button
                type="button"
                onClick={() => setActiveModal(null)}
                className="px-4 py-2 rounded-lg bg-primary text-on-primary text-label-lg hover:bg-primary-container transition-colors"
              >
                متوجه شدم
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
};

// ============================================================================
// 6. PAGES
// ============================================================================
const HomePage: React.FC = () => {
  const { navigate, teacherAuthenticated } = useApp();
  return (
    <div className="bg-background text-on-background min-h-screen flex flex-col overflow-x-hidden">
      <TopNavBar variant="home" />
      <main className="flex-1 flex flex-col justify-center py-12 md:py-16 px-4 md:px-6">
        <div className="max-w-5xl mx-auto w-full space-y-12">
          <section className="text-center max-w-2xl mx-auto space-y-4">
            <div className="inline-flex items-center gap-2 px-3.5 py-1.5 rounded-full bg-primary-fixed text-on-primary-fixed-variant text-label-md">
              <span className="w-2 h-2 rounded-full bg-primary"></span>
              <span>پلتفرم آموزش آنلاین و کلاس‌های تعاملی</span>
            </div>
            <h1 className="text-headline-lg-mobile md:text-headline-lg text-on-surface tracking-tight text-balance">
              آموزش آنلاین با کیفیت، ساده و بدون وقفه
            </h1>
            <p className="text-body-lg text-on-surface-variant leading-relaxed">
              «کلاس‌یار» محیطی امن، سریع و اختصاصی برای برگزاری کلاس‌های زنده، اشتراک‌گذاری صفحه و تعامل مستقیم بین مدرس و دانش‌آموزان است.
            </p>
            <div className="flex flex-wrap items-center justify-center gap-4 pt-2 text-label-md text-on-surface-variant">
              <div className="flex items-center gap-1.5">
                <span className="material-symbols-outlined text-primary text-[18px]">verified_user</span>
                <span>ارتباط پایدار و امن</span>
              </div>
              <span className="text-outline-variant">•</span>
              <div className="flex items-center gap-1.5">
                <span className="material-symbols-outlined text-primary text-[18px]">bolt</span>
                <span>ورود سریع بدون نیاز به نصب</span>
              </div>
              <span className="text-outline-variant">•</span>
              <div className="flex items-center gap-1.5">
                <span className="material-symbols-outlined text-primary text-[18px]">groups</span>
                <span>مدیریت هوشمند شرکت‌کنندگان</span>
              </div>
            </div>
          </section>

          <section className="grid grid-cols-1 md:grid-cols-2 gap-6 lg:gap-8">
            <div className="group bg-surface-container-lowest rounded-xl p-6 md:p-8 border border-outline-variant/40 shadow-sm hover:shadow-md transition-all duration-200 flex flex-col justify-between">
              <div className="space-y-4">
                <div className="w-14 h-14 rounded-xl bg-primary-fixed text-primary flex items-center justify-center">
                  <span className="material-symbols-outlined text-[28px] material-symbols-filled">school</span>
                </div>
                <div className="space-y-2">
                  <h2 className="text-headline-sm text-on-surface">ورود دانش‌آموز</h2>
                  <p className="text-body-md text-on-surface-variant leading-relaxed">
                    با وارد کردن کد ۶ رقمی کلاس، مستقیماً به کلاس آنلاین بپیوندید، در گفتگوها مشارکت کنید و محتوای آموزشی را دنبال نمایید.
                  </p>
                </div>
              </div>
              <div className="pt-8">
                <button
                  type="button"
                  onClick={() => navigate('student-login')}
                  className="w-full inline-flex items-center justify-center gap-2 bg-primary-container hover:bg-primary text-on-primary text-label-lg h-11 px-5 rounded-lg shadow-sm transition-all duration-200 active:scale-95"
                >
                  <span>ورود به کلاس به عنوان دانش‌آموز</span>
                  <span className="material-symbols-outlined text-[18px]">arrow_back</span>
                </button>
              </div>
            </div>

            <div className="group bg-surface-container-lowest rounded-xl p-6 md:p-8 border border-outline-variant/40 shadow-sm hover:shadow-md transition-all duration-200 flex flex-col justify-between">
              <div className="space-y-4">
                <div className="w-14 h-14 rounded-xl bg-secondary-container text-on-primary-fixed flex items-center justify-center">
                  <span className="material-symbols-outlined text-[28px] material-symbols-filled">co_present</span>
                </div>
                <div className="space-y-2">
                  <h2 className="text-headline-sm text-on-surface">ورود معلم</h2>
                  <p className="text-body-md text-on-surface-variant leading-relaxed">
                    کلاس جدید ایجاد کنید، کد دعوت بسازید، صفحه نمایش خود را به اشتراک بگذارید و دسترسی‌های صوتی و متنی دانش‌آموزان را مدیریت کنید.
                  </p>
                </div>
              </div>
              <div className="pt-8">
                <button
                  type="button"
                  onClick={() => navigate(teacherAuthenticated ? 'teacher-dashboard' : 'teacher-login')}
                  className="w-full inline-flex items-center justify-center gap-2 bg-on-primary-fixed hover:bg-on-primary-fixed-variant text-on-primary text-label-lg h-11 px-5 rounded-lg shadow-sm transition-all duration-200 active:scale-95"
                >
                  <span>ورود به پنل مدرس</span>
                  <span className="material-symbols-outlined text-[18px]">arrow_back</span>
                </button>
              </div>
            </div>
          </section>
        </div>
      </main>
      <SiteFooter />
    </div>
  );
};

const StudentLoginPage: React.FC = () => {
  const { navigate, joinClassroomAsStudent } = useApp();
  const [selectedProfileId, setSelectedProfileId] = useState(DEFAULT_STUDENT_PROFILES[0].id);
  const [studentName, setStudentName] = useState(DEFAULT_STUDENT_PROFILES[0].name);
  const [classCode, setClassCode] = useState('');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(false);

  const handleCodeChange = (val: string) => {
    const clean = toEnglishDigits(val).replace(/[^\d]/g, '').slice(0, 6);
    setClassCode(clean);
    if (!clean) setErrorMsg('لطفاً کد ۶ رقمی کلاس را وارد کنید');
    else if (!/^\d{6}$/.test(clean)) setErrorMsg('کد کلاس وارد شده معتبر نیست');
    else setErrorMsg(null);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!studentName.trim()) {
      setErrorMsg('لطفاً نام و نام خانوادگی خود را وارد کنید');
      return;
    }
    const normalizedCode = toEnglishDigits(classCode.trim());
    if (!/^\d{6}$/.test(normalizedCode)) {
      setErrorMsg('کد کلاس وارد شده معتبر نیست');
      return;
    }
    setIsLoading(true);
    setErrorMsg(null);
    const prof = DEFAULT_STUDENT_PROFILES.find((p) => p.id === selectedProfileId);
    const avatar = prof && prof.name === studentName.trim() ? prof.avatar : undefined;
    const result = await joinClassroomAsStudent(studentName, normalizedCode, avatar);
    setIsLoading(false);
    if (!result.ok) setErrorMsg(result.error || 'کد کلاس وارد شده معتبر نیست');
  };

  return (
    <div className="bg-background text-on-surface min-h-screen flex flex-col justify-center items-center p-4 md:p-6 relative overflow-x-hidden">
      <main className="w-full max-w-lg mx-auto">
        <div className="mb-4 flex justify-start">
          <button
            type="button"
            onClick={() => navigate('home')}
            className="inline-flex items-center gap-2 px-3 py-2 min-h-[44px] rounded-lg text-on-surface-variant hover:text-primary hover:bg-surface-container-lowest transition-all text-label-lg"
          >
            <span className="material-symbols-outlined text-[20px]">arrow_forward</span>
            <span>بازگشت به صفحه اصلی</span>
          </button>
        </div>

        <section className="bg-surface-container-lowest rounded-xl border border-outline-variant/40 shadow-lg p-5 sm:p-8">
          <header className="flex flex-col items-center text-center mb-6 sm:mb-8">
            <div className="w-14 h-14 rounded-xl bg-on-primary-fixed flex items-center justify-center shadow-sm mb-4">
              <span className="material-symbols-outlined text-on-primary text-[32px] material-symbols-filled">school</span>
            </div>
            <div className="flex items-center gap-2 mb-1">
              <span className="text-title-lg font-bold text-on-primary-fixed tracking-tight">کلاس‌یار</span>
              <span className="px-2 py-0.5 rounded-full bg-primary-fixed text-on-primary-fixed-variant text-label-sm">
                پورتال دانش‌آموز
              </span>
            </div>
            <h1 className="text-headline-md text-on-surface mt-1">ورود دانش‌آموز به کلاس</h1>
            <p className="text-body-md text-on-surface-variant mt-1">
              پروفایل خود را انتخاب کنید یا نام و کد ۶ رقمی کلاس را وارد نمایید
            </p>
          </header>

          <form className="space-y-6" onSubmit={handleSubmit} noValidate>
            <div>
              <div className="flex items-center justify-between mb-3">
                <label className="text-label-lg text-on-surface font-semibold">
                  انتخاب پروفایل دانش‌آموزی پیش‌فرض
                </label>
                <span className="text-label-md text-on-surface-variant">انتخاب سریع</span>
              </div>
              <div className="grid grid-cols-3 gap-2 sm:gap-3" role="radiogroup">
                {DEFAULT_STUDENT_PROFILES.map((profile) => {
                  const isActive = selectedProfileId === profile.id && studentName === profile.name;
                  return (
                    <button
                      key={profile.id}
                      type="button"
                      onClick={() => {
                        setSelectedProfileId(profile.id);
                        setStudentName(profile.name);
                      }}
                      className={`group relative flex flex-col items-center p-2.5 sm:p-3 min-h-[44px] rounded-xl transition-all text-center ${
                        isActive
                          ? 'border-2 border-primary-container bg-primary-fixed/30'
                          : 'border border-outline-variant/60 bg-surface-container-low/50 hover:bg-surface-container-low'
                      }`}
                    >
                      {isActive && (
                        <span className="absolute top-1.5 left-1.5 sm:top-2 sm:left-2 w-5 h-5 rounded-full bg-primary-container text-on-primary flex items-center justify-center">
                          <span className="material-symbols-outlined text-[14px]">check</span>
                        </span>
                      )}
                      <div className="w-12 h-12 sm:w-14 sm:h-14 rounded-full overflow-hidden mb-2 border border-outline-variant shrink-0">
                        <AvatarImage src={profile.avatar} alt={profile.name} fallbackText={profile.name} />
                      </div>
                      <span className="text-label-md sm:text-label-lg truncate w-full text-on-surface">{profile.name}</span>
                      <span className="text-label-sm mt-0.5 text-on-surface-variant truncate w-full">{profile.grade}</span>
                    </button>
                  );
                })}
              </div>
            </div>

            <div>
              <label className="block text-label-lg text-on-surface mb-2" htmlFor="student-name">
                نام و نام خانوادگی دانش‌آموز
              </label>
              <input
                id="student-name"
                type="text"
                required
                value={studentName}
                onChange={(e) => setStudentName(e.target.value)}
                placeholder="نام خود را وارد کنید..."
                className="w-full h-11 px-4 rounded-lg bg-surface-container-low border border-outline-variant/70 text-on-surface text-body-md focus:bg-surface-container-lowest focus:border-primary-container focus:ring-2 focus:ring-primary-container/20 outline-none"
              />
            </div>

            <div>
              <div className="flex items-center justify-between gap-2 mb-2">
                <label className="text-label-lg text-on-surface" htmlFor="class-code">
                  کد ۶ رقمی کلاس
                </label>
                <span className="text-label-sm sm:text-label-md text-on-surface-variant">
                  کد متغیر دریافت‌شده از مدرس
                </span>
              </div>
              <input
                id="class-code"
                type="text"
                dir="ltr"
                inputMode="numeric"
                maxLength={6}
                required
                value={classCode}
                onChange={(e) => handleCodeChange(e.target.value)}
                placeholder="کد ۶ رقمی کلاس (مثلاً ۴۸۲۹۱۵)"
                className={`w-full h-11 px-4 rounded-lg text-on-surface text-title-md tracking-[0.25em] text-center focus:outline-none focus:ring-2 tabular-nums ${
                  errorMsg
                    ? 'bg-error-container/25 border-2 border-error focus:ring-error/25'
                    : 'bg-surface-container-low border border-outline-variant/70 focus:bg-surface-container-lowest focus:border-primary-container focus:ring-primary-container/20'
                }`}
              />
              {errorMsg && (
                <p className="mt-2 text-error text-label-md flex items-center gap-1">
                  <span className="material-symbols-outlined text-[16px]">error</span>
                  <span>{errorMsg}</span>
                </p>
              )}
            </div>

            <button
              type="submit"
              disabled={isLoading}
              className="w-full h-12 rounded-lg bg-primary-container hover:bg-primary text-on-primary text-title-md flex items-center justify-center gap-2 shadow-sm transition-all disabled:opacity-70"
            >
              <span className="material-symbols-outlined text-[20px]">login</span>
              <span>{isLoading ? 'در حال اتصال به کلاس...' : 'ورود به کلاس'}</span>
            </button>
          </form>
        </section>
      </main>
    </div>
  );
};

const TeacherLoginPage: React.FC = () => {
  const { navigate, loginTeacher } = useApp();
  const [name, setName] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    if (!name.trim() || !password.trim()) {
      setErrorMsg('لطفاً نام معلم و رمز عبور را وارد کنید.');
      return;
    }
    setIsLoading(true);
    const result = await loginTeacher(name, password);
    setIsLoading(false);
    if (!result.ok) setErrorMsg(result.error || 'نام معلم یا رمز عبور صحیح نیست.');
  };

  return (
    <div className="bg-background text-on-surface min-h-screen flex flex-col justify-between">
      <main className="flex-1 flex items-center justify-center p-4 sm:p-6">
        <div className="w-full max-w-md bg-surface-container-lowest rounded-xl border border-outline-variant/60 shadow-lg p-6 sm:p-8">
          <div className="flex flex-col items-center text-center mb-8">
            <div className="w-14 h-14 rounded-xl bg-primary-fixed flex items-center justify-center text-primary mb-4">
              <span className="material-symbols-outlined text-3xl material-symbols-filled">school</span>
            </div>
            <span className="text-title-md text-primary font-bold mb-1">کلاس‌یار</span>
            <h1 className="text-headline-md text-on-surface">ورود مدرس</h1>
            <p className="text-body-sm text-on-surface-variant mt-1">
              برای مدیریت کلاس‌های آنلاین وارد حساب کاربری اختصاصی خود شوید
            </p>
          </div>

          <form className="space-y-5" onSubmit={handleSubmit} noValidate>
            <div>
              <label className="block text-label-lg text-on-surface mb-2" htmlFor="teacherName">
                نام معلم
              </label>
              <input
                id="teacherName"
                type="text"
                autoComplete="username"
                required
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="نام و نام خانوادگی خود را وارد کنید"
                className="w-full h-11 px-4 rounded-lg bg-surface-container-low border border-outline-variant text-on-surface text-body-md focus:bg-surface-container-lowest focus:border-primary-container focus:outline-none"
              />
            </div>

            <div>
              <label className="block text-label-lg text-on-surface mb-2" htmlFor="password">
                رمز عبور
              </label>
              <div className="relative">
                <input
                  id="password"
                  type={showPassword ? 'text' : 'password'}
                  autoComplete="current-password"
                  required
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="رمز عبور خود را وارد کنید"
                  className="w-full h-11 pr-4 pl-11 rounded-lg bg-surface-container-low border border-outline-variant text-on-surface text-body-md focus:bg-surface-container-lowest focus:border-primary-container focus:outline-none"
                />
                <button
                  type="button"
                  aria-label="نمایش یا مخفی کردن رمز عبور"
                  onClick={() => setShowPassword((p) => !p)}
                  className="absolute left-2.5 top-1/2 -translate-y-1/2 p-1.5 rounded-lg text-on-surface-variant hover:text-on-surface"
                >
                  <span className="material-symbols-outlined text-xl block">
                    {showPassword ? 'visibility_off' : 'visibility'}
                  </span>
                </button>
              </div>
            </div>

            {errorMsg && (
              <div className="flex items-center gap-2 p-3 rounded-lg bg-error-container text-on-error-container text-body-sm">
                <span className="material-symbols-outlined text-lg shrink-0">error</span>
                <span>{errorMsg}</span>
              </div>
            )}

            <button
              type="submit"
              disabled={isLoading}
              className="w-full h-11 rounded-lg bg-primary-container hover:bg-primary text-on-primary text-label-lg shadow-sm transition-all disabled:opacity-60"
            >
              {isLoading ? 'در حال ورود...' : 'ورود به پنل مدیریت'}
            </button>
          </form>

          <div className="mt-6 pt-5 border-t border-outline-variant/50 text-center">
            <button
              type="button"
              onClick={() => navigate('home')}
              className="inline-flex items-center gap-1.5 text-label-lg text-on-surface-variant hover:text-primary"
            >
              <span className="material-symbols-outlined text-lg">arrow_forward</span>
              <span>بازگشت به صفحه اصلی</span>
            </button>
          </div>
        </div>
      </main>
      <SiteFooter />
    </div>
  );
};

const TeacherDashboardPage: React.FC = () => {
  const { classes, navigate, enterClassroomAsTeacher, showToast, teacherName, mustChangePassword } =
    useApp();
  const [filter, setFilter] = useState<'all' | 'active' | 'ended'>('all');

  const activeCount = classes.filter((c) => c.status === 'active').length;
  const endedCount = classes.filter((c) => c.status === 'ended').length;
  const totalStudents = classes.reduce((sum, c) => sum + c.studentCount, 0);
  const filteredClasses = classes.filter((c) => filter === 'all' || c.status === filter);

  const handleCopyCode = (code: string) => {
    void copyTextToClipboard(code).then((ok) => {
      showToast(ok ? `کد اختصاصی ${code} با موفقیت کپی شد` : `کد کلاس: ${code}`);
    });
  };

  return (
    <TeacherShell>
      <div className="space-y-6">
        {mustChangePassword && (
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 p-4 rounded-xl bg-primary-fixed/60 border border-primary/20">
            <div className="flex items-center gap-2.5 text-on-primary-fixed">
              <span className="material-symbols-outlined text-primary">security</span>
              <p className="text-body-sm">
                شما هنوز از رمز عبور اولیه استفاده می‌کنید. برای امنیت حساب خود، رمز عبورتان را تغییر دهید.
              </p>
            </div>
            <button
              type="button"
              onClick={() => navigate('change-password')}
              className="px-3.5 py-1.5 rounded-lg bg-primary text-on-primary text-label-md shrink-0 hover:bg-primary-container transition-colors"
            >
              تغییر رمز عبور
            </button>
          </div>
        )}

        <section className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4 bg-surface-container-lowest p-5 md:p-6 rounded-xl border border-outline-variant/40 shadow-xs">
          <div className="space-y-1">
            <h1 className="text-headline-md text-on-surface">
              سلام {teacherName}، به داشبورد کلاس‌یار خوش آمدید
            </h1>
            <p className="text-body-md text-on-surface-variant">
              وضعیت کلاس‌های آنلاین، کدهای دعوت و دانش‌آموزان خود را از اینجا مدیریت کنید.
            </p>
          </div>
          <button
            type="button"
            onClick={() => navigate('create-class')}
            className="inline-flex items-center justify-center gap-2 bg-primary hover:bg-primary-container text-on-primary text-label-lg px-5 py-3 rounded-xl shadow-sm transition-all active:scale-95 shrink-0"
          >
            <span className="material-symbols-outlined text-[22px]">add_circle</span>
            <span>ساخت کلاس جدید</span>
          </button>
        </section>

        <section className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
          {[
            { label: 'کلاس‌های فعال', value: `${toPersianDigits(activeCount)} کلاس`, icon: 'video_camera_front', color: 'bg-primary-fixed text-primary' },
            { label: 'کل دانش‌آموزان', value: `${toPersianDigits(totalStudents)} نفر`, icon: 'group', color: 'bg-secondary-container text-primary' },
            { label: 'کل کلاس‌های من', value: `${toPersianDigits(classes.length)} کلاس`, icon: 'schedule', color: 'bg-tertiary-fixed text-tertiary' },
            { label: 'کلاس‌های پایان‌یافته', value: `${toPersianDigits(endedCount)} کلاس`, icon: 'task_alt', color: 'bg-surface-container-high text-on-surface-variant' },
          ].map((stat, idx) => (
            <div key={idx} className="bg-surface-container-lowest p-5 rounded-xl border border-outline-variant/40 flex items-center justify-between">
              <div className="space-y-1">
                <p className="text-body-sm text-on-surface-variant">{stat.label}</p>
                <p className="text-headline-md text-on-surface tabular-nums">{stat.value}</p>
              </div>
              <div className={`w-12 h-12 rounded-xl ${stat.color} flex items-center justify-center`}>
                <span className="material-symbols-outlined text-[26px]">{stat.icon}</span>
              </div>
            </div>
          ))}
        </section>

        <section className="bg-surface-container-lowest rounded-xl border border-outline-variant/40 overflow-hidden">
          <div className="p-5 border-b border-outline-variant/40 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
            <div>
              <h2 className="text-headline-sm text-on-surface">کلاس‌های ساخته‌شده</h2>
              <p className="text-body-sm text-on-surface-variant">
                کد ۶ رقمی هر کلاس را کپی کرده و در اختیار دانش‌آموزان قرار دهید.
              </p>
            </div>
            <div className="flex items-center gap-2">
              {(['all', 'active', 'ended'] as const).map((key) => (
                <button
                  key={key}
                  type="button"
                  onClick={() => setFilter(key)}
                  className={`px-3 py-1.5 rounded-lg text-label-md transition-colors ${
                    filter === key
                      ? 'bg-primary-fixed text-on-primary-fixed'
                      : 'text-on-surface-variant hover:bg-surface-container-low'
                  }`}
                >
                  {key === 'all' ? 'همه' : key === 'active' ? 'فعال' : 'پایان‌یافته'}
                </button>
              ))}
            </div>
          </div>

          {filteredClasses.length === 0 ? (
            <div className="p-10 text-center space-y-3">
              <p className="text-title-md text-on-surface">هنوز کلاسی در این بخش ثبت نشده است</p>
              <button
                type="button"
                onClick={() => navigate('create-class')}
                className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-primary text-on-primary text-label-lg"
              >
                <span className="material-symbols-outlined text-[18px]">add_circle</span>
                <span>ایجاد اولین کلاس</span>
              </button>
            </div>
          ) : (
            <div className="p-5 grid grid-cols-1 md:grid-cols-2 gap-4">
              {filteredClasses.map((cls) => {
                const isActive = cls.status === 'active';
                return (
                  <article
                    key={cls.id}
                    className={`p-5 rounded-xl bg-surface-container-low/60 border border-outline-variant/50 flex flex-col justify-between gap-4 ${
                      isActive ? 'hover:border-primary/40' : 'opacity-90'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-3">
                      <div className="space-y-1">
                        <span
                          className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-label-md ${
                            isActive
                              ? 'bg-tertiary-fixed text-on-tertiary-fixed'
                              : 'bg-surface-container-high text-on-surface-variant'
                          }`}
                        >
                          <span className={`w-1.5 h-1.5 rounded-full ${isActive ? 'bg-tertiary' : 'bg-outline'}`}></span>
                          {isActive ? 'فعال' : 'پایان‌یافته'}
                        </span>
                        <h3 className="text-title-lg text-on-surface pt-1">{cls.title}</h3>
                      </div>
                      <span className="text-body-sm text-on-surface-variant bg-surface-container-lowest px-2.5 py-1 rounded-lg border border-outline-variant/40 tabular-nums shrink-0">
                        {toPersianDigits(cls.studentCount)} دانش‌آموز
                      </span>
                    </div>

                    <div className="flex items-center justify-between bg-surface-container-lowest px-3.5 py-2.5 rounded-lg border border-outline-variant/40">
                      <div className="flex items-center gap-2">
                        <span className="text-body-sm text-on-surface-variant">کد اختصاصی:</span>
                        <span className="text-title-md tracking-widest tabular-nums text-primary" dir="ltr">
                          {cls.code}
                        </span>
                      </div>
                      <button
                        type="button"
                        onClick={() => handleCopyCode(cls.code)}
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-label-md text-primary hover:bg-primary-fixed/60"
                      >
                        <span className="material-symbols-outlined text-[16px]">content_copy</span>
                        <span>کپی</span>
                      </button>
                    </div>

                    <div className="space-y-2 pt-1">
                      <div className="flex flex-wrap items-center gap-1.5 text-label-sm text-on-surface-variant">
                        {cls.weekdays.length > 0 && (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-surface-container-lowest border border-outline-variant/40">
                            <span className="material-symbols-outlined text-[14px] text-primary">date_range</span>
                            <span>{cls.weekdays.join(' و ')}</span>
                          </span>
                        )}
                        {cls.classDate && (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-surface-container-lowest border border-outline-variant/40">
                            <span className="material-symbols-outlined text-[14px] text-primary">calendar_today</span>
                            <span>{formatIsoDateToPersian(cls.classDate)}</span>
                          </span>
                        )}
                        {(cls.startTime || cls.endTime) && (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-surface-container-lowest border border-outline-variant/40 tabular-nums">
                            <span className="material-symbols-outlined text-[14px] text-primary">schedule</span>
                            <span>
                              {cls.startTime && cls.endTime
                                ? `${toPersianDigits(cls.startTime)} تا ${toPersianDigits(cls.endTime)}`
                                : toPersianDigits(cls.startTime || cls.endTime)}
                            </span>
                          </span>
                        )}
                        {cls.weekdays.length === 0 && !cls.classDate && !cls.startTime && !cls.endTime && (
                          <span>{cls.schedule}</span>
                        )}
                      </div>
                      <div className="flex justify-end">
                        <button
                          type="button"
                          disabled={!isActive}
                          onClick={() => enterClassroomAsTeacher(cls.id)}
                          className={`inline-flex items-center gap-1.5 text-label-lg px-4 min-h-[42px] rounded-lg transition-all whitespace-nowrap ${
                            isActive
                              ? 'bg-primary hover:bg-primary-container text-on-primary'
                              : 'bg-surface-container-high text-on-surface-variant cursor-not-allowed opacity-60'
                          }`}
                        >
                          <span className="material-symbols-outlined text-[18px]">
                            {isActive ? 'login' : 'lock'}
                          </span>
                          <span>ورود به کلاس آنلاین</span>
                        </button>
                      </div>
                    </div>
                  </article>
                );
              })}
            </div>
          )}
        </section>
      </div>
    </TeacherShell>
  );
};

const MyClassesPage: React.FC = () => {
  const {
    classes,
    navigate,
    enterClassroomAsTeacher,
    toggleClassStatus,
    regenerateClassCodeAction,
    deleteClass,
    showToast,
  } = useApp();
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState<'all' | 'active' | 'ended'>('all');

  const normalizedQuery = toEnglishDigits(search.trim());
  const filtered = classes.filter(
    (cls) =>
      (filter === 'all' || cls.status === filter) &&
      (cls.title.includes(search.trim()) ||
        cls.code.includes(search.trim()) ||
        (normalizedQuery.length > 0 && cls.code.includes(normalizedQuery)))
  );

  return (
    <TeacherShell>
      <div className="space-y-6">
        <section className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4 bg-surface-container-lowest p-5 rounded-xl border border-outline-variant/40">
          <div>
            <h1 className="text-headline-md text-on-surface">کلاس‌های من</h1>
            <p className="text-body-sm text-on-surface-variant">
              مدیریت زمان‌بندی جلسات، تولید کد متغیر دعوت و ورود مستقیم به کلاس آنلاین
            </p>
          </div>
          <button
            type="button"
            onClick={() => navigate('create-class')}
            className="inline-flex items-center justify-center gap-2 bg-primary hover:bg-primary-container text-on-primary text-label-lg px-4 min-h-[44px] rounded-xl shrink-0"
          >
            <span className="material-symbols-outlined text-[20px]">add_circle</span>
            <span>ساخت کلاس جدید</span>
          </button>
        </section>

        <section className="bg-surface-container-lowest rounded-xl border border-outline-variant/40 p-4 sm:p-5 space-y-5">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="جستجو بر اساس نام یا کد ۶ رقمی..."
              className="flex-1 max-w-sm h-11 px-3 rounded-lg bg-surface-container-low border border-outline-variant/60 text-body-md text-on-surface focus:outline-none focus:ring-2 focus:ring-primary"
            />
            <div className="flex items-center gap-2">
              {(['all', 'active', 'ended'] as const).map((key) => (
                <button
                  key={key}
                  type="button"
                  onClick={() => setFilter(key)}
                  className={`px-3 min-h-[38px] rounded-lg text-label-md ${
                    filter === key
                      ? 'bg-primary-fixed text-on-primary-fixed'
                      : 'text-on-surface-variant hover:bg-surface-container-low'
                  }`}
                >
                  {key === 'all' ? 'همه' : key === 'active' ? 'فعال' : 'پایان‌یافته'}
                </button>
              ))}
            </div>
          </div>

          <div className="space-y-3">
            {filtered.map((cls) => {
              const isActive = cls.status === 'active';
              return (
                <div
                  key={cls.id}
                  className="p-4 rounded-xl bg-surface-container-low/60 border border-outline-variant/50 flex flex-col lg:flex-row lg:items-center justify-between gap-4"
                >
                  <div className="space-y-1.5 min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span
                        className={`px-2.5 py-0.5 rounded-full text-label-sm ${
                          isActive
                            ? 'bg-tertiary-fixed text-on-tertiary-fixed'
                            : 'bg-surface-container-high text-on-surface-variant'
                        }`}
                      >
                        {isActive ? 'فعال' : 'پایان‌یافته'}
                      </span>
                      <h3 className="text-title-md text-on-surface">{cls.title}</h3>
                    </div>
                    <div className="flex items-center gap-2 sm:gap-3 text-body-sm text-on-surface-variant flex-wrap">
                      <span>{cls.schedule}</span>
                      <span>•</span>
                      <span>{toPersianDigits(cls.studentCount)} دانش‌آموز</span>
                      <span>•</span>
                      <button
                        type="button"
                        onClick={() => {
                          void copyTextToClipboard(cls.code).then((ok) => {
                            showToast(ok ? `کد ${cls.code} کپی شد` : `کد کلاس: ${cls.code}`);
                          });
                        }}
                        className="text-primary hover:underline tabular-nums font-semibold"
                      >
                        کد: {cls.code}
                      </button>
                      {isActive && (
                        <button
                          type="button"
                          onClick={() =>
                            regenerateClassCodeAction(cls.id).catch((e) =>
                              showToast(e instanceof Error ? e.message : 'خطا')
                            )
                          }
                          className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-primary-fixed/70 hover:bg-primary-fixed text-on-primary-fixed text-label-sm"
                        >
                          <span className="material-symbols-outlined text-[14px]">refresh</span>
                          <span>کد متغیر جدید</span>
                        </button>
                      )}
                    </div>
                  </div>
                  <div className="flex items-center gap-2 shrink-0 flex-wrap">
                    <button
                      type="button"
                      onClick={() =>
                        toggleClassStatus(cls.id).catch((e) =>
                          showToast(e instanceof Error ? e.message : 'خطا')
                        )
                      }
                      className="px-3 min-h-[42px] rounded-lg border border-outline-variant/60 bg-surface-container-lowest text-on-surface-variant text-label-md"
                    >
                      {isActive ? 'اتمام کلاس' : 'فعال‌سازی مجدد'}
                    </button>
                    {isActive && (
                      <button
                        type="button"
                        onClick={() => enterClassroomAsTeacher(cls.id)}
                        className="inline-flex items-center gap-1.5 px-4 min-h-[42px] rounded-lg bg-primary hover:bg-primary-container text-on-primary text-label-md"
                      >
                        <span className="material-symbols-outlined text-[18px]">login</span>
                        <span>ورود به کلاس</span>
                      </button>
                    )}
                    <button
                      type="button"
                      aria-label="حذف کلاس"
                      onClick={() =>
                        deleteClass(cls.id).catch((e) =>
                          showToast(e instanceof Error ? e.message : 'خطا')
                        )
                      }
                      className="min-w-[44px] min-h-[44px] flex items-center justify-center rounded-lg text-error hover:bg-error-container/50"
                    >
                      <span className="material-symbols-outlined text-[18px]">delete</span>
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </section>
      </div>
    </TeacherShell>
  );
};

const HOURS_24 = Array.from({ length: 24 }, (_, i) => String(i).padStart(2, '0'));
const MINUTES_60 = Array.from({ length: 60 }, (_, i) => String(i).padStart(2, '0'));

const Time24Picker: React.FC<{
  id: string;
  label: string;
  value: string;
  onChange: (nextValue: string) => void;
}> = ({ id, label, value, onChange }) => {
  const [hour = '16', minute = '00'] = value.split(':');
  return (
    <div>
      <label className="block text-label-md text-on-surface mb-1.5" htmlFor={`${id}-hour`}>
        {label} <span className="text-error">*</span>
      </label>
      <div
        dir="ltr"
        className="h-11 px-2 rounded-lg bg-surface-container-lowest border border-outline-variant flex items-center justify-center gap-1 focus-within:ring-2 focus-within:ring-primary-container"
      >
        <select
          id={`${id}-hour`}
          aria-label={`${label} - ساعت (۲۴ ساعته)`}
          value={HOURS_24.includes(hour) ? hour : '16'}
          onChange={(e) => onChange(`${e.target.value}:${minute}`)}
          className="flex-1 h-9 bg-transparent text-center text-body-md font-semibold text-on-surface tabular-nums focus:outline-none cursor-pointer"
        >
          {HOURS_24.map((h) => (
            <option key={h} value={h}>
              {toPersianDigits(h)}
            </option>
          ))}
        </select>
        <span className="text-title-md text-on-surface-variant font-bold px-0.5">:</span>
        <select
          id={`${id}-minute`}
          aria-label={`${label} - دقیقه`}
          value={MINUTES_60.includes(minute) ? minute : '00'}
          onChange={(e) => onChange(`${hour}:${e.target.value}`)}
          className="flex-1 h-9 bg-transparent text-center text-body-md font-semibold text-on-surface tabular-nums focus:outline-none cursor-pointer"
        >
          {MINUTES_60.map((m) => (
            <option key={m} value={m}>
              {toPersianDigits(m)}
            </option>
          ))}
        </select>
      </div>
    </div>
  );
};

const CreateClassPage: React.FC = () => {
  const {
    createNewClass,
    regenerateClassCodeAction,
    enterClassroomAsTeacher,
    showToast,
  } = useApp();
  const [className, setClassName] = useState('');
  const [selectedWeekdays, setSelectedWeekdays] = useState<string[]>(['دوشنبه', 'چهارشنبه']);
  const [classDate, setClassDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [startTime, setStartTime] = useState('16:00');
  const [endTime, setEndTime] = useState('17:30');
  const [inputError, setInputError] = useState<string | null>(null);
  const [createdClass, setCreatedClass] = useState<ClassSession | null>(null);
  const [copied, setCopied] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);

  const toggleWeekday = (day: string) => {
    setSelectedWeekdays((prev) => {
      if (prev.includes(day)) {
        return prev.filter((d) => d !== day);
      }
      const next = [...prev, day];
      return PERSIAN_WEEKDAYS.filter((wd) => next.includes(wd));
    });
  };

  const schedulePreview = buildSchedulePreview({
    weekdays: selectedWeekdays,
    classDate,
    startTime,
    endTime,
  });

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!className.trim()) {
      setInputError('لطفاً نام کلاس را وارد کنید.');
      return;
    }
    if (selectedWeekdays.length === 0) {
      setInputError('لطفاً حداقل یک روز از هفته را انتخاب کنید.');
      return;
    }
    if (!classDate) {
      setInputError('لطفاً تاریخ برگزاری کلاس را مشخص کنید.');
      return;
    }
    if (!startTime || !endTime) {
      setInputError('لطفاً ساعت شروع و ساعت پایان کلاس را مشخص کنید.');
      return;
    }
    if (endTime <= startTime) {
      setInputError('ساعت پایان کلاس باید بعد از ساعت شروع کلاس باشد.');
      return;
    }
    setInputError(null);
    setIsSubmitting(true);
    try {
      const created = await createNewClass({
        title: className,
        weekdays: selectedWeekdays,
        classDate,
        startTime,
        endTime,
      });
      setCreatedClass(created);
      setClassName('');
    } catch (err) {
      setInputError(err instanceof Error ? err.message : 'خطا در ساخت کلاس');
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <TeacherShell>
      <div className="max-w-2xl mx-auto py-4 md:py-8 space-y-6">
        <div className="space-y-1.5">
          <h1 className="text-headline-md text-on-surface">ساخت کلاس جدید</h1>
          <p className="text-body-md text-on-surface-variant">
            روزهای هفته، تاریخ و ساعت شروع و پایان کلاس را مشخص کنید تا یک کد ۶ رقمی تصادفی و متغیر برای ورود دانش‌آموزان صادر شود.
          </p>
        </div>

        <section className="bg-surface-container-lowest rounded-xl p-5 sm:p-6 md:p-8 shadow-sm border border-outline-variant/40 space-y-6">
          <form className="space-y-5" onSubmit={handleSubmit} noValidate>
            <div>
              <label className="block text-label-lg text-on-surface mb-2" htmlFor="class-name-input">
                نام کلاس <span className="text-error">*</span>
              </label>
              <input
                id="class-name-input"
                type="text"
                value={className}
                onChange={(e) => {
                  setClassName(e.target.value);
                  if (e.target.value.trim()) setInputError(null);
                }}
                placeholder="مثلاً: ریاضی پیشرفته - پایه دوازدهم"
                className="w-full h-11 px-4 rounded-lg bg-surface-container-low border border-outline-variant text-body-md text-on-surface focus:outline-none focus:ring-2 focus:ring-primary-container"
              />
            </div>

            <div className="p-4 rounded-xl bg-surface-container-low/70 border border-outline-variant/50 space-y-4">
              <div className="flex items-center justify-between flex-wrap gap-2">
                <span className="text-title-md text-on-surface flex items-center gap-1.5">
                  <span className="material-symbols-outlined text-primary text-[20px]">event_note</span>
                  <span>زمان‌بندی برگزاری کلاس</span>
                </span>
                <div className="flex items-center gap-1.5 flex-wrap">
                  <button
                    type="button"
                    onClick={() => setSelectedWeekdays(['دوشنبه', 'چهارشنبه'])}
                    className="px-2.5 py-1 rounded-md bg-primary-fixed/70 hover:bg-primary-fixed text-on-primary-fixed text-label-sm"
                  >
                    دوشنبه و چهارشنبه
                  </button>
                  <button
                    type="button"
                    onClick={() => setSelectedWeekdays(['شنبه', 'دوشنبه', 'چهارشنبه'])}
                    className="px-2.5 py-1 rounded-md bg-surface-container-lowest border border-outline-variant/60 hover:border-primary text-on-surface-variant text-label-sm"
                  >
                    زوج (شنبه، دوشنبه، چهارشنبه)
                  </button>
                </div>
              </div>

              <div>
                <label className="block text-label-lg text-on-surface mb-2">
                  روزهای هفته <span className="text-error">*</span>
                </label>
                <div className="grid grid-cols-3 sm:grid-cols-4 md:grid-cols-7 gap-2">
                  {PERSIAN_WEEKDAYS.map((day) => {
                    const active = selectedWeekdays.includes(day);
                    return (
                      <button
                        key={day}
                        type="button"
                        aria-pressed={active}
                        onClick={() => toggleWeekday(day)}
                        className={`min-h-[44px] px-2 rounded-lg text-label-md border transition-all ${
                          active
                            ? 'bg-primary text-on-primary border-primary font-semibold shadow-xs'
                            : 'bg-surface-container-lowest text-on-surface-variant border-outline-variant/60 hover:border-primary/50'
                        }`}
                      >
                        {day}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label className="block text-label-md text-on-surface mb-1.5" htmlFor="class-date-input">
                    تاریخ برگزاری / شروع <span className="text-error">*</span>
                  </label>
                  <input
                    id="class-date-input"
                    type="date"
                    dir="ltr"
                    value={classDate}
                    onChange={(e) => setClassDate(e.target.value)}
                    className="w-full h-11 px-3 rounded-lg bg-surface-container-lowest border border-outline-variant text-body-md text-on-surface focus:outline-none focus:ring-2 focus:ring-primary-container"
                  />
                  {classDate && (
                    <span className="text-label-sm text-primary block mt-1">
                      معادل شمسی: {formatIsoDateToPersian(classDate)}
                    </span>
                  )}
                </div>

                <Time24Picker
                  id="class-start-time"
                  label="ساعت شروع (۲۴ ساعته)"
                  value={startTime}
                  onChange={setStartTime}
                />

                <Time24Picker
                  id="class-end-time"
                  label="ساعت پایان (۲۴ ساعته)"
                  value={endTime}
                  onChange={setEndTime}
                />
              </div>

              <div className="p-3 rounded-lg bg-surface-container-lowest border border-outline-variant/50 flex items-center justify-between gap-2 flex-wrap">
                <span className="text-label-md text-on-surface-variant">خلاصه زمان‌بندی:</span>
                <span className="text-label-lg text-primary font-semibold">{schedulePreview}</span>
              </div>
            </div>

            {inputError && (
              <div className="p-3 rounded-lg bg-error-container text-on-error-container text-label-md flex items-center gap-2">
                <span className="material-symbols-outlined text-[18px]">error</span>
                <span>{inputError}</span>
              </div>
            )}

            <button
              type="submit"
              disabled={isSubmitting}
              className="w-full h-12 bg-primary-container hover:bg-primary text-on-primary rounded-lg text-label-lg flex items-center justify-center gap-2 shadow-sm disabled:opacity-60"
            >
              <span className="material-symbols-outlined text-[20px]">add_circle</span>
              <span>{isSubmitting ? 'در حال ایجاد کلاس و تولید کد متغیر...' : 'ساخت کلاس و صدور کد ۶ رقمی'}</span>
            </button>
          </form>

          {createdClass && (
            <div className="pt-6 border-t border-outline-variant/40 space-y-5">
              <div className="flex items-center justify-between gap-3 flex-wrap">
                <span className="text-title-md text-on-surface">کد اختصاصی و متغیر کلاس آماده است</span>
                <span className="px-3 py-1 rounded-full bg-secondary-container text-on-secondary-container text-label-md">
                  {createdClass.title}
                </span>
              </div>

              <div className="bg-surface-container-low rounded-xl p-5 sm:p-6 text-center border border-outline-variant/50 space-y-2">
                <p className="text-label-md text-on-surface-variant">کد ورود ۶ رقمی دانش‌آموزان (یکتا و تصادفی)</p>
                <div dir="ltr" className="text-headline-lg tracking-[0.35em] text-primary font-extrabold select-all tabular-nums">
                  {createdClass.code}
                </div>
                <p className="text-body-sm text-on-surface-variant pt-1">{createdClass.schedule}</p>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <button
                  type="button"
                  onClick={() => {
                    void copyTextToClipboard(createdClass.code).then((ok) => {
                      if (ok) {
                        setCopied(true);
                        showToast(`کد ${createdClass.code} کپی شد`);
                        setTimeout(() => setCopied(false), 2000);
                      } else {
                        showToast(`کد کلاس: ${createdClass.code}`);
                      }
                    });
                  }}
                  className="min-h-[44px] px-4 rounded-lg bg-secondary-container hover:bg-primary-fixed text-on-primary-fixed-variant text-label-md flex items-center justify-center gap-2"
                >
                  <span className="material-symbols-outlined text-[18px]">
                    {copied ? 'check' : 'content_copy'}
                  </span>
                  <span>{copied ? 'کپی شد!' : 'کپی کد کلاس'}</span>
                </button>
                <button
                  type="button"
                  onClick={() =>
                    regenerateClassCodeAction(createdClass.id)
                      .then((updated) => {
                        if (updated) setCreatedClass(updated);
                      })
                      .catch((e) => showToast(e instanceof Error ? e.message : 'خطا'))
                  }
                  className="min-h-[44px] px-4 rounded-lg border border-outline-variant/70 bg-surface-container-low hover:bg-surface-container text-on-surface text-label-md flex items-center justify-center gap-2"
                >
                  <span className="material-symbols-outlined text-[18px]">refresh</span>
                  <span>کد متغیر جدید</span>
                </button>
                <button
                  type="button"
                  onClick={() => enterClassroomAsTeacher(createdClass.id)}
                  className="min-h-[44px] px-4 rounded-lg bg-primary-container hover:bg-primary text-on-primary text-label-md flex items-center justify-center gap-2"
                >
                  <span className="material-symbols-outlined text-[18px]">video_call</span>
                  <span>ورود به کلاس</span>
                </button>
              </div>
            </div>
          )}
        </section>
      </div>
    </TeacherShell>
  );
};

const ManageStudentsPage: React.FC = () => {
  const {
    rosterStudents,
    classes,
    toggleRosterStudentMic,
    addParticipant,
    removeParticipant,
    refreshTeacherData,
    showToast,
  } = useApp();
  const [search, setSearch] = useState('');
  const [selectedClassId, setSelectedClassId] = useState('all');
  const [newName, setNewName] = useState('');
  const [newGrade, setNewGrade] = useState('پایه یازدهم');
  const [targetClassId, setTargetClassId] = useState(classes[0]?.id || '');

  useEffect(() => {
    if (classes.length === 0) {
      if (targetClassId !== '') setTargetClassId('');
      if (selectedClassId !== 'all') setSelectedClassId('all');
      return;
    }
    if (!classes.some((c) => c.id === targetClassId)) {
      setTargetClassId(classes[0].id);
    }
    if (selectedClassId !== 'all' && !classes.some((c) => c.id === selectedClassId)) {
      setSelectedClassId('all');
    }
  }, [classes, targetClassId, selectedClassId]);

  useEffect(() => {
    refreshTeacherData().catch(() => {});
  }, [refreshTeacherData]);

  const filtered = rosterStudents.filter(
    (p) =>
      p.name.includes(search.trim()) &&
      (selectedClassId === 'all' || p.classId === selectedClassId)
  );

  const handleAdd = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newName.trim() || !targetClassId) return;
    try {
      await addParticipant(newName, newGrade, targetClassId);
      setNewName('');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'خطا در افزودن دانش‌آموز');
    }
  };

  return (
    <TeacherShell>
      <div className="space-y-6">
        <section className="bg-surface-container-lowest p-5 rounded-xl border border-outline-variant/40">
          <h1 className="text-headline-md text-on-surface">مدیریت دانش‌آموزان</h1>
          <p className="text-body-sm text-on-surface-variant">
            افزودن دانش‌آموز جدید، کنترل مجوز میکروفون و مشاهده فهرست کلاس‌ها
          </p>
        </section>

        <section className="bg-surface-container-lowest rounded-xl border border-outline-variant/40 p-5">
          <h2 className="text-title-md text-on-surface mb-4">افزودن دانش‌آموز به کلاس</h2>
          <form onSubmit={handleAdd} className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
            <input
              type="text"
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              placeholder="نام و نام خانوادگی دانش‌آموز"
              className="h-10 px-3 rounded-lg bg-surface-container-low border border-outline-variant/70 text-body-md text-on-surface"
            />
            <input
              type="text"
              value={newGrade}
              onChange={(e) => setNewGrade(e.target.value)}
              placeholder="پایه تحصیلی"
              className="h-10 px-3 rounded-lg bg-surface-container-low border border-outline-variant/70 text-body-md text-on-surface"
            />
            <select
              value={targetClassId}
              onChange={(e) => setTargetClassId(e.target.value)}
              className="h-10 px-3 rounded-lg bg-surface-container-low border border-outline-variant/70 text-body-md text-on-surface"
            >
              {classes.map((cls) => (
                <option key={cls.id} value={cls.id}>
                  {cls.title}
                </option>
              ))}
            </select>
            <button
              type="submit"
              disabled={classes.length === 0}
              className="h-10 px-4 rounded-lg bg-primary hover:bg-primary-container text-on-primary text-label-lg flex items-center justify-center gap-1.5 disabled:opacity-50"
            >
              <span className="material-symbols-outlined text-[18px]">person_add</span>
              <span>افزودن</span>
            </button>
          </form>
          {classes.length === 0 && (
            <p className="text-body-sm text-on-surface-variant mt-3">
              برای افزودن دانش‌آموز، ابتدا یک کلاس جدید بسازید.
            </p>
          )}
        </section>

        <section className="bg-surface-container-lowest rounded-xl border border-outline-variant/40 p-5 space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="جستجوی نام دانش‌آموز..."
              className="flex-1 max-w-sm h-10 px-3 rounded-lg bg-surface-container-low border border-outline-variant/60 text-body-md text-on-surface"
            />
            <div className="flex items-center gap-2">
              <select
                value={selectedClassId}
                onChange={(e) => setSelectedClassId(e.target.value)}
                className="h-10 px-3 rounded-lg bg-surface-container-low border border-outline-variant/60 text-body-sm text-on-surface"
              >
                <option value="all">همه کلاس‌ها</option>
                {classes.map((cls) => (
                  <option key={cls.id} value={cls.id}>
                    {cls.title}
                  </option>
                ))}
              </select>
              <span className="text-label-md text-on-surface-variant tabular-nums whitespace-nowrap">
                {toPersianDigits(filtered.length)} نفر
              </span>
            </div>
          </div>

          <div className="space-y-2.5">
            {filtered.map((student) => (
              <div
                key={student.id}
                className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 p-3.5 rounded-xl bg-surface-container-low/50 border border-outline-variant/50"
              >
                <div className="flex items-center gap-3 min-w-0">
                  <div className="w-10 h-10 rounded-full overflow-hidden shrink-0">
                    <AvatarImage alt={student.name} fallbackText={student.name} />
                  </div>
                  <div className="min-w-0">
                    <p className="text-label-lg text-on-surface truncate">{student.name}</p>
                    <p className="text-label-sm text-on-surface-variant">
                      {student.grade} • {student.classTitle} ({student.classCode})
                    </p>
                  </div>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={() =>
                      toggleRosterStudentMic(student.classId, student.id, !student.micAllowed).catch(
                        (err) =>
                          showToast(err instanceof Error ? err.message : 'خطا در تغییر مجوز میکروفون')
                      )
                    }
                    className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-label-md ${
                      student.micAllowed
                        ? 'bg-tertiary text-on-tertiary'
                        : 'bg-surface-container-lowest text-on-surface-variant border border-outline-variant'
                    }`}
                  >
                    <span className="material-symbols-outlined text-[16px]">
                      {student.micAllowed ? 'mic' : 'mic_off'}
                    </span>
                    <span>{student.micAllowed ? 'میکروفون مجاز' : 'میکروفون بسته'}</span>
                  </button>
                  <button
                    type="button"
                    aria-label="حذف دانش‌آموز"
                    onClick={() =>
                      removeParticipant(student.classId, student.id).catch((err) =>
                        showToast(err instanceof Error ? err.message : 'خطا در حذف دانش‌آموز')
                      )
                    }
                    className="min-w-[44px] min-h-[44px] flex items-center justify-center rounded-lg text-error hover:bg-error-container/40"
                  >
                    <span className="material-symbols-outlined text-[18px]">person_remove</span>
                  </button>
                </div>
              </div>
            ))}
          </div>
        </section>
      </div>
    </TeacherShell>
  );
};

const ChangePasswordPage: React.FC = () => {
  const { updateTeacherPassword, navigate, teacherName } = useApp();
  const [currentPass, setCurrentPass] = useState('');
  const [newPass, setNewPass] = useState('');
  const [confirmPass, setConfirmPass] = useState('');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setSuccessMsg(null);
    if (newPass !== confirmPass) {
      setErrorMsg('رمز عبور جدید و تکرار آن یکسان نیستند.');
      return;
    }
    setIsSubmitting(true);
    const res = await updateTeacherPassword(currentPass, newPass);
    setIsSubmitting(false);
    if (!res.ok) {
      setErrorMsg(res.error || 'خطا در تغییر رمز عبور');
      return;
    }
    setSuccessMsg(`رمز عبور حساب «${teacherName}» با موفقیت و به‌صورت امن در سرور تغییر یافت.`);
    setCurrentPass('');
    setNewPass('');
    setConfirmPass('');
  };

  return (
    <TeacherShell>
      <div className="max-w-xl mx-auto py-4 space-y-6">
        <div className="space-y-1">
          <h1 className="text-headline-md text-on-surface">تغییر رمز عبور معلم</h1>
          <p className="text-body-sm text-on-surface-variant">
            رمز عبور جدید فقط برای حساب کاربری «{teacherName}» به‌صورت هش‌شده ذخیره می‌شود و رمز سایر مدرسان را تغییر نمی‌دهد.
          </p>
        </div>

        <section className="bg-surface-container-lowest rounded-xl border border-outline-variant/40 p-6 space-y-5 shadow-xs">
          <form onSubmit={handleSubmit} className="space-y-4">
            <div>
              <label className="block text-label-lg text-on-surface mb-1.5" htmlFor="curr-pass">
                رمز عبور فعلی
              </label>
              <input
                id="curr-pass"
                type="password"
                value={currentPass}
                onChange={(e) => setCurrentPass(e.target.value)}
                placeholder="رمز عبور فعلی را وارد کنید"
                className="w-full h-11 px-4 rounded-lg bg-surface-container-low border border-outline-variant text-body-md text-on-surface"
              />
            </div>
            <div>
              <label className="block text-label-lg text-on-surface mb-1.5" htmlFor="new-pass">
                رمز عبور جدید
              </label>
              <input
                id="new-pass"
                type="password"
                value={newPass}
                onChange={(e) => setNewPass(e.target.value)}
                placeholder="حداقل ۴ کاراکتر"
                className="w-full h-11 px-4 rounded-lg bg-surface-container-low border border-outline-variant text-body-md text-on-surface"
              />
            </div>
            <div>
              <label className="block text-label-lg text-on-surface mb-1.5" htmlFor="conf-pass">
                تکرار رمز عبور جدید
              </label>
              <input
                id="conf-pass"
                type="password"
                value={confirmPass}
                onChange={(e) => setConfirmPass(e.target.value)}
                placeholder="رمز عبور جدید را مجدداً وارد کنید"
                className="w-full h-11 px-4 rounded-lg bg-surface-container-low border border-outline-variant text-body-md text-on-surface"
              />
            </div>

            {errorMsg && (
              <div className="p-3 rounded-lg bg-error-container text-on-error-container text-body-sm">
                {errorMsg}
              </div>
            )}
            {successMsg && (
              <div className="p-3 rounded-lg bg-tertiary-fixed text-on-tertiary-fixed text-body-sm">
                {successMsg}
              </div>
            )}

            <div className="flex items-center gap-3 pt-2">
              <button
                type="submit"
                disabled={isSubmitting}
                className="flex-1 h-11 rounded-lg bg-primary hover:bg-primary-container text-on-primary text-label-lg disabled:opacity-60"
              >
                {isSubmitting ? 'در حال ذخیره...' : 'ذخیره رمز عبور جدید'}
              </button>
              <button
                type="button"
                onClick={() => navigate('teacher-dashboard')}
                className="h-11 px-5 rounded-lg bg-surface-container-low hover:bg-surface-container text-on-surface-variant text-label-lg"
              >
                بازگشت
              </button>
            </div>
          </form>
        </section>
      </div>
    </TeacherShell>
  );
};

// ============================================================================
// 7. LIVE CLASSROOM PAGE (Dark Grid + Light Presentation & Control Drawer)
// ============================================================================
const activeRemoteAudioElements = new Set<HTMLAudioElement>();

function unlockAllRemoteAudioElements(): void {
  activeRemoteAudioElements.forEach((el) => {
    try {
      el.volume = 1;
      el.muted = false;
      const p = el.play();
      if (p) p.catch(() => {});
    } catch {
      // ignore
    }
  });
}

const VideoStream: React.FC<{
  stream: MediaStream | null | undefined;
  muted?: boolean;
  className?: string;
}> = ({ stream, muted = true, className = 'w-full h-full object-cover' }) => {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  useEffect(() => {
    const el = videoRef.current;
    if (!el) return;
    if (!stream) {
      el.srcObject = null;
      return;
    }
    if (el.srcObject !== stream) {
      el.srcObject = stream;
    }
    el.muted = muted;
    el.playsInline = true;
    let retryTimer: number | null = null;
    const tryPlay = () => {
      const playPromise = el.play();
      if (playPromise) {
        playPromise.catch((err) => {
          const name = err instanceof DOMException || err instanceof Error ? err.name : '';
          if (name === 'AbortError' && retryTimer === null) {
            retryTimer = window.setTimeout(() => {
              retryTimer = null;
              el.play().catch(() => {});
            }, 150);
          }
        });
      }
    };
    tryPlay();
    const tracks = stream.getVideoTracks();
    tracks.forEach((t) => t.addEventListener('unmute', tryPlay));
    stream.addEventListener('addtrack', tryPlay);
    return () => {
      if (retryTimer !== null) window.clearTimeout(retryTimer);
      tracks.forEach((t) => t.removeEventListener('unmute', tryPlay));
      stream.removeEventListener('addtrack', tryPlay);
    };
  }, [stream, muted]);
  return (
    <video
      ref={videoRef}
      autoPlay
      playsInline
      muted={muted}
      onLoadedMetadata={(e) => {
        e.currentTarget.play().catch(() => {});
      }}
      onCanPlay={(e) => {
        e.currentTarget.play().catch(() => {});
      }}
      className={className}
    />
  );
};

const AudioStream: React.FC<{
  stream: MediaStream | null | undefined;
  unlockTick: number;
  onAutoplayBlocked?: () => void;
  onAudioPlaying?: () => void;
}> = ({ stream, unlockTick, onAutoplayBlocked, onAudioPlaying }) => {
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const blockedRef = useRef(onAutoplayBlocked);
  const playingRef = useRef(onAudioPlaying);

  useEffect(() => {
    blockedRef.current = onAutoplayBlocked;
    playingRef.current = onAudioPlaying;
  }, [onAutoplayBlocked, onAudioPlaying]);

  useEffect(() => {
    const el = audioRef.current;
    if (!el) return;
    activeRemoteAudioElements.add(el);
    return () => {
      activeRemoteAudioElements.delete(el);
    };
  }, []);

  useEffect(() => {
    const el = audioRef.current;
    if (!el) return;
    if (!stream) {
      el.srcObject = null;
      return;
    }
    if (el.srcObject !== stream) {
      el.srcObject = stream;
    }
    let retryTimer: number | null = null;
    const tryPlay = () => {
      el.volume = 1;
      el.muted = false;
      const playPromise = el.play();
      if (playPromise) {
        playPromise
          .then(() => {
            playingRef.current?.();
          })
          .catch((err) => {
            const name = err instanceof DOMException || err instanceof Error ? err.name : '';
            if (name === 'NotAllowedError') {
              blockedRef.current?.();
            } else if (name === 'AbortError' && retryTimer === null) {
              retryTimer = window.setTimeout(() => {
                retryTimer = null;
                el.play()
                  .then(() => playingRef.current?.())
                  .catch(() => {});
              }, 150);
            }
          });
      }
    };
    tryPlay();
    const audioTracks = stream.getAudioTracks();
    audioTracks.forEach((t) => t.addEventListener('unmute', tryPlay));
    stream.addEventListener('addtrack', tryPlay);
    return () => {
      if (retryTimer !== null) window.clearTimeout(retryTimer);
      audioTracks.forEach((t) => t.removeEventListener('unmute', tryPlay));
      stream.removeEventListener('addtrack', tryPlay);
    };
  }, [stream, unlockTick]);

  return (
    <audio
      ref={audioRef}
      autoPlay
      playsInline
      onPlaying={() => playingRef.current?.()}
      onCanPlay={(e) => {
        e.currentTarget.volume = 1;
        e.currentTarget.muted = false;
        e.currentTarget
          .play()
          .then(() => playingRef.current?.())
          .catch((err) => {
            const name = err instanceof DOMException || err instanceof Error ? err.name : '';
            if (name === 'NotAllowedError') {
              blockedRef.current?.();
            }
          });
      }}
      onLoadedMetadata={(e) => {
        e.currentTarget.volume = 1;
        e.currentTarget.muted = false;
        e.currentTarget
          .play()
          .then(() => playingRef.current?.())
          .catch((err) => {
            const name = err instanceof DOMException || err instanceof Error ? err.name : '';
            if (name === 'NotAllowedError') {
              blockedRef.current?.();
            }
          });
      }}
    />
  );
};

const RemoteAudioLayer: React.FC<{
  remoteMedia: Record<string, RemotePeerMedia>;
  selfSocketId: string | null;
  selfIdentity?: string | null;
  unlockTick: number;
  onAutoplayBlocked: () => void;
  onAudioPlaying: () => void;
}> = ({ remoteMedia, selfSocketId, selfIdentity, unlockTick, onAutoplayBlocked, onAudioPlaying }) => {
  const entries = Object.entries(remoteMedia).filter(
    ([sid, media]) =>
      sid !== selfSocketId &&
      sid !== selfIdentity &&
      media.audioStream &&
      media.audioStream.getAudioTracks().length > 0
  );
  if (entries.length === 0) return null;
  return (
    <div className="fixed w-0 h-0 opacity-0 pointer-events-none overflow-hidden">
      {entries.map(([sid, media]) => (
        <AudioStream
          key={sid}
          stream={media.audioStream}
          unlockTick={unlockTick}
          onAutoplayBlocked={onAutoplayBlocked}
          onAudioPlaying={onAudioPlaying}
        />
      ))}
    </div>
  );
};

const ClassroomPage: React.FC = () => {
  const {
    role,
    selfUserId,
    sessionToken,
    teacherName,
    studentName,
    activeClass,
    classroomViewMode,
    setClassroomViewMode,
    leaveClassroom,
    endActiveClassroom,
    showToast,
  } = useApp();

  const isTeacher = role === 'teacher';
  const {
    connected,
    roomClassCode,
    selfSocketId,
    participants,
    roster,
    globalChatEnabled,
    messages,
    micAllowed,
    micOn,
    cameraOn,
    handRaised,
    screenSharing,
    localStream,
    localScreenStream,
    remoteMedia,
    toggleMic,
    toggleCamera,
    toggleScreenShare,
    toggleHandRaise,
    setStudentMicPermission,
    muteAllStudents,
    setGlobalChat,
    sendChatMessage,
    unlockRemoteAudio,
  } = useClassroomRealtime({
    token: sessionToken,
    classId: activeClass?.id ?? null,
    role,
    onNotify: showToast,
    onRoomClosed: leaveClassroom,
  });

  const [elapsedSeconds, setElapsedSeconds] = useState(0);
  const [audioUnlockTick, setAudioUnlockTick] = useState(0);
  const [audioAutoplayBlocked, setAudioAutoplayBlocked] = useState(false);
  const [chatText, setChatText] = useState('');
  const [drawerOpen, setDrawerOpen] = useState(() =>
    typeof window !== 'undefined' ? window.innerWidth >= 1024 : true
  );
  const [lightPanelTab, setLightPanelTab] = useState<'access' | 'chat'>('access');
  const [mobileSideOpen, setMobileSideOpen] = useState(false);
  const [darkMobileTab, setDarkMobileTab] = useState<'participants' | 'chat'>('participants');
  const [studentSearch, setStudentSearch] = useState('');
  const [unreadChatCount, setUnreadChatCount] = useState(0);
  const [isDesktopViewport, setIsDesktopViewport] = useState(() =>
    typeof window !== 'undefined' ? window.innerWidth >= 1024 : true
  );
  const chatListRef = useRef<HTMLDivElement | null>(null);
  const prevMsgCountRef = useRef<number>(0);
  const prevRaisedHandIdsRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return;
    const mq = window.matchMedia('(min-width: 1024px)');
    const sync = () => setIsDesktopViewport(mq.matches);
    sync();
    if (typeof mq.addEventListener === 'function') {
      mq.addEventListener('change', sync);
      return () => mq.removeEventListener('change', sync);
    }
    if (typeof mq.addListener === 'function') {
      mq.addListener(sync);
      return () => mq.removeListener(sync);
    }
  }, []);

  useEffect(() => {
    const timer = setInterval(() => setElapsedSeconds((prev) => prev + 1), 1000);
    return () => clearInterval(timer);
  }, []);

  const isChatVisible =
    classroomViewMode === 'dark-grid'
      ? isDesktopViewport || (mobileSideOpen && darkMobileTab === 'chat')
      : drawerOpen && lightPanelTab === 'chat';

  useEffect(() => {
    if (messages.length > prevMsgCountRef.current) {
      const added = messages.length - prevMsgCountRef.current;
      if (!isChatVisible && prevMsgCountRef.current > 0) {
        setUnreadChatCount((c) => c + added);
      }
    }
    prevMsgCountRef.current = messages.length;
  }, [messages.length, isChatVisible]);

  useEffect(() => {
    if (isChatVisible) {
      setUnreadChatCount(0);
    }
  }, [isChatVisible]);

  useEffect(() => {
    const currentRaised = participants.filter((p) => p.handRaised);
    const prevSet = prevRaisedHandIdsRef.current;
    if (isTeacher) {
      const newlyRaised = currentRaised.filter(
        (p) => p.role === 'student' && !prevSet.has(p.socketId)
      );
      if (newlyRaised.length === 1) {
        showToast(`${newlyRaised[0].name} دست خود را بالا برد`);
      } else if (newlyRaised.length > 1) {
        showToast(`${toPersianDigits(newlyRaised.length)} دانش‌آموز دست خود را بالا بردند`);
      }
    }
    prevRaisedHandIdsRef.current = new Set(currentRaised.map((p) => p.socketId));
  }, [participants, isTeacher, showToast]);

  useEffect(() => {
    if (chatListRef.current) {
      chatListRef.current.scrollTop = chatListRef.current.scrollHeight;
    }
  }, [messages, classroomViewMode, lightPanelTab, darkMobileTab, mobileSideOpen, drawerOpen]);

  useEffect(() => {
    if (!audioAutoplayBlocked) return;
    const unlock = () => {
      // Must invoke el.play() / LiveKit startAudio() synchronously inside user gesture stack
      unlockRemoteAudio();
      setAudioUnlockTick((n) => n + 1);
    };
    window.addEventListener('pointerdown', unlock, { once: true });
    window.addEventListener('touchstart', unlock, { once: true });
    window.addEventListener('keydown', unlock, { once: true });
    return () => {
      window.removeEventListener('pointerdown', unlock);
      window.removeEventListener('touchstart', unlock);
      window.removeEventListener('keydown', unlock);
    };
  }, [audioAutoplayBlocked, unlockRemoteAudio]);

  if (!activeClass) return null;

  const handleUnlockRemoteAudio = () => {
    unlockRemoteAudio();
    setAudioAutoplayBlocked(false);
    setAudioUnlockTick((n) => n + 1);
  };

  const handleToggleMic = () => {
    unlockRemoteAudio();
    void toggleMic();
  };

  const handleToggleCamera = () => {
    unlockRemoteAudio();
    void toggleCamera();
  };

  const handleSendChat = (e: React.FormEvent) => {
    e.preventDefault();
    unlockRemoteAudio();
    if (!chatText.trim()) return;
    sendChatMessage(chatText);
    setChatText('');
  };

  const displayClassCode = roomClassCode || activeClass.code;

  const handleCopyInviteCode = () => {
    void copyTextToClipboard(displayClassCode).then((ok) => {
      showToast(ok ? `کد کلاس ${displayClassCode} کپی شد` : `کد کلاس: ${displayClassCode}`);
    });
  };

  const canSendChat = isTeacher || globalChatEnabled;
  const selfName = isTeacher ? teacherName : studentName;
  const activeMicUsers = participants.filter((p) => p.micOn && p.micAllowed);
  const raisedHandUsers = participants.filter((p) => p.handRaised);
  const liveTeacher = participants.find((p) => p.role === 'teacher');
  const liveStudents = participants.filter((p) => p.role === 'student');

  const getParticipantMedia = (
    p: LiveParticipant | undefined
  ): { primaryStream: MediaStream | null; screenStream: MediaStream | null } => {
    if (!p) return { primaryStream: null, screenStream: null };
    if (p.socketId === selfSocketId) {
      return { primaryStream: localStream, screenStream: localScreenStream };
    }
    const media = remoteMedia[p.socketId] || remoteMedia[`${p.role}:${p.userId}`];
    if (!media) return { primaryStream: null, screenStream: null };
    const videos = media.videoEntries || [];
    const isUnmutedLive = (entry: { stream: MediaStream }) =>
      entry.stream.getVideoTracks().some((t) => t.readyState === 'live' && !t.muted);
    const screenEntry = p.screenSharing
      ? videos.find(
          (entry) =>
            entry.id === '__screen__' || (p.screenStreamId && entry.id === p.screenStreamId)
        ) || (videos.length > 1 ? videos[videos.length - 1] : null)
      : null;
    const cameraCandidates = videos.filter(
      (entry) => !screenEntry || entry.trackId !== screenEntry.trackId
    );
    const cameraEntry =
      cameraCandidates.find(isUnmutedLive) || cameraCandidates[0] || null;
    return {
      primaryStream: cameraEntry?.stream ?? null,
      screenStream: screenEntry?.stream ?? null,
    };
  };

  const onlineByUserId = new Map<string, LiveParticipant>();
  for (const p of liveStudents) onlineByUserId.set(p.userId, p);

  const teacherControlList = roster
    .map((r) => {
      const live = onlineByUserId.get(r.id);
      return {
        userId: r.id,
        name: r.name,
        micAllowed: live ? live.micAllowed : r.micAllowed,
        micOn: live ? live.micOn : false,
        handRaised: live ? live.handRaised : false,
        online: Boolean(live),
        avatar: live?.avatar,
      };
    })
    .filter((item) => item.name.includes(studentSearch.trim()))
    .sort((a, b) => Number(b.handRaised) - Number(a.handRaised) || Number(b.online) - Number(a.online));

  const teacherMedia = getParticipantMedia(liveTeacher);
  const teacherStream = teacherMedia.primaryStream;
  const teacherHasVideo = Boolean(
    liveTeacher?.cameraOn &&
      teacherStream &&
      teacherStream.getVideoTracks().some((t) => t.readyState === 'live')
  );

  const isMessageMine = (msg: ChatMessage) =>
    msg.senderUserId
      ? msg.senderUserId === selfUserId
      : msg.senderName === selfName && msg.senderRole === role;

  const screenPresenterStream = isTeacher
    ? localScreenStream
    : liveTeacher?.screenSharing
      ? teacherMedia.screenStream
      : null;

  // VIEW 1: DARK VIDEO GRID & CHAT VIEW
  const darkGridView = (
    <div className="bg-on-secondary-fixed text-inverse-on-surface h-[100dvh] flex flex-col overflow-hidden select-none">
        <header className="h-14 shrink-0 bg-on-primary-fixed/85 backdrop-blur-md px-3 sm:px-6 flex items-center justify-between gap-2 shadow-sm z-20">
          <div className="flex items-center gap-2 sm:gap-3 min-w-0">
            <div className="w-9 h-9 rounded-lg bg-primary-container flex items-center justify-center shrink-0">
              <span className="material-symbols-outlined text-on-primary text-[20px]">video_camera_front</span>
            </div>
            <div className="flex items-center gap-1.5 sm:gap-2 min-w-0">
              <span className="hidden sm:inline text-title-md text-on-primary font-bold shrink-0">کلاس‌یار</span>
              <span className="hidden sm:inline text-secondary-fixed-dim/40">|</span>
              <h1 className="text-label-md sm:text-label-lg text-inverse-on-surface truncate max-w-[115px] sm:max-w-xs">
                {activeClass.title}
              </h1>
              <button
                type="button"
                onClick={handleCopyInviteCode}
                title="کپی کد کلاس"
                className="inline-flex items-center gap-1 px-2 py-1 min-h-[34px] rounded-md bg-on-secondary-fixed-variant/60 hover:bg-on-secondary-fixed-variant text-secondary-fixed text-label-sm tabular-nums shrink-0"
              >
                <span dir="ltr">{displayClassCode}</span>
                <span className="material-symbols-outlined text-[13px]">content_copy</span>
              </button>
            </div>
          </div>

          <div className="flex items-center gap-1.5 sm:gap-2.5 shrink-0">
            <button
              type="button"
              onClick={() => setClassroomViewMode('light-presentation')}
              title="نمای ارائه و کنترل"
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 min-h-[36px] rounded-full bg-on-secondary-fixed-variant/70 hover:bg-primary-container text-inverse-on-surface text-label-sm whitespace-nowrap"
            >
              <span className="material-symbols-outlined text-[16px]">present_to_all</span>
              <span className="hidden sm:inline">نمای ارائه و کنترل</span>
            </button>

            <div className="flex items-center gap-1.5 bg-error/20 text-error-container px-2 sm:px-2.5 py-1 rounded-full shrink-0">
              <span className={`w-2 h-2 rounded-full ${connected ? 'bg-error animate-pulse' : 'bg-outline'}`}></span>
              <span className="text-label-sm">{connected ? 'زنده' : 'اتصال...'}</span>
            </div>

            <div className="hidden md:flex items-center gap-1.5 bg-on-secondary-fixed-variant/50 px-3 py-1 rounded-full text-secondary-fixed-dim">
              <span className="material-symbols-outlined text-[16px]">schedule</span>
              <span className="text-label-md tabular-nums" dir="ltr">
                {formatDurationPersian(elapsedSeconds)}
              </span>
            </div>
          </div>
        </header>

        <div className="flex-1 flex overflow-hidden relative min-h-0">
          <main className="flex-1 flex flex-col p-2.5 sm:p-4 overflow-y-auto dark-scrollbar min-w-0">
            <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-2.5 sm:gap-4 my-auto max-w-6xl mx-auto w-full">
              {/* Teacher Video Card */}
              <div className="sm:col-span-2 relative rounded-xl overflow-hidden bg-on-secondary-fixed-variant/40 border-2 border-tertiary-fixed-dim shadow-lg aspect-video">
                {teacherHasVideo ? (
                  <VideoStream stream={teacherStream} muted={true} />
                ) : (
                  <div className="w-full h-full flex flex-col items-center justify-center gap-2.5 sm:gap-3 bg-on-primary-fixed/85 p-3">
                    <div className="w-16 h-16 sm:w-20 sm:h-20 rounded-full overflow-hidden ring-2 ring-primary-container bg-primary-container text-on-primary flex items-center justify-center text-headline-md font-bold">
                      <AvatarImage
                        src={IMAGES.teacherFeaturedTile}
                        alt={activeClass.teacherName}
                        fallbackText={activeClass.teacherName}
                      />
                    </div>
                    <span className="text-body-sm text-secondary-fixed-dim text-center">
                      {liveTeacher ? 'دوربین مدرس خاموش است' : 'در انتظار اتصال مدرس...'}
                    </span>
                    {liveTeacher?.screenSharing && (
                      <button
                        type="button"
                        onClick={() => setClassroomViewMode('light-presentation')}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 min-h-[38px] rounded-full bg-primary-container text-on-primary text-label-sm"
                      >
                        <span className="material-symbols-outlined text-[15px]">present_to_all</span>
                        <span>مشاهده اشتراک صفحه مدرس</span>
                      </button>
                    )}
                  </div>
                )}

                <div className="absolute top-2.5 left-2.5 sm:top-3 sm:left-3">
                  <span className="bg-primary-container/90 text-on-primary px-2.5 py-1 rounded-full text-label-sm flex items-center gap-1">
                    <span className="material-symbols-outlined text-[14px]">school</span>
                    مدرس
                  </span>
                </div>

                {liveTeacher?.micOn && (
                  <div className="absolute top-2.5 right-2.5 sm:top-3 sm:right-3 bg-tertiary/90 text-on-tertiary px-2.5 py-1 rounded-full flex items-center gap-1.5">
                    <span className="material-symbols-outlined text-[16px] animate-pulse">graphic_eq</span>
                    <span className="text-label-sm">در حال صحبت</span>
                  </div>
                )}

                <div className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-on-secondary-fixed/90 via-on-secondary-fixed/50 to-transparent p-2.5 sm:p-3 pt-8 flex items-center justify-between">
                  <span className="text-label-lg sm:text-title-md text-on-primary truncate">{activeClass.teacherName}</span>
                  <span
                    className={`material-symbols-outlined text-[20px] ${
                      liveTeacher?.micOn ? 'text-tertiary-fixed-dim material-symbols-filled' : 'text-error'
                    }`}
                  >
                    {liveTeacher?.micOn ? 'mic' : 'mic_off'}
                  </span>
                </div>
              </div>

              {/* Connected Student Video Cards */}
              {liveStudents.map((student) => {
                const isSelf = student.socketId === selfSocketId;
                const { primaryStream: stream } = getParticipantMedia(student);
                const hasVideo = Boolean(
                  student.cameraOn &&
                    stream &&
                    stream.getVideoTracks().some((t) => t.readyState === 'live')
                );
                return (
                  <div
                    key={student.socketId}
                    className={`relative rounded-xl overflow-hidden bg-on-secondary-fixed-variant/40 shadow-md aspect-video ${
                      student.handRaised ? 'border-2 border-primary-container' : 'border border-outline-variant/15'
                    }`}
                  >
                    {hasVideo ? (
                      <VideoStream stream={stream} muted={true} />
                    ) : (
                      <div className="w-full h-full flex flex-col items-center justify-center gap-2 bg-on-secondary-fixed-variant/50">
                        <div className="w-12 h-12 sm:w-14 sm:h-14 rounded-full overflow-hidden bg-secondary text-on-primary flex items-center justify-center text-title-md border border-outline-variant/30">
                          <AvatarImage src={student.avatar} alt={student.name} fallbackText={student.name} />
                        </div>
                        <span className="text-label-sm text-secondary-fixed-dim">دوربین خاموش</span>
                      </div>
                    )}

                    {student.handRaised && (
                      <div className="absolute top-2.5 right-2.5 bg-primary-container/90 text-on-primary px-2 py-0.5 rounded-full flex items-center gap-1">
                        <span className="material-symbols-outlined text-[14px]">front_hand</span>
                        <span className="text-label-sm">اجازه صحبت</span>
                      </div>
                    )}

                    <div className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-on-secondary-fixed/90 via-on-secondary-fixed/40 to-transparent p-2.5 pt-6 flex items-center justify-between">
                      <span className="text-label-lg text-on-primary truncate">
                        {isSelf ? `${student.name} (شما)` : student.name}
                      </span>
                      <span
                        className={`material-symbols-outlined text-[18px] ${
                          student.micOn && student.micAllowed
                            ? 'text-tertiary-fixed-dim material-symbols-filled'
                            : 'text-error'
                        }`}
                      >
                        {student.micOn && student.micAllowed ? 'mic' : 'mic_off'}
                      </span>
                    </div>
                  </div>
                );
              })}

              {liveStudents.length === 0 && (
                <div className="rounded-xl border border-dashed border-outline-variant/30 bg-on-secondary-fixed-variant/20 aspect-video flex flex-col items-center justify-center gap-2 p-4 text-center">
                  <span className="material-symbols-outlined text-3xl text-secondary-fixed-dim">group</span>
                  <p className="text-body-sm text-secondary-fixed-dim">
                    هنوز دانش‌آموز دیگری وارد این جلسه نشده است. کد{' '}
                    <span dir="ltr" className="text-inverse-primary font-bold">
                      {displayClassCode}
                    </span>{' '}
                    را به اشتراک بگذارید.
                  </p>
                </div>
              )}
            </div>
          </main>

          {/* Responsive Side Panel: Desktop split view + Mobile/Tablet full-height tabbed drawer */}
          {mobileSideOpen && (
            <div
              className="fixed inset-0 bg-black/50 z-30 lg:hidden"
              onClick={() => setMobileSideOpen(false)}
            />
          )}
          <aside
            className={`${
              mobileSideOpen
                ? 'flex fixed inset-0 sm:inset-auto sm:inset-y-0 sm:left-0 z-40 w-full sm:w-[360px]'
                : 'hidden lg:flex w-[340px] xl:w-[360px]'
            } flex-col shrink-0 bg-on-primary-fixed/98 lg:bg-on-primary-fixed/65 backdrop-blur-md border-r border-outline-variant/15 overflow-hidden`}
          >
            {/* Mobile/Tablet Tab Bar inside side panel */}
            <div className="lg:hidden px-3 py-2.5 bg-on-secondary-fixed-variant/40 border-b border-outline-variant/15 flex items-center justify-between gap-2 shrink-0">
              <div className="flex items-center gap-1.5 bg-on-secondary-fixed/50 p-1 rounded-xl flex-1">
                <button
                  type="button"
                  onClick={() => setDarkMobileTab('participants')}
                  className={`flex-1 min-h-[40px] rounded-lg text-label-md flex items-center justify-center gap-1.5 transition-colors ${
                    darkMobileTab === 'participants'
                      ? 'bg-primary-container text-on-primary'
                      : 'text-secondary-fixed-dim'
                  }`}
                >
                  <span className="material-symbols-outlined text-[18px]">group</span>
                  <span>شرکت‌کنندگان ({toPersianDigits(participants.length)})</span>
                </button>
                <button
                  type="button"
                  onClick={() => setDarkMobileTab('chat')}
                  className={`flex-1 min-h-[40px] rounded-lg text-label-md flex items-center justify-center gap-1.5 transition-colors ${
                    darkMobileTab === 'chat'
                      ? 'bg-primary-container text-on-primary'
                      : 'text-secondary-fixed-dim'
                  }`}
                >
                  <span className="material-symbols-outlined text-[18px]">chat</span>
                  <span>گفتگو ({toPersianDigits(messages.length)})</span>
                </button>
              </div>
              <button
                type="button"
                aria-label="بستن پنل"
                onClick={() => setMobileSideOpen(false)}
                className="min-w-[44px] min-h-[44px] flex items-center justify-center rounded-lg text-secondary-fixed-dim hover:text-on-primary"
              >
                <span className="material-symbols-outlined text-[22px]">close</span>
              </button>
            </div>

            {/* Participants Section */}
            <div
              className={`${
                darkMobileTab === 'participants' ? 'flex' : 'hidden lg:flex'
              } flex-1 flex-col min-h-0 border-b border-outline-variant/15`}
            >
              <div className="hidden lg:flex px-4 py-3 items-center justify-between bg-on-secondary-fixed-variant/30">
                <div className="flex items-center gap-2">
                  <span className="material-symbols-outlined text-inverse-primary text-[20px]">group</span>
                  <h2 className="text-title-md text-on-primary">شرکت‌کنندگان</h2>
                </div>
                <span className="bg-primary-container/30 text-inverse-primary px-2 py-0.5 rounded-full text-label-sm tabular-nums">
                  {toPersianDigits(participants.length)} نفر حاضر
                </span>
              </div>

              <div className="flex-1 overflow-y-auto p-3 space-y-4 dark-scrollbar">
                {isTeacher && (
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={muteAllStudents}
                      className="flex-1 min-h-[40px] px-3 rounded-lg bg-error/20 hover:bg-error/30 text-error-container text-label-sm flex items-center justify-center gap-1.5"
                    >
                      <span className="material-symbols-outlined text-[16px]">mic_off</span>
                      <span>بستن صدای همه</span>
                    </button>
                    <button
                      type="button"
                      onClick={endActiveClassroom}
                      className="min-h-[40px] px-3 rounded-lg bg-error text-on-error text-label-sm flex items-center justify-center gap-1"
                    >
                      <span className="material-symbols-outlined text-[16px]">power_settings_new</span>
                      <span>اتمام کلاس</span>
                    </button>
                  </div>
                )}

                {raisedHandUsers.length > 0 && (
                  <div className="rounded-xl p-2.5 bg-primary-container/20 border border-primary-container/50">
                    <span className="text-label-md text-inverse-primary flex items-center gap-1.5 px-1 mb-2 font-bold">
                      <span className="material-symbols-outlined text-[16px]">front_hand</span>
                      دست‌های بالارفته ({toPersianDigits(raisedHandUsers.length)})
                    </span>
                    <ul className="space-y-1.5">
                      {raisedHandUsers.map((p) => (
                        <li
                          key={`hand-${p.socketId}`}
                          className="flex items-center justify-between px-2.5 py-2 rounded-lg bg-on-primary-fixed/70 gap-2"
                        >
                          <span className="text-label-lg text-on-primary truncate flex items-center gap-1.5">
                            <span className="material-symbols-outlined text-inverse-primary text-[16px]">
                              front_hand
                            </span>
                            <span className="truncate">{p.name}</span>
                          </span>
                          {isTeacher && p.role === 'student' && (
                            <button
                              type="button"
                              onClick={() => setStudentMicPermission(p.userId, !p.micAllowed)}
                              className={`shrink-0 px-2.5 min-h-[32px] rounded text-label-sm flex items-center gap-1 ${
                                p.micAllowed
                                  ? 'bg-tertiary text-on-tertiary'
                                  : 'bg-primary-container text-on-primary'
                              }`}
                            >
                              <span className="material-symbols-outlined text-[14px]">
                                {p.micAllowed ? 'mic' : 'mic_off'}
                              </span>
                              <span>{p.micAllowed ? 'مجاز' : 'اجازه صحبت'}</span>
                            </button>
                          )}
                        </li>
                      ))}
                    </ul>
                  </div>
                )}

                <div>
                  <span className="text-label-md text-tertiary-fixed-dim flex items-center gap-1.5 px-1 mb-2">
                    <span className="w-2 h-2 rounded-full bg-tertiary-fixed-dim"></span>
                    افراد دارای میکروفون فعال ({toPersianDigits(activeMicUsers.length)})
                  </span>
                  {activeMicUsers.length === 0 ? (
                    <p className="text-label-sm text-secondary-fixed-dim/70 px-2">
                      هم‌اکنون میکروفون فعالی روشن نیست.
                    </p>
                  ) : (
                    <ul className="space-y-1.5">
                      {activeMicUsers.map((p) => (
                        <li
                          key={p.socketId}
                          className="flex items-center justify-between px-2.5 py-2 rounded-lg bg-tertiary/15 border border-tertiary-fixed-dim/20"
                        >
                          <span className="text-label-lg text-on-primary truncate">{p.name}</span>
                          <span className="material-symbols-outlined text-tertiary-fixed-dim text-[18px] material-symbols-filled">
                            mic
                          </span>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>

                <div>
                  <span className="text-label-md text-secondary-fixed-dim block px-1 mb-2">
                    فهرست افراد حاضر در کلاس
                  </span>
                  <ul className="space-y-1">
                    {participants.map((p) => (
                      <li
                        key={p.socketId}
                        className={`flex items-center justify-between px-2.5 py-2 rounded-lg gap-2 ${
                          p.handRaised
                            ? 'bg-primary-container/20 border border-primary-container/40'
                            : 'hover:bg-on-secondary-fixed-variant/30'
                        }`}
                      >
                        <span className="text-body-md text-inverse-on-surface truncate flex items-center gap-1.5 min-w-0">
                          {p.handRaised && (
                            <span
                              title="دست بالا"
                              className="material-symbols-outlined text-inverse-primary text-[17px] shrink-0"
                            >
                              front_hand
                            </span>
                          )}
                          <span className="truncate">
                            {p.name}
                            {p.role === 'teacher' ? ' (مدرس)' : ''}
                          </span>
                        </span>
                        <div className="flex items-center gap-1.5 shrink-0">
                          {isTeacher && p.role === 'student' ? (
                            <button
                              type="button"
                              onClick={() => setStudentMicPermission(p.userId, !p.micAllowed)}
                              className={`px-2.5 min-h-[34px] rounded text-label-sm flex items-center gap-1 ${
                                p.micAllowed
                                  ? 'bg-tertiary text-on-tertiary'
                                  : 'bg-on-secondary-fixed-variant text-secondary-fixed-dim'
                              }`}
                            >
                              <span className="material-symbols-outlined text-[14px]">
                                {p.micAllowed ? 'mic' : 'mic_off'}
                              </span>
                              <span>{p.micAllowed ? 'مجاز' : 'مسدود'}</span>
                            </button>
                          ) : (
                            <span
                              className={`material-symbols-outlined text-[18px] ${
                                p.micOn && p.micAllowed ? 'text-tertiary-fixed-dim' : 'text-secondary-fixed-dim/50'
                              }`}
                            >
                              {p.micOn && p.micAllowed ? 'mic' : 'mic_off'}
                            </span>
                          )}
                        </div>
                      </li>
                    ))}
                  </ul>
                </div>
              </div>
            </div>

            {/* Chat Panel */}
            <div
              className={`${
                darkMobileTab === 'chat' ? 'flex flex-1 min-h-0' : 'hidden lg:flex lg:h-[44%] lg:min-h-[240px]'
              } flex-col`}
            >
              <div className="px-4 py-2.5 flex items-center justify-between bg-on-secondary-fixed-variant/30 gap-2">
                <div className="flex items-center gap-2">
                  <span className="material-symbols-outlined text-inverse-primary text-[20px]">chat</span>
                  <h2 className="text-title-md text-on-primary">گفتگوی متنی</h2>
                </div>
                {isTeacher ? (
                  <button
                    type="button"
                    onClick={() => setGlobalChat(!globalChatEnabled)}
                    className={`px-2.5 py-1 rounded-full text-label-sm ${
                      globalChatEnabled
                        ? 'bg-tertiary/25 text-tertiary-fixed-dim'
                        : 'bg-error/25 text-error-container'
                    }`}
                  >
                    {globalChatEnabled ? 'پیام دانش‌آموز: مجاز' : 'پیام دانش‌آموز: بسته'}
                  </button>
                ) : (
                  <span className={`text-label-sm ${globalChatEnabled ? 'text-secondary-fixed-dim' : 'text-error-container'}`}>
                    {globalChatEnabled ? 'عمومی' : 'فقط خواندنی'}
                  </span>
                )}
              </div>

              <div ref={chatListRef} className="flex-1 overflow-y-auto p-3 space-y-3 dark-scrollbar">
                {messages.map((msg) => {
                  const isMine = isMessageMine(msg);
                  return (
                    <div
                      key={msg.id}
                      className={`rounded-xl p-2.5 ${
                        isMine ? 'bg-primary-container/25 border border-primary-container/30' : 'bg-on-secondary-fixed-variant/40'
                      }`}
                    >
                      <div className="flex items-center justify-between mb-1">
                        <span className={`text-label-md ${msg.senderRole === 'teacher' ? 'text-inverse-primary' : 'text-tertiary-fixed-dim'}`}>
                          {isMine ? `${msg.senderName} (شما)` : msg.senderName}
                        </span>
                        <span className="text-label-sm text-secondary-fixed-dim/60 tabular-nums">{msg.time}</span>
                      </div>
                      <p className="text-body-sm text-inverse-on-surface break-words">{msg.text}</p>
                    </div>
                  );
                })}
              </div>

              <form onSubmit={handleSendChat} className="p-3 bg-on-primary-fixed/80 border-t border-outline-variant/15 flex items-center gap-2">
                <input
                  type="text"
                  disabled={!canSendChat}
                  value={chatText}
                  onChange={(e) => setChatText(e.target.value)}
                  placeholder={canSendChat ? 'پیام خود را بنویسید...' : 'ارسال پیام برای دانش‌آموزان غیرفعال است'}
                  className="flex-1 min-h-[42px] bg-on-secondary-fixed-variant/50 border border-outline-variant/20 rounded-lg px-3 py-2 text-body-sm text-on-primary placeholder-secondary-fixed-dim/60 focus:outline-none disabled:opacity-50"
                />
                <button
                  type="submit"
                  aria-label="ارسال پیام"
                  disabled={!canSendChat}
                  className="min-w-[44px] min-h-[44px] rounded-lg bg-primary-container hover:bg-primary text-on-primary flex items-center justify-center shrink-0 disabled:opacity-50"
                >
                  <span className="material-symbols-outlined text-[18px]">send</span>
                </button>
              </form>
            </div>
          </aside>
        </div>

        <footer className="min-h-[72px] py-2 shrink-0 bg-on-primary-fixed/90 backdrop-blur-md px-2.5 sm:px-6 flex items-center justify-center z-20 shadow-lg">
          <div className="flex items-center justify-center flex-wrap gap-2 sm:gap-3.5">
            <button
              type="button"
              onClick={handleToggleMic}
              aria-label="میکروفون"
              className="flex items-center justify-center gap-2 px-3 sm:px-4 min-w-[44px] h-11 rounded-full bg-on-secondary-fixed-variant/70 hover:bg-on-secondary-fixed-variant text-on-primary"
            >
              <span className={`material-symbols-outlined text-[22px] ${micOn && micAllowed ? 'text-tertiary-fixed-dim' : 'text-error'}`}>
                {micOn && micAllowed ? 'mic' : 'mic_off'}
              </span>
              <span className="hidden sm:inline text-label-lg whitespace-nowrap">
                {!isTeacher && !micAllowed ? 'میکروفون (بدون مجوز)' : 'میکروفون'}
              </span>
            </button>

            <button
              type="button"
              onClick={handleToggleCamera}
              aria-label="دوربین"
              className="flex items-center justify-center gap-2 px-3 sm:px-4 min-w-[44px] h-11 rounded-full bg-on-secondary-fixed-variant/70 hover:bg-on-secondary-fixed-variant text-on-primary"
            >
              <span className={`material-symbols-outlined text-[22px] ${cameraOn ? 'text-tertiary-fixed-dim' : 'text-error'}`}>
                {cameraOn ? 'videocam' : 'videocam_off'}
              </span>
              <span className="hidden sm:inline text-label-lg whitespace-nowrap">دوربین</span>
            </button>

            {isTeacher && (
              <button
                type="button"
                onClick={async () => {
                  const started = await toggleScreenShare();
                  if (started) setClassroomViewMode('light-presentation');
                }}
                aria-label="اشتراک‌گذاری صفحه"
                className="flex items-center justify-center gap-2 px-3 sm:px-4 min-w-[44px] h-11 rounded-full bg-on-secondary-fixed-variant/70 hover:bg-primary-container text-on-primary"
              >
                <span className="material-symbols-outlined text-[22px]">screen_share</span>
                <span className="hidden md:inline text-label-lg whitespace-nowrap">اشتراک‌گذاری صفحه</span>
              </button>
            )}

            {!isTeacher && (
              <button
                type="button"
                onClick={toggleHandRaise}
                aria-label="اجازه صحبت"
                className={`flex items-center justify-center gap-2 px-3 sm:px-4 min-w-[44px] h-11 rounded-full ${
                  handRaised ? 'bg-primary-container text-on-primary' : 'bg-on-secondary-fixed-variant/70 text-on-primary'
                }`}
              >
                <span className="material-symbols-outlined text-[22px]">front_hand</span>
                <span className="hidden sm:inline text-label-lg whitespace-nowrap">اجازه صحبت</span>
              </button>
            )}

            <button
              type="button"
              onClick={() => setMobileSideOpen((p) => !p)}
              aria-label="شرکت‌کنندگان و گفتگو"
              className="lg:hidden relative flex items-center justify-center gap-1.5 px-3 min-w-[44px] h-11 rounded-full bg-on-secondary-fixed-variant/70 text-on-primary"
            >
              <span className="material-symbols-outlined text-[22px]">forum</span>
              <span className="text-label-sm tabular-nums">{toPersianDigits(participants.length)}</span>
              {unreadChatCount > 0 && (
                <span className="absolute -top-1 -right-1 min-w-[18px] h-[18px] px-1 rounded-full bg-error text-on-error text-[11px] flex items-center justify-center tabular-nums">
                  {toPersianDigits(unreadChatCount)}
                </span>
              )}
            </button>

            <button
              type="button"
              onClick={leaveClassroom}
              className="flex items-center justify-center gap-1.5 px-3 sm:px-5 h-11 rounded-full bg-error hover:bg-on-error-container text-on-error shadow-md whitespace-nowrap"
            >
              <span className="material-symbols-outlined text-[20px]">call_end</span>
              <span className="text-label-md sm:text-label-lg">
                <span className="sm:hidden">خروج</span>
                <span className="hidden sm:inline">خروج از کلاس</span>
              </span>
            </button>
          </div>
        </footer>
      </div>
  );

  // VIEW 2: LIGHT PRESENTATION + TEACHER ACCESS CONTROL DRAWER
  const lightPresentationView = (
    <div className="bg-background text-on-surface antialiased h-[100dvh] overflow-hidden flex flex-col">
      <header className="bg-surface-container-lowest shadow-sm z-30 shrink-0">
        <div className="flex justify-between items-center w-full px-3 sm:px-6 h-14 sm:h-16 gap-2">
          <div className="flex items-center gap-2 sm:gap-4 min-w-0">
            <div className="flex items-center gap-2 shrink-0">
              <div className="w-8 h-8 sm:w-9 sm:h-9 rounded-xl bg-primary flex items-center justify-center text-on-primary">
                <span className="material-symbols-outlined text-[18px] sm:text-[20px]">school</span>
              </div>
              <span className="text-title-md sm:text-title-lg font-bold text-primary whitespace-nowrap">کلاس‌یار</span>
            </div>
            <div className="flex items-center gap-2 min-w-0">
              <h1 className="hidden sm:block text-title-md text-on-surface truncate max-w-[160px] md:max-w-xs">{activeClass.title}</h1>
              <span className="inline-flex items-center gap-1.5 px-2 sm:px-2.5 py-0.5 rounded-full bg-error-container text-on-error-container text-label-sm sm:text-label-md shrink-0 whitespace-nowrap">
                <span className={`w-2 h-2 rounded-full ${connected ? 'bg-error animate-pulse' : 'bg-outline'}`}></span>
                {connected ? 'زنده' : 'اتصال...'}
              </span>
            </div>
          </div>

          <div className="flex items-center gap-1.5 sm:gap-3 shrink-0">
            <button
              type="button"
              onClick={() => setClassroomViewMode('dark-grid')}
              className="inline-flex items-center gap-1.5 px-2.5 sm:px-3 min-h-[36px] rounded-lg bg-surface-container-low hover:bg-primary-fixed text-on-surface-variant hover:text-on-primary-fixed text-label-sm sm:text-label-md whitespace-nowrap"
            >
              <span className="material-symbols-outlined text-[16px]">grid_view</span>
              <span className="hidden sm:inline">نمای شبکه ویدیو</span>
            </button>

            <span className="hidden md:inline-block text-label-md text-on-surface tabular-nums" dir="ltr">
              {formatDurationPersian(elapsedSeconds)}
            </span>

            <button
              type="button"
              onClick={handleCopyInviteCode}
              title="کپی کد کلاس"
              className="inline-flex items-center gap-1 px-2 sm:px-2.5 min-h-[36px] rounded-lg bg-primary-fixed text-on-primary-fixed text-label-sm sm:text-label-md tabular-nums shrink-0"
            >
              <span dir="ltr">{displayClassCode}</span>
              <span className="material-symbols-outlined text-[15px]">content_copy</span>
            </button>
          </div>
        </div>
      </header>

      <div className="flex-1 flex overflow-hidden relative min-h-0">
        <main className="flex-1 flex flex-col p-2.5 sm:p-4 lg:p-6 overflow-hidden min-w-0">
          <div className="flex-1 flex flex-col lg:grid lg:grid-cols-4 gap-3 lg:gap-4 min-h-0">
            <div className="flex-1 lg:col-span-3 bg-inverse-surface rounded-xl overflow-hidden relative shadow-md flex items-center justify-center border border-outline-variant/20 min-h-[200px]">
              {screenPresenterStream ? (
                <VideoStream
                  stream={screenPresenterStream}
                  muted={true}
                  className="w-full h-full object-contain bg-black"
                />
              ) : liveTeacher?.screenSharing ? (
                <div className="w-full h-full flex flex-col items-center justify-center gap-2.5 text-inverse-on-surface p-6 text-center">
                  <span className="material-symbols-outlined text-4xl text-inverse-primary animate-pulse">screen_share</span>
                  <p className="text-title-md">در حال دریافت تصویر صفحه نمایش مدرس...</p>
                </div>
              ) : (
                <div className="w-full h-full flex flex-col items-center justify-center gap-2.5 sm:gap-3 text-inverse-on-surface p-4 sm:p-6 text-center">
                  <span className="material-symbols-outlined text-4xl sm:text-5xl text-inverse-primary">present_to_all</span>
                  <p className="text-title-md sm:text-title-lg">اشتراک‌گذاری صفحه فعال نیست</p>
                  <p className="text-body-sm text-secondary-fixed-dim max-w-md">
                    {isTeacher
                      ? 'برای اشتراک‌گذاری صفحه نمایش خود، دکمه اشتراک‌گذاری صفحه را بزنید.'
                      : 'در انتظار اشتراک‌گذاری صفحه توسط مدرس...'}
                  </p>
                </div>
              )}

              <div className="absolute bottom-3 right-3 sm:bottom-4 sm:right-4 w-28 sm:w-44 md:w-48 aspect-video rounded-xl overflow-hidden shadow-lg ring-2 ring-primary-container bg-inverse-surface">
                {teacherHasVideo ? (
                  <VideoStream stream={teacherStream} muted={true} />
                ) : (
                  <div className="w-full h-full flex items-center justify-center bg-on-primary-fixed text-on-primary text-title-md sm:text-title-lg font-bold">
                    {activeClass.teacherName.slice(0, 1)}
                  </div>
                )}
                <div className="absolute bottom-1.5 right-1.5 px-1.5 sm:px-2 py-0.5 rounded-md bg-inverse-surface/80 text-inverse-on-surface text-[11px] sm:text-label-sm flex items-center gap-1 max-w-[90%]">
                  <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${liveTeacher?.micOn ? 'bg-tertiary-fixed-dim' : 'bg-error'}`}></span>
                  <span className="truncate">{isTeacher ? 'شما (میزبان)' : activeClass.teacherName}</span>
                </div>
              </div>
            </div>

            {/* Student Cameras Strip: Horizontal filmstrip on Mobile & Tablet, Vertical sidebar on Laptop */}
            {liveStudents.length > 0 && (
              <div className="flex lg:flex-col gap-2.5 overflow-x-auto lg:overflow-x-visible lg:overflow-y-auto custom-scrollbar pb-1 lg:pb-0 lg:pr-1 shrink-0">
                {liveStudents.map((student) => {
                  const isSelf = student.socketId === selfSocketId;
                  const { primaryStream: stream } = getParticipantMedia(student);
                  const hasVideo = Boolean(
                    student.cameraOn &&
                      stream &&
                      stream.getVideoTracks().some((t) => t.readyState === 'live')
                  );
                  return (
                    <div
                      key={student.socketId}
                      className={`w-36 sm:w-44 lg:w-full rounded-xl overflow-hidden relative aspect-video shadow-sm shrink-0 bg-surface-container-low flex flex-col items-center justify-center gap-2 ${
                        student.handRaised
                          ? 'border-2 border-primary-container'
                          : 'border border-outline-variant/40'
                      }`}
                    >
                      {hasVideo ? (
                        <VideoStream stream={stream} muted={true} />
                      ) : (
                        <div className="w-10 h-10 sm:w-12 sm:h-12 rounded-full bg-secondary-container text-on-secondary-fixed flex items-center justify-center text-title-md overflow-hidden">
                          <AvatarImage src={student.avatar} alt={student.name} fallbackText={student.name} />
                        </div>
                      )}
                      {student.handRaised && (
                        <div className="absolute top-1.5 right-1.5 bg-primary-container/95 text-on-primary px-2 py-0.5 rounded-full flex items-center gap-1 shadow-xs">
                          <span className="material-symbols-outlined text-[13px]">front_hand</span>
                          <span className="text-[10px] font-bold">دست بالا</span>
                        </div>
                      )}
                      <div className="absolute bottom-1.5 right-1.5 left-1.5 flex items-center justify-between gap-1">
                        <span className="px-2 py-0.5 rounded-md bg-inverse-surface/75 text-inverse-on-surface text-[11px] sm:text-label-sm truncate">
                          {isSelf ? `${student.name} (شما)` : student.name}
                        </span>
                        <span
                          className={`w-6 h-6 rounded-full flex items-center justify-center shrink-0 ${
                            student.micOn && student.micAllowed ? 'bg-tertiary text-on-tertiary' : 'bg-error text-on-error'
                          }`}
                        >
                          <span className="material-symbols-outlined text-[14px]">
                            {student.micOn && student.micAllowed ? 'mic' : 'mic_off'}
                          </span>
                        </span>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          <div className="mt-2.5 sm:mt-4 flex justify-center shrink-0">
            <div className="bg-inverse-surface text-inverse-on-surface px-2.5 sm:px-4 py-2 rounded-full shadow-lg flex items-center gap-1.5 sm:gap-3 flex-wrap justify-center">
              <button
                type="button"
                title="میکروفون"
                onClick={handleToggleMic}
                className="w-11 h-11 rounded-full bg-surface-dim/20 hover:bg-surface-dim/30 flex items-center justify-center shrink-0"
              >
                <span className={`material-symbols-outlined text-[22px] ${micOn && micAllowed ? 'text-tertiary-fixed-dim' : 'text-error'}`}>
                  {micOn && micAllowed ? 'mic' : 'mic_off'}
                </span>
              </button>
              <button
                type="button"
                title="دوربین"
                onClick={handleToggleCamera}
                className="w-11 h-11 rounded-full bg-surface-dim/20 hover:bg-surface-dim/30 flex items-center justify-center shrink-0"
              >
                <span className={`material-symbols-outlined text-[22px] ${cameraOn ? 'text-tertiary-fixed-dim' : 'text-error'}`}>
                  {cameraOn ? 'videocam' : 'videocam_off'}
                </span>
              </button>
              {isTeacher ? (
                <button
                  type="button"
                  title="اشتراک‌گذاری صفحه"
                  onClick={toggleScreenShare}
                  className={`w-11 h-11 rounded-full flex items-center justify-center shrink-0 ${
                    screenSharing ? 'bg-primary-container text-on-primary' : 'bg-surface-dim/20 hover:bg-surface-dim/30'
                  }`}
                >
                  <span className="material-symbols-outlined text-[22px]">present_to_all</span>
                </button>
              ) : (
                <button
                  type="button"
                  title="اجازه صحبت"
                  onClick={toggleHandRaise}
                  className={`w-11 h-11 rounded-full flex items-center justify-center shrink-0 ${
                    handRaised ? 'bg-primary-container text-on-primary' : 'bg-surface-dim/20 hover:bg-surface-dim/30'
                  }`}
                >
                  <span className="material-symbols-outlined text-[22px]">front_hand</span>
                </button>
              )}
              <button
                type="button"
                onClick={() => {
                  if (drawerOpen && lightPanelTab === 'access') setDrawerOpen(false);
                  else {
                    setLightPanelTab('access');
                    setDrawerOpen(true);
                  }
                }}
                className="h-11 px-3 sm:px-4 rounded-full bg-primary text-on-primary flex items-center gap-1.5 sm:gap-2 text-label-md sm:text-label-lg shrink-0"
              >
                <span className="material-symbols-outlined text-[20px]">group</span>
                <span className="hidden sm:inline">دانش‌آموزان</span>
                <span className="px-1.5 sm:px-2 py-0.5 rounded-full bg-primary-fixed text-on-primary-fixed text-label-sm tabular-nums">
                  {toPersianDigits(participants.length)}
                </span>
              </button>
              <button
                type="button"
                title="گفتگو"
                onClick={() => {
                  if (drawerOpen && lightPanelTab === 'chat') setDrawerOpen(false);
                  else {
                    setLightPanelTab('chat');
                    setDrawerOpen(true);
                  }
                }}
                className="relative w-11 h-11 rounded-full bg-surface-dim/20 hover:bg-surface-dim/30 flex items-center justify-center shrink-0"
              >
                <span className="material-symbols-outlined text-[22px]">chat</span>
                {unreadChatCount > 0 && (
                  <span className="absolute -top-1 -right-1 min-w-[18px] h-[18px] px-1 rounded-full bg-error text-on-error text-[11px] flex items-center justify-center tabular-nums">
                    {toPersianDigits(unreadChatCount)}
                  </span>
                )}
              </button>
              <button
                type="button"
                onClick={leaveClassroom}
                className="h-11 px-3 sm:px-4 rounded-full bg-error hover:bg-error/90 text-on-error flex items-center gap-1.5 text-label-md sm:text-label-lg shrink-0 whitespace-nowrap"
              >
                <span className="material-symbols-outlined text-[20px]">call_end</span>
                <span className="hidden sm:inline">خروج از کلاس</span>
              </button>
            </div>
          </div>
        </main>

        {drawerOpen && (
          <>
            <div
              className="fixed inset-0 bg-black/40 z-30 lg:hidden"
              onClick={() => setDrawerOpen(false)}
            />
            <aside className="fixed lg:static inset-0 sm:inset-auto sm:inset-y-0 sm:left-0 w-full sm:w-[370px] xl:w-[390px] bg-surface-container-lowest border-r border-outline-variant/60 shadow-xl flex flex-col z-40 lg:z-20 shrink-0">
              <div className="px-4 sm:px-5 pt-3.5 pb-3 border-b border-outline-variant/50 space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <div className="min-w-0">
                    <h2 className="text-title-md text-on-surface truncate">
                      {lightPanelTab === 'access'
                        ? isTeacher
                          ? 'پنل کنترل دسترسی معلم'
                          : 'شرکت‌کنندگان و وضعیت کلاس'
                        : 'گفتگوی متنی کلاس'}
                    </h2>
                    <p className="text-body-sm text-on-surface-variant truncate">
                      {lightPanelTab === 'access'
                        ? activeClass.schedule || 'مدیریت لحظه‌ای صدا، تصویر و گفتگو'
                        : globalChatEnabled
                          ? 'ارسال پیام برای همه آزاد است'
                          : 'وضعیت فعلی: فقط خواندنی'}
                    </p>
                  </div>
                  <button
                    type="button"
                    aria-label="بستن پنل"
                    onClick={() => setDrawerOpen(false)}
                    className="min-w-[44px] min-h-[44px] flex items-center justify-center rounded-lg text-on-surface-variant hover:bg-surface-container-low shrink-0"
                  >
                    <span className="material-symbols-outlined text-[20px]">close</span>
                  </button>
                </div>

                <div className="grid grid-cols-2 gap-1.5 p-1 rounded-xl bg-surface-container-low border border-outline-variant/40">
                  <button
                    type="button"
                    onClick={() => setLightPanelTab('access')}
                    className={`min-h-[38px] rounded-lg text-label-md flex items-center justify-center gap-1.5 transition-colors ${
                      lightPanelTab === 'access'
                        ? 'bg-surface-container-lowest text-primary font-bold shadow-xs'
                        : 'text-on-surface-variant hover:text-on-surface'
                    }`}
                  >
                    <span className="material-symbols-outlined text-[17px]">group</span>
                    <span>اعضا ({toPersianDigits(participants.length)})</span>
                    {raisedHandUsers.length > 0 && (
                      <span className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-full bg-primary-container text-on-primary text-[11px] font-bold">
                        <span className="material-symbols-outlined text-[12px]">front_hand</span>
                        <span>{toPersianDigits(raisedHandUsers.length)}</span>
                      </span>
                    )}
                  </button>
                  <button
                    type="button"
                    onClick={() => setLightPanelTab('chat')}
                    className={`min-h-[38px] rounded-lg text-label-md flex items-center justify-center gap-1.5 transition-colors ${
                      lightPanelTab === 'chat'
                        ? 'bg-surface-container-lowest text-primary font-bold shadow-xs'
                        : 'text-on-surface-variant hover:text-on-surface'
                    }`}
                  >
                    <span className="material-symbols-outlined text-[17px]">chat</span>
                    <span>گفتگو ({toPersianDigits(messages.length)})</span>
                  </button>
                </div>
              </div>

            {lightPanelTab === 'access' ? (
              <div className="flex-1 overflow-y-auto custom-scrollbar p-4 sm:p-5 space-y-5">
                <section className="bg-surface-container-low rounded-xl p-3.5 border border-outline-variant/40 grid grid-cols-2 gap-2.5">
                  <button
                    type="button"
                    onClick={handleToggleMic}
                    className={`flex items-center justify-center gap-1.5 min-h-[44px] px-2.5 rounded-lg text-label-md sm:text-label-lg ${
                      micOn && micAllowed ? 'bg-tertiary text-on-tertiary' : 'bg-error text-on-error'
                    }`}
                  >
                    <span className="material-symbols-outlined text-[20px]">
                      {micOn && micAllowed ? 'mic' : 'mic_off'}
                    </span>
                    <span className="truncate">{micOn && micAllowed ? 'میکروفون روشن' : 'میکروفون خاموش'}</span>
                  </button>
                  <button
                    type="button"
                    onClick={handleToggleCamera}
                    className={`flex items-center justify-center gap-1.5 min-h-[44px] px-2.5 rounded-lg text-label-md sm:text-label-lg ${
                      cameraOn ? 'bg-primary text-on-primary' : 'bg-error text-on-error'
                    }`}
                  >
                    <span className="material-symbols-outlined text-[20px]">
                      {cameraOn ? 'videocam' : 'videocam_off'}
                    </span>
                    <span className="truncate">{cameraOn ? 'دوربین روشن' : 'دوربین خاموش'}</span>
                  </button>
                </section>

                {isTeacher && (
                  <section className="bg-surface-container-lowest rounded-xl p-4 border border-outline-variant/60 flex items-center justify-between gap-3">
                    <div>
                      <button
                        type="button"
                        onClick={() => setGlobalChat(!globalChatEnabled)}
                        className="text-label-lg text-on-surface block text-right"
                      >
                        اجازه ارسال پیام برای دانش‌آموزان
                      </button>
                      <span className={`text-body-sm block mt-0.5 ${globalChatEnabled ? 'text-tertiary' : 'text-error'}`}>
                        {globalChatEnabled ? 'وضعیت فعلی: فعال برای همه' : 'وضعیت فعلی: غیرفعال (فقط خواندنی)'}
                      </span>
                    </div>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={globalChatEnabled}
                      onClick={() => setGlobalChat(!globalChatEnabled)}
                      className={`relative inline-flex h-6 w-11 shrink-0 rounded-full border-2 border-transparent transition-colors ${
                        globalChatEnabled ? 'bg-primary' : 'bg-outline'
                      }`}
                    >
                      <span
                        className={`inline-block h-5 w-5 transform rounded-full bg-on-primary shadow transition ${
                          globalChatEnabled ? '-translate-x-5' : 'translate-x-0'
                        }`}
                      />
                    </button>
                  </section>
                )}

                <section
                  className={`rounded-xl p-4 border space-y-2.5 ${
                    raisedHandUsers.length > 0
                      ? 'bg-primary-container/15 border-primary-container/50'
                      : 'bg-surface-container-low border-outline-variant/40'
                  }`}
                >
                  <span className="text-label-lg text-on-surface flex items-center gap-1.5 font-bold">
                    <span className="material-symbols-outlined text-[18px] text-primary">front_hand</span>
                    <span>دست‌های بالارفته ({toPersianDigits(raisedHandUsers.length)})</span>
                  </span>
                  {raisedHandUsers.length === 0 ? (
                    <p className="text-body-sm text-on-surface-variant">
                      هنوز دانش‌آموزی دست خود را بالا نبرده است.
                    </p>
                  ) : (
                    <div className="space-y-2">
                      {raisedHandUsers.map((u) => (
                        <div
                          key={`raised-${u.socketId}`}
                          className="flex items-center justify-between gap-2 px-3 py-2 rounded-lg bg-surface-container-lowest border border-primary-container/30"
                        >
                          <div className="flex items-center gap-1.5 min-w-0">
                            <span className="material-symbols-outlined text-[17px] text-primary shrink-0">
                              front_hand
                            </span>
                            <span className="text-label-md text-on-surface font-medium truncate">
                              {u.name}
                            </span>
                          </div>
                          {isTeacher && u.role === 'student' && (
                            <button
                              type="button"
                              onClick={() => setStudentMicPermission(u.userId, !u.micAllowed)}
                              className={`shrink-0 flex items-center gap-1 px-2.5 min-h-[34px] rounded-lg text-label-sm ${
                                u.micAllowed
                                  ? 'bg-tertiary text-on-tertiary'
                                  : 'bg-primary text-on-primary'
                              }`}
                            >
                              <span className="material-symbols-outlined text-[15px]">
                                {u.micAllowed ? 'mic' : 'mic_off'}
                              </span>
                              <span>{u.micAllowed ? 'مجاز' : 'اجازه میکروفون'}</span>
                            </button>
                          )}
                        </div>
                      ))}
                    </div>
                  )}
                </section>

                <section className="bg-surface-container-low rounded-xl p-4 border border-outline-variant/40 space-y-2">
                  <span className="text-label-lg text-on-surface block">
                    افراد دارای میکروفون فعال ({toPersianDigits(activeMicUsers.length)})
                  </span>
                  {activeMicUsers.length === 0 ? (
                    <p className="text-body-sm text-on-surface-variant">میکروفون فعالی روشن نیست.</p>
                  ) : (
                    activeMicUsers.map((u) => (
                      <div key={u.socketId} className="flex items-center justify-between px-3 py-1.5 rounded-lg bg-surface-container-lowest">
                        <span className="text-label-md text-on-surface">{u.name}</span>
                        <span className="material-symbols-outlined text-[16px] text-tertiary">mic</span>
                      </div>
                    ))
                  )}
                </section>

                <section className="space-y-3">
                  <div className="flex items-center justify-between gap-2">
                    <h3 className="text-title-md text-on-surface">
                      فهرست دانش‌آموزان ({toPersianDigits(teacherControlList.length)})
                    </h3>
                    {isTeacher && (
                      <button
                        type="button"
                        onClick={muteAllStudents}
                        className="text-label-md text-error hover:bg-error-container/40 px-2.5 min-h-[36px] rounded-lg flex items-center gap-1"
                      >
                        <span className="material-symbols-outlined text-[16px]">mic_off</span>
                        <span>بستن صدای همه</span>
                      </button>
                    )}
                  </div>
                  <input
                    type="text"
                    value={studentSearch}
                    onChange={(e) => setStudentSearch(e.target.value)}
                    placeholder="جستجوی نام دانش‌آموز..."
                    className="w-full h-11 px-3 rounded-lg bg-surface-container-low border border-outline-variant/60 text-body-md text-on-surface"
                  />
                  <div className="space-y-2.5">
                    {teacherControlList.map((student) => (
                      <div
                        key={student.userId}
                        className={`flex items-center justify-between p-3 rounded-xl gap-2 ${
                          student.handRaised
                            ? 'bg-primary-container/10 border-2 border-primary-container/60'
                            : 'bg-surface-container-lowest border border-outline-variant/50'
                        }`}
                      >
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5 min-w-0">
                            <p className="text-label-lg text-on-surface truncate">{student.name}</p>
                            {student.handRaised && (
                              <span
                                title="دست بالارفته"
                                className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-full bg-primary-container text-on-primary text-[11px] font-bold shrink-0"
                              >
                                <span className="material-symbols-outlined text-[13px]">front_hand</span>
                                <span>دست بالا</span>
                              </span>
                            )}
                          </div>
                          <span className={`text-label-sm ${student.online ? 'text-tertiary' : 'text-on-surface-variant'}`}>
                            {student.online ? 'حاضر در کلاس' : 'آفلاین'}
                          </span>
                        </div>
                        {isTeacher ? (
                          <button
                            type="button"
                            onClick={() => setStudentMicPermission(student.userId, !student.micAllowed)}
                            className={`shrink-0 flex items-center gap-1.5 px-3 min-h-[38px] rounded-lg text-label-md ${
                              student.micAllowed
                                ? 'bg-tertiary text-on-tertiary'
                                : 'bg-surface-container-low text-on-surface-variant border border-outline-variant'
                            }`}
                          >
                            <span className="material-symbols-outlined text-[16px]">
                              {student.micAllowed ? 'mic' : 'mic_off'}
                            </span>
                            <span>{student.micAllowed ? 'مجاز' : 'اجازه میکروفون'}</span>
                          </button>
                        ) : (
                          <span className={`material-symbols-outlined text-[18px] ${student.micOn && student.micAllowed ? 'text-tertiary' : 'text-on-surface-variant'}`}>
                            {student.micOn && student.micAllowed ? 'mic' : 'mic_off'}
                          </span>
                        )}
                      </div>
                    ))}
                  </div>
                </section>

                {isTeacher && (
                  <section className="pt-2 border-t border-outline-variant/40">
                    <button
                      type="button"
                      onClick={endActiveClassroom}
                      className="w-full min-h-[44px] px-4 rounded-xl bg-error-container hover:bg-error text-on-error-container hover:text-on-error text-label-lg flex items-center justify-center gap-2 transition-colors"
                    >
                      <span className="material-symbols-outlined text-[20px]">power_settings_new</span>
                      <span>پایان دادن کلاس برای همه</span>
                    </button>
                  </section>
                )}
              </div>
            ) : (
              <div className="flex-1 flex flex-col min-h-0">
                <div ref={chatListRef} className="flex-1 overflow-y-auto custom-scrollbar p-4 space-y-3">
                  {messages.map((msg) => {
                    const isMine = isMessageMine(msg);
                    return (
                      <div
                        key={msg.id}
                        className={`p-3 rounded-xl border ${
                          isMine ? 'bg-primary-fixed/40 border-primary/20' : 'bg-surface-container-low border-outline-variant/40'
                        }`}
                      >
                        <div className="flex items-center justify-between mb-1">
                          <span className="text-label-md text-primary font-semibold">
                            {isMine ? `${msg.senderName} (شما)` : msg.senderName}
                          </span>
                          <span className="text-label-sm text-on-surface-variant tabular-nums">{msg.time}</span>
                        </div>
                        <p className="text-body-sm text-on-surface break-words">{msg.text}</p>
                      </div>
                    );
                  })}
                </div>
                <form onSubmit={handleSendChat} className="p-3 sm:p-4 border-t border-outline-variant/50 flex items-center gap-2">
                  <input
                    type="text"
                    disabled={!canSendChat}
                    value={chatText}
                    onChange={(e) => setChatText(e.target.value)}
                    placeholder={canSendChat ? 'پیام خود را بنویسید...' : 'ارسال پیام توسط مدرس بسته شده است'}
                    className="flex-1 h-11 px-3 rounded-lg bg-surface-container-low border border-outline-variant/60 text-body-sm text-on-surface disabled:opacity-50"
                  />
                  <button
                    type="submit"
                    disabled={!canSendChat}
                    aria-label="ارسال پیام"
                    className="min-w-[44px] h-11 rounded-lg bg-primary hover:bg-primary-container text-on-primary flex items-center justify-center shrink-0 disabled:opacity-50"
                  >
                    <span className="material-symbols-outlined text-[18px]">send</span>
                  </button>
                </form>
              </div>
            )}
            </aside>
          </>
        )}
      </div>
    </div>
  );

  return (
    <>
      <RemoteAudioLayer
        remoteMedia={remoteMedia}
        selfSocketId={selfSocketId}
        selfIdentity={role && selfUserId ? `${role}:${selfUserId}` : null}
        unlockTick={audioUnlockTick}
        onAutoplayBlocked={() => setAudioAutoplayBlocked(true)}
        onAudioPlaying={() => setAudioAutoplayBlocked(false)}
      />
      {audioAutoplayBlocked && (
        <div className="fixed top-16 left-1/2 -translate-x-1/2 z-50">
          <button
            type="button"
            onClick={handleUnlockRemoteAudio}
            className="flex items-center gap-2 px-4 py-2.5 rounded-full bg-primary text-on-primary shadow-xl border border-on-primary/20 text-label-lg"
          >
            <span className="material-symbols-outlined text-[20px]">volume_up</span>
            <span>برای شنیدن صدای کلاس کلیک کنید</span>
          </button>
        </div>
      )}
      {classroomViewMode === 'dark-grid' ? darkGridView : lightPresentationView}
    </>
  );
};

// ============================================================================
// 8. ROOT ROUTER & BOOTSTRAP
// ============================================================================
const RouterSwitch: React.FC = () => {
  const { route } = useApp();
  switch (route) {
    case 'home':
      return <HomePage />;
    case 'student-login':
      return <StudentLoginPage />;
    case 'teacher-login':
      return <TeacherLoginPage />;
    case 'teacher-dashboard':
      return <TeacherDashboardPage />;
    case 'teacher-classes':
      return <MyClassesPage />;
    case 'create-class':
      return <CreateClassPage />;
    case 'teacher-students':
      return <ManageStudentsPage />;
    case 'change-password':
      return <ChangePasswordPage />;
    case 'classroom':
      return <ClassroomPage />;
    default:
      return <HomePage />;
  }
};

class AppErrorBoundary extends React.Component<
  { children: React.ReactNode },
  { hasError: boolean }
> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = { hasError: false };
  }

  static getDerivedStateFromError(): { hasError: boolean } {
    return { hasError: true };
  }

  componentDidCatch(error: unknown): void {
    console.error('Kelasyar UI render error:', error);
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="min-h-screen bg-background text-on-surface flex items-center justify-center p-6">
          <div className="max-w-md w-full bg-surface-container-lowest border border-outline-variant/50 rounded-2xl p-6 text-center space-y-4 shadow-md">
            <div className="w-12 h-12 mx-auto rounded-xl bg-error-container text-error flex items-center justify-center">
              <span className="material-symbols-outlined text-[28px]">error</span>
            </div>
            <h1 className="text-headline-sm text-on-surface">خطایی در بارگذاری صفحه رخ داد</h1>
            <p className="text-body-sm text-on-surface-variant">
              لطفاً یک‌بار صفحه را بازنشانی کنید. در صورت تکرار، حافظه موقت مرورگر را پاک نمایید.
            </p>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="px-5 py-2.5 rounded-xl bg-primary text-on-primary text-label-lg hover:bg-primary-container transition-colors"
            >
              بارگذاری مجدد صفحه
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

export default function App() {
  return (
    <AppErrorBoundary>
      <AppProvider>
        <RouterSwitch />
        <GlobalOverlays />
      </AppProvider>
    </AppErrorBoundary>
  );
}

const rootEl = document.getElementById('root');
if (rootEl) {
  createRoot(rootEl).render(<App />);
}
