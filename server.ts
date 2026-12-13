import 'dotenv/config';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import cors from 'cors';
import express, { Router } from 'express';
import { AccessToken } from 'livekit-server-sdk';
import { Server as SocketIOServer, type Socket } from 'socket.io';
import {
  addStudentToClass,
  type AuthenticatedRequest,
  createTeacher,
  createUniqueClass,
  deleteClassById,
  ensureDbReady,
  findClassByCodeAnyStatus,
  findClassById,
  findTeacherById,
  findTeacherByName,
  getChatMessages,
  getClassesForTeacher,
  getDatabaseEngine,
  getInitialTeacherPassword,
  getPasswordStamp,
  getStudentsByClass,
  normalizeDigits,
  regenerateClassCode,
  removeStudentFromClass,
  requireAuth,
  requireTeacherAuth,
  saveChatMessage,
  type SessionPayload,
  setClassGlobalChat,
  setClassStatus,
  setStudentMicPermission,
  signSessionToken,
  updateTeacherPasswordHash,
  verifyActiveSession,
  verifyPassword,
} from './backend/db.ts';

function toPersianDigitsServer(input: string): string {
  const digits = ['۰', '۱', '۲', '۳', '۴', '۵', '۶', '۷', '۸', '۹'];
  return input.replace(/\d/g, (d) => digits[Number(d)] ?? d);
}

function formatIsoDatePersian(isoDate: string): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(isoDate)) return '';
  const dt = new Date(`${isoDate}T12:00:00Z`);
  if (Number.isNaN(dt.getTime())) return isoDate;
  try {
    return new Intl.DateTimeFormat('fa-IR', {
      year: 'numeric',
      month: 'long',
      day: 'numeric',
    }).format(dt);
  } catch {
    return toPersianDigitsServer(isoDate);
  }
}

function buildScheduleSummary(params: {
  weekdays: string[];
  classDate: string;
  startTime: string;
  endTime: string;
  fallbackSchedule?: string;
}): string {
  const parts: string[] = [];
  if (params.weekdays.length > 0) {
    parts.push(params.weekdays.join(' و '));
  }
  if (params.classDate) {
    const formattedDate = formatIsoDatePersian(params.classDate);
    if (formattedDate) parts.push(formattedDate);
  }
  if (params.startTime && params.endTime) {
    parts.push(
      `ساعت ${toPersianDigitsServer(params.startTime)} تا ${toPersianDigitsServer(params.endTime)}`
    );
  } else if (params.startTime) {
    parts.push(`شروع ساعت ${toPersianDigitsServer(params.startTime)}`);
  } else if (params.endTime) {
    parts.push(`پایان ساعت ${toPersianDigitsServer(params.endTime)}`);
  }
  if (parts.length > 0) return parts.join(' • ');
  return params.fallbackSchedule?.trim() || 'برگزاری آنلاین • هم‌اکنون';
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

interface LiveRoomState {
  classId: string;
  title: string;
  code: string;
  teacherId: number;
  teacherName: string;
  globalChatEnabled: boolean;
  participants: Map<string, LiveParticipant>;
}

const liveRooms = new Map<string, LiveRoomState>();

function createRateLimiter({
  windowMs,
  maxRequests,
  keyPrefix,
  message,
}: {
  windowMs: number;
  maxRequests: number;
  keyPrefix: string;
  message: string;
}) {
  const hits = new Map<string, number[]>();
  const cleanup = setInterval(() => {
    const cutoff = Date.now() - windowMs;
    for (const [key, timestamps] of hits.entries()) {
      const fresh = timestamps.filter((t) => t > cutoff);
      if (fresh.length === 0) hits.delete(key);
      else hits.set(key, fresh);
    }
  }, windowMs);
  cleanup.unref();

  return (req: express.Request, res: express.Response, next: express.NextFunction) => {
    const ip = req.ip || req.socket.remoteAddress || 'unknown';
    const key = `${keyPrefix}:${ip}`;
    const now = Date.now();
    const cutoff = now - windowMs;
    const recent = (hits.get(key) || []).filter((t) => t > cutoff);
    if (recent.length >= maxRequests) {
      res.status(429).json({ error: message });
      return;
    }
    recent.push(now);
    hits.set(key, recent);
    next();
  };
}

function formatPersianTimeNow(): string {
  const persianDigits = ['۰', '۱', '۲', '۳', '۴', '۵', '۶', '۷', '۸', '۹'];
  const now = new Date();
  const hh = String(now.getHours()).padStart(2, '0');
  const mm = String(now.getMinutes()).padStart(2, '0');
  return `${hh}:${mm}`.replace(/\d/g, (d) => persianDigits[Number(d)] ?? d);
}

async function getOrCreateRoomState(classId: string): Promise<LiveRoomState | null> {
  const existing = liveRooms.get(classId);
  if (existing) return existing;

  const cls = await findClassById(classId);
  if (!cls || cls.status !== 'active') return null;

  const room: LiveRoomState = {
    classId: cls.id,
    title: cls.title,
    code: cls.code,
    teacherId: cls.teacher_id,
    teacherName: cls.teacher_name,
    globalChatEnabled: Boolean(cls.global_chat_enabled),
    participants: new Map(),
  };
  liveRooms.set(classId, room);
  return room;
}

async function broadcastRoomState(io: SocketIOServer, room: LiveRoomState) {
  const roster = await getStudentsByClass(room.classId);
  io.to(`class:${room.classId}`).emit('room:state', {
    classInfo: {
      id: room.classId,
      title: room.title,
      code: room.code,
      teacherName: room.teacherName,
      globalChatEnabled: room.globalChatEnabled,
    },
    participants: Array.from(room.participants.values()),
    roster: roster.map((s) => ({
      id: s.id,
      name: s.name,
      grade: s.grade,
      micAllowed: s.mic_allowed,
    })),
  });
}

interface IceServerConfig {
  urls: string | string[];
  username?: string;
  credential?: string;
}

const DEFAULT_STUN_LIST =
  'stun:stun.l.google.com:19302,stun:stun1.l.google.com:19302,stun:stun2.l.google.com:19302,stun:stun.cloudflare.com:3478,stun:stun.relay.metered.ca:80';

function getDefaultStunServers(): IceServerConfig[] {
  const stunRaw = process.env.STUN_URLS?.trim() || DEFAULT_STUN_LIST;
  const stunUrls = stunRaw
    .split(',')
    .map((u) => u.trim())
    .filter(Boolean);
  return [{ urls: stunUrls.length > 0 ? stunUrls : ['stun:stun.l.google.com:19302'] }];
}

function isTurnConfigured(): boolean {
  return Boolean(
    process.env.TURN_URLS?.trim() ||
      process.env.TURN_URL?.trim() ||
      (process.env.METERED_DOMAIN?.trim() && process.env.METERED_API_KEY?.trim()) ||
      (process.env.CLOUDFLARE_TURN_TOKEN_ID?.trim() &&
        process.env.CLOUDFLARE_TURN_API_TOKEN?.trim()) ||
      (process.env.TWILIO_ACCOUNT_SID?.trim() && process.env.TWILIO_AUTH_TOKEN?.trim()) ||
      process.env.ICE_SERVERS_JSON?.trim()
  );
}

function getLiveKitConfig(): { url: string; apiKey: string; apiSecret: string } | null {
  const rawUrl = process.env.LIVEKIT_URL?.trim() || '';
  const apiKey = process.env.LIVEKIT_API_KEY?.trim() || '';
  const apiSecret = process.env.LIVEKIT_API_SECRET?.trim() || '';
  if (!rawUrl || !apiKey || !apiSecret) return null;
  let normalizedUrl = rawUrl;
  if (/^https:\/\//i.test(normalizedUrl)) {
    normalizedUrl = normalizedUrl.replace(/^https:\/\//i, 'wss://');
  } else if (/^http:\/\//i.test(normalizedUrl)) {
    normalizedUrl = normalizedUrl.replace(/^http:\/\//i, 'ws://');
  } else if (!/^wss?:\/\//i.test(normalizedUrl)) {
    normalizedUrl = `wss://${normalizedUrl}`;
  }
  return { url: normalizedUrl, apiKey, apiSecret };
}

function isLiveKitConfigured(): boolean {
  return Boolean(getLiveKitConfig());
}

let cachedDynamicIce: { expiresAt: number; servers: IceServerConfig[] } | null = null;

async function resolveDynamicTurnServers(): Promise<IceServerConfig[]> {
  if (cachedDynamicIce && Date.now() < cachedDynamicIce.expiresAt) {
    return cachedDynamicIce.servers;
  }

  // Option C: Metered.ca dynamic TURN REST API
  const meteredDomain = process.env.METERED_DOMAIN?.trim();
  const meteredApiKey = process.env.METERED_API_KEY?.trim();
  if (meteredDomain && meteredApiKey) {
    try {
      const normalizedHost = meteredDomain
        .replace(/^https?:\/\//i, '')
        .replace(/\/.*$/, '');
      const url = `https://${normalizedHost}/api/v1/turn/credentials?apiKey=${encodeURIComponent(meteredApiKey)}`;
      const res = await fetch(url, { signal: AbortSignal.timeout(5000) });
      if (res.ok) {
        const data = (await res.json()) as unknown;
        if (Array.isArray(data) && data.length > 0) {
          const valid = data.filter(
            (item): item is IceServerConfig =>
              Boolean(item && typeof item === 'object' && 'urls' in item)
          );
          if (valid.length > 0) {
            cachedDynamicIce = { expiresAt: Date.now() + 5 * 60 * 1000, servers: valid };
            return valid;
          }
        }
      } else {
        console.error(`Metered TURN HTTP ${res.status}`);
      }
    } catch (err) {
      console.error('Metered TURN fetch failed:', err);
    }
  }

  // Option D: Cloudflare Calls TURN API
  const cfTokenId = process.env.CLOUDFLARE_TURN_TOKEN_ID?.trim();
  const cfApiToken = process.env.CLOUDFLARE_TURN_API_TOKEN?.trim();
  if (cfTokenId && cfApiToken) {
    try {
      const res = await fetch(
        `https://rtc.live.cloudflare.com/v1/turn/keys/${encodeURIComponent(cfTokenId)}/credentials/generate-ice-servers`,
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${cfApiToken}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ ttl: 3600 }),
          signal: AbortSignal.timeout(5000),
        }
      );
      if (res.ok) {
        const data = (await res.json()) as { iceServers?: IceServerConfig | IceServerConfig[] };
        const list = Array.isArray(data.iceServers)
          ? data.iceServers
          : data.iceServers
            ? [data.iceServers]
            : [];
        if (list.length > 0) {
          cachedDynamicIce = { expiresAt: Date.now() + 5 * 60 * 1000, servers: list };
          return list;
        }
      } else {
        console.error(`Cloudflare TURN HTTP ${res.status}`);
      }
    } catch (err) {
      console.error('Cloudflare TURN fetch failed:', err);
    }
  }

  // Option E: Twilio Network Traversal Service (NTS)
  const twilioSid = process.env.TWILIO_ACCOUNT_SID?.trim();
  const twilioAuth = process.env.TWILIO_AUTH_TOKEN?.trim();
  if (twilioSid && twilioAuth) {
    try {
      const basicAuth = Buffer.from(`${twilioSid}:${twilioAuth}`).toString('base64');
      const res = await fetch(
        `https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(twilioSid)}/Tokens.json`,
        {
          method: 'POST',
          headers: {
            Authorization: `Basic ${basicAuth}`,
          },
          signal: AbortSignal.timeout(5000),
        }
      );
      if (res.ok) {
        const data = (await res.json()) as { ice_servers?: Array<Record<string, unknown>> };
        if (Array.isArray(data.ice_servers) && data.ice_servers.length > 0) {
          const mapped: IceServerConfig[] = [];
          for (const item of data.ice_servers) {
            const urls = (item.urls || item.url) as string | string[] | undefined;
            if (!urls) continue;
            mapped.push({
              urls,
              ...(typeof item.username === 'string' ? { username: item.username } : {}),
              ...(typeof item.credential === 'string' ? { credential: item.credential } : {}),
            });
          }
          if (mapped.length > 0) {
            cachedDynamicIce = { expiresAt: Date.now() + 5 * 60 * 1000, servers: mapped };
            return mapped;
          }
        }
      } else {
        console.error(`Twilio TURN HTTP ${res.status}`);
      }
    } catch (err) {
      console.error('Twilio TURN fetch failed:', err);
    }
  }

  return [];
}

async function resolveIceServers(): Promise<{
  iceServers: IceServerConfig[];
  turnConfigured: boolean;
  iceTransportPolicy: 'all' | 'relay';
}> {
  const iceServers: IceServerConfig[] = [...getDefaultStunServers()];
  let hasTurn = false;

  // Option A & B: Static TURN or Coturn time-limited HMAC shared secret
  const rawTurnUrls = process.env.TURN_URLS?.trim() || process.env.TURN_URL?.trim();
  if (rawTurnUrls) {
    const turnUrls = rawTurnUrls
      .split(',')
      .map((u) => u.trim())
      .filter(Boolean);
    if (turnUrls.length > 0) {
      const sharedSecret = process.env.TURN_SHARED_SECRET?.trim();
      if (sharedSecret) {
        const unixExpiry = Math.floor(Date.now() / 1000) + 12 * 3600;
        const username = `${unixExpiry}:kelasyar`;
        const credential = crypto
          .createHmac('sha1', sharedSecret)
          .update(username)
          .digest('base64');
        iceServers.push({ urls: turnUrls, username, credential });
        hasTurn = true;
      } else {
        iceServers.push({
          urls: turnUrls,
          ...(process.env.TURN_USERNAME?.trim()
            ? { username: process.env.TURN_USERNAME.trim() }
            : {}),
          ...(process.env.TURN_CREDENTIAL?.trim()
            ? { credential: process.env.TURN_CREDENTIAL.trim() }
            : {}),
        });
        hasTurn = true;
      }
    }
  }

  // Option C & D: Dynamic TURN provider APIs
  const dynamicServers = await resolveDynamicTurnServers();
  if (dynamicServers.length > 0) {
    iceServers.push(...dynamicServers);
    hasTurn = true;
  }

  // Option E: Custom JSON array of RTCIceServer objects
  const customJson = process.env.ICE_SERVERS_JSON?.trim();
  if (customJson) {
    try {
      const parsed = JSON.parse(customJson) as unknown;
      if (Array.isArray(parsed)) {
        const valid = parsed.filter(
          (item): item is IceServerConfig =>
            Boolean(item && typeof item === 'object' && 'urls' in item)
        );
        if (valid.length > 0) {
          iceServers.push(...valid);
          hasTurn = true;
        }
      }
    } catch {
      console.error('Invalid ICE_SERVERS_JSON environment variable');
    }
  }

  const forceRelay = hasTurn && process.env.TURN_FORCE_RELAY === 'true';
  return {
    iceServers,
    turnConfigured: hasTurn,
    iceTransportPolicy: forceRelay ? 'relay' : 'all',
  };
}

function buildApiRouter(getIo: () => SocketIOServer | null): Router {
  const router = Router();

  const teacherLoginLimiter = createRateLimiter({
    windowMs: 10 * 60 * 1000,
    maxRequests: 15,
    keyPrefix: 'teacher-login',
    message: 'تعداد تلاش‌های ورود بیش از حد مجاز است. لطفاً چند دقیقه دیگر دوباره تلاش کنید.',
  });

  const studentJoinLimiter = createRateLimiter({
    windowMs: 10 * 60 * 1000,
    maxRequests: 25,
    keyPrefix: 'student-join',
    message: 'تعداد تلاش‌های ورود به کلاس بیش از حد مجاز است. لطفاً کمی بعد دوباره تلاش کنید.',
  });

  const passwordChangeLimiter = createRateLimiter({
    windowMs: 10 * 60 * 1000,
    maxRequests: 10,
    keyPrefix: 'change-pass',
    message: 'تعداد درخواست‌های تغییر رمز عبور بیش از حد مجاز است.',
  });

  router.use(async (_req, _res, next) => {
    try {
      await ensureDbReady();
      next();
    } catch (err) {
      next(err);
    }
  });

  router.get('/health', (_req, res) => {
    const livekitConfigured = isLiveKitConfigured();
    res.json({
      status: 'ok',
      database: getDatabaseEngine(),
      turnConfigured: isTurnConfigured(),
      livekitConfigured,
      mediaMode: livekitConfigured ? 'livekit-sfu' : 'mesh-webrtc',
      timestamp: new Date().toISOString(),
    });
  });

  // Teacher Login (First login uses initial password; each teacher has an isolated account & hashed password)
  router.post('/auth/teacher/login', teacherLoginLimiter, async (req, res) => {
    try {
      const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
      const password =
        typeof req.body?.password === 'string' ? normalizeDigits(req.body.password.trim()) : '';

      if (!name || !password) {
        res.status(400).json({ error: 'لطفاً نام معلم و رمز عبور را وارد کنید.' });
        return;
      }
      if (name.length > 80) {
        res.status(400).json({ error: 'نام معلم بیش از حد طولانی است.' });
        return;
      }

      let teacher = await findTeacherByName(name);
      if (!teacher) {
        if (password !== getInitialTeacherPassword()) {
          res.status(401).json({ error: 'نام معلم یا رمز عبور وارد شده صحیح نیست.' });
          return;
        }
        teacher = await createTeacher(name, password, true);
      } else if (!verifyPassword(password, teacher.password_hash)) {
        res.status(401).json({ error: 'نام معلم یا رمز عبور وارد شده صحیح نیست.' });
        return;
      }

      const token = signSessionToken({
        role: 'teacher',
        teacherId: teacher.id,
        teacherName: teacher.name,
        pwStamp: getPasswordStamp(teacher.password_hash),
      });

      res.json({
        token,
        teacher: {
          id: teacher.id,
          name: teacher.name,
          mustChangePassword: teacher.must_change_password,
        },
      });
    } catch (err) {
      console.error('Teacher login error:', err);
      res.status(500).json({ error: 'خطا در ورود مدرس. لطفاً دوباره تلاش کنید.' });
    }
  });

  // Change Teacher Password (only updates authenticated teacher's own hash)
  router.post(
    '/teacher/change-password',
    passwordChangeLimiter,
    requireTeacherAuth,
    async (req: AuthenticatedRequest, res) => {
    try {
      if (!req.session || req.session.role !== 'teacher') {
        res.status(401).json({ error: 'دسترسی غیرمجاز' });
        return;
      }
      const currentPassword =
        typeof req.body?.currentPassword === 'string'
          ? normalizeDigits(req.body.currentPassword.trim())
          : '';
      const newPassword =
        typeof req.body?.newPassword === 'string'
          ? normalizeDigits(req.body.newPassword.trim())
          : '';

      if (!currentPassword || !newPassword) {
        res.status(400).json({ error: 'لطفاً رمز عبور فعلی و رمز عبور جدید را وارد کنید.' });
        return;
      }
      if (newPassword.length < 4 || newPassword.length > 100) {
        res.status(400).json({ error: 'رمز عبور جدید باید بین ۴ تا ۱۰۰ کاراکتر باشد.' });
        return;
      }

      const teacher = await findTeacherById(req.session.teacherId);
      if (!teacher) {
        res.status(404).json({ error: 'حساب مدرس یافت نشد.' });
        return;
      }
      if (!verifyPassword(currentPassword, teacher.password_hash)) {
        res.status(401).json({ error: 'رمز عبور فعلی صحیح نیست.' });
        return;
      }

      const newHash = await updateTeacherPasswordHash(teacher.id, newPassword);
      const refreshedToken = signSessionToken({
        role: 'teacher',
        teacherId: teacher.id,
        teacherName: teacher.name,
        pwStamp: getPasswordStamp(newHash),
      });
      res.json({
        ok: true,
        token: refreshedToken,
        message: 'رمز عبور فقط برای حساب شما با موفقیت تغییر یافت.',
      });
    } catch (err) {
      console.error('Change password error:', err);
      res.status(500).json({ error: 'خطا در تغییر رمز عبور.' });
    }
  });

  router.get('/teacher/classes', requireTeacherAuth, async (req: AuthenticatedRequest, res) => {
    try {
      if (!req.session || req.session.role !== 'teacher') {
        res.status(401).json({ error: 'دسترسی غیرمجاز' });
        return;
      }
      const classes = await getClassesForTeacher(req.session.teacherId);
      res.json({ classes });
    } catch (err) {
      console.error('Get classes error:', err);
      res.status(500).json({ error: 'خطا در دریافت فهرست کلاس‌ها.' });
    }
  });

  router.post('/teacher/classes', requireTeacherAuth, async (req: AuthenticatedRequest, res) => {
    try {
      if (!req.session || req.session.role !== 'teacher') {
        res.status(401).json({ error: 'دسترسی غیرمجاز' });
        return;
      }
      const title = typeof req.body?.title === 'string' ? req.body.title.trim() : '';
      const validWeekdays = new Set([
        'شنبه',
        'یکشنبه',
        'دوشنبه',
        'سه‌شنبه',
        'چهارشنبه',
        'پنج‌شنبه',
        'جمعه',
      ]);
      const rawWeekdays = Array.isArray(req.body?.weekdays)
        ? req.body.weekdays
        : typeof req.body?.weekdays === 'string'
          ? req.body.weekdays.split(/[،,]/)
          : [];
      const weekdays = rawWeekdays
        .map((d: unknown) => (typeof d === 'string' ? d.trim() : ''))
        .filter((d: string) => validWeekdays.has(d));

      const classDate =
        typeof req.body?.classDate === 'string' ? req.body.classDate.trim() : '';
      const startTime =
        typeof req.body?.startTime === 'string' ? req.body.startTime.trim() : '';
      const endTime =
        typeof req.body?.endTime === 'string' ? req.body.endTime.trim() : '';

      if (!title || title.length > 120) {
        res.status(400).json({ error: 'لطفاً نام معتبر برای کلاس وارد کنید.' });
        return;
      }
      if (classDate && !/^\d{4}-\d{2}-\d{2}$/.test(classDate)) {
        res.status(400).json({ error: 'فرمت تاریخ کلاس معتبر نیست.' });
        return;
      }
      const time24Regex = /^([01]\d|2[0-3]):[0-5]\d$/;
      if (startTime && !time24Regex.test(startTime)) {
        res.status(400).json({ error: 'فرمت ساعت شروع کلاس معتبر نیست.' });
        return;
      }
      if (endTime && !time24Regex.test(endTime)) {
        res.status(400).json({ error: 'فرمت ساعت پایان کلاس معتبر نیست.' });
        return;
      }
      if (startTime && endTime && endTime <= startTime) {
        res.status(400).json({ error: 'ساعت پایان کلاس باید بعد از ساعت شروع باشد.' });
        return;
      }

      const fallbackSchedule =
        typeof req.body?.schedule === 'string' ? req.body.schedule.trim() : '';
      const schedule = buildScheduleSummary({
        weekdays,
        classDate,
        startTime,
        endTime,
        fallbackSchedule,
      });

      const created = await createUniqueClass(
        req.session.teacherId,
        req.session.teacherName,
        title,
        schedule,
        {
          weekdays: weekdays.join('، '),
          classDate,
          startTime,
          endTime,
        }
      );
      res.status(201).json({ classSession: { ...created, student_count: 0 } });
    } catch (err) {
      console.error('Create class error:', err);
      res.status(500).json({ error: 'خطا در ساخت کلاس جدید.' });
    }
  });

  router.post(
    '/teacher/classes/:id/regenerate-code',
    requireTeacherAuth,
    async (req: AuthenticatedRequest, res) => {
      try {
        if (!req.session || req.session.role !== 'teacher') {
          res.status(401).json({ error: 'دسترسی غیرمجاز' });
          return;
        }
        const existing = await findClassById(req.params.id);
        if (!existing || existing.teacher_id !== req.session.teacherId) {
          res.status(404).json({ error: 'کلاس یافت نشد یا متعلق به شما نیست.' });
          return;
        }
        if (existing.status !== 'active') {
          res.status(400).json({ error: 'فقط برای کلاس‌های فعال می‌توان کد جدید صادر کرد.' });
          return;
        }
        const updated = await regenerateClassCode(existing.id, req.session.teacherId);
        if (!updated) {
          res.status(404).json({ error: 'کلاس یافت نشد.' });
          return;
        }
        const io = getIo();
        const room = liveRooms.get(updated.id);
        if (room && io) {
          room.code = updated.code;
          await broadcastRoomState(io, room);
        }
        res.json({ classSession: updated });
      } catch (err) {
        console.error('Regenerate code error:', err);
        res.status(500).json({ error: 'خطا در تولید کد جدید.' });
      }
    }
  );

  router.patch('/teacher/classes/:id/status', requireTeacherAuth, async (req: AuthenticatedRequest, res) => {
    try {
      if (!req.session || req.session.role !== 'teacher') {
        res.status(401).json({ error: 'دسترسی غیرمجاز' });
        return;
      }
      const status = req.body?.status === 'ended' ? 'ended' : 'active';
      const updated = await setClassStatus(req.params.id, req.session.teacherId, status);
      if (!updated) {
        res.status(404).json({ error: 'کلاس یافت نشد یا متعلق به شما نیست.' });
        return;
      }
      if (status === 'ended') {
        const io = getIo();
        const room = liveRooms.get(updated.id);
        if (room && io) {
          const channel = `class:${updated.id}`;
          io.to(channel).emit('room:ended', {
            reason: 'این کلاس توسط مدرس به پایان رسید.',
          });
          io.in(channel).disconnectSockets(true);
        }
        liveRooms.delete(updated.id);
      }
      res.json({ classSession: updated });
    } catch (err) {
      console.error('Toggle class status error:', err);
      res.status(500).json({ error: 'خطا در تغییر وضعیت کلاس.' });
    }
  });

  router.delete('/teacher/classes/:id', requireTeacherAuth, async (req: AuthenticatedRequest, res) => {
    try {
      if (!req.session || req.session.role !== 'teacher') {
        res.status(401).json({ error: 'دسترسی غیرمجاز' });
        return;
      }
      const deleted = await deleteClassById(req.params.id, req.session.teacherId);
      if (!deleted) {
        res.status(404).json({ error: 'کلاس یافت نشد یا دسترسی ندارید.' });
        return;
      }
      const io = getIo();
      const room = liveRooms.get(req.params.id);
      if (room && io) {
        const channel = `class:${req.params.id}`;
        io.to(channel).emit('room:ended', {
          reason: 'این کلاس توسط مدرس حذف شد.',
        });
        io.in(channel).disconnectSockets(true);
      }
      liveRooms.delete(req.params.id);
      res.json({ ok: true });
    } catch (err) {
      console.error('Delete class error:', err);
      res.status(500).json({ error: 'خطا در حذف کلاس.' });
    }
  });

  router.get('/teacher/students', requireTeacherAuth, async (req: AuthenticatedRequest, res) => {
    try {
      if (!req.session || req.session.role !== 'teacher') {
        res.status(401).json({ error: 'دسترسی غیرمجاز' });
        return;
      }
      const classes = await getClassesForTeacher(req.session.teacherId);
      const studentsByClass = await Promise.all(
        classes.map(async (cls) => {
          const roster = await getStudentsByClass(cls.id);
          return roster.map((s) => ({ ...s, classTitle: cls.title, classCode: cls.code }));
        })
      );
      res.json({ students: studentsByClass.flat() });
    } catch (err) {
      console.error('List students error:', err);
      res.status(500).json({ error: 'خطا در دریافت فهرست دانش‌آموزان.' });
    }
  });

  router.post('/teacher/classes/:id/students', requireTeacherAuth, async (req: AuthenticatedRequest, res) => {
    try {
      if (!req.session || req.session.role !== 'teacher') {
        res.status(401).json({ error: 'دسترسی غیرمجاز' });
        return;
      }
      const cls = await findClassById(req.params.id);
      if (!cls || cls.teacher_id !== req.session.teacherId) {
        res.status(404).json({ error: 'کلاس یافت نشد.' });
        return;
      }
      const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
      const grade =
        typeof req.body?.grade === 'string' && req.body.grade.trim()
          ? req.body.grade.trim()
          : 'پایه دهم';

      if (!name || name.length > 80) {
        res.status(400).json({ error: 'نام دانش‌آموز معتبر نیست.' });
        return;
      }
      const student = await addStudentToClass(cls.id, name, grade, false);
      const io = getIo();
      const room = liveRooms.get(cls.id);
      if (room && io) {
        await broadcastRoomState(io, room);
      }
      res.status(201).json({ student });
    } catch (err) {
      console.error('Add student error:', err);
      res.status(500).json({ error: 'خطا در افزودن دانش‌آموز.' });
    }
  });

  router.patch(
    '/teacher/classes/:id/students/:studentId/mic',
    requireTeacherAuth,
    async (req: AuthenticatedRequest, res) => {
      try {
        if (!req.session || req.session.role !== 'teacher') {
          res.status(401).json({ error: 'دسترسی غیرمجاز' });
          return;
        }
        const cls = await findClassById(req.params.id);
        if (!cls || cls.teacher_id !== req.session.teacherId) {
          res.status(404).json({ error: 'کلاس یافت نشد.' });
          return;
        }
        const allowed = Boolean(req.body?.allowed);
        await setStudentMicPermission(cls.id, req.params.studentId, allowed);
        const io = getIo();
        const room = liveRooms.get(cls.id);
        if (room && io) {
          for (const [sid, p] of room.participants.entries()) {
            if (p.userId === req.params.studentId && p.role === 'student') {
              p.micAllowed = allowed;
              if (!allowed) p.micOn = false;
              io.to(sid).emit('permission:mic-updated', { allowed });
            }
          }
          await broadcastRoomState(io, room);
        }
        res.json({ ok: true, allowed });
      } catch (err) {
        console.error('Update student mic error:', err);
        res.status(500).json({ error: 'خطا در تغییر مجوز میکروفون.' });
      }
    }
  );

  router.delete(
    '/teacher/classes/:id/students/:studentId',
    requireTeacherAuth,
    async (req: AuthenticatedRequest, res) => {
      try {
        if (!req.session || req.session.role !== 'teacher') {
          res.status(401).json({ error: 'دسترسی غیرمجاز' });
          return;
        }
        const cls = await findClassById(req.params.id);
        if (!cls || cls.teacher_id !== req.session.teacherId) {
          res.status(404).json({ error: 'کلاس یافت نشد.' });
          return;
        }
        await removeStudentFromClass(cls.id, req.params.studentId);
        const io = getIo();
        const room = liveRooms.get(cls.id);
        if (room && io) {
          const channel = `class:${cls.id}`;
          for (const [sid, p] of Array.from(room.participants.entries())) {
            if (p.userId === req.params.studentId && p.role === 'student') {
              io.to(sid).emit('room:kicked', {
                reason: 'دسترسی شما به این کلاس توسط مدرس حذف شد.',
              });
              room.participants.delete(sid);
              io.to(channel).emit('room:peer-left', { socketId: sid });
              io.in(sid).disconnectSockets(true);
            }
          }
          await broadcastRoomState(io, room);
        }
        res.json({ ok: true });
      } catch (err) {
        console.error('Remove student error:', err);
        res.status(500).json({ error: 'خطا در حذف دانش‌آموز.' });
      }
    }
  );

  // Student Join with 6-digit code
  router.post('/auth/student/join', studentJoinLimiter, async (req, res) => {
    try {
      const studentName =
        typeof req.body?.studentName === 'string' ? req.body.studentName.trim() : '';
      const code =
        typeof req.body?.code === 'string' ? normalizeDigits(req.body.code.trim()) : '';
      const preferredStudentId =
        typeof req.body?.studentId === 'string' ? req.body.studentId.trim() : undefined;
      const rawAvatar = typeof req.body?.avatar === 'string' ? req.body.avatar.trim() : '';
      let avatar: string | undefined;
      if (rawAvatar && rawAvatar.length <= 512) {
        if (rawAvatar.startsWith('/') && !rawAvatar.startsWith('//')) {
          avatar = rawAvatar;
        } else {
          try {
            const parsedAvatar = new URL(rawAvatar);
            if (parsedAvatar.protocol === 'https:') {
              avatar = parsedAvatar.toString();
            }
          } catch {
            avatar = undefined;
          }
        }
      }

      if (!studentName || studentName.length > 80) {
        res.status(400).json({ error: 'لطفاً نام و نام خانوادگی معتبر وارد کنید.' });
        return;
      }
      if (!/^\d{6}$/.test(code)) {
        res.status(400).json({ error: 'کد کلاس وارد شده معتبر نیست' });
        return;
      }

      const cls = await findClassByCodeAnyStatus(code);
      if (!cls) {
        res.status(404).json({ error: 'کلاسی با این کد ۶ رقمی یافت نشد' });
        return;
      }
      if (cls.status === 'ended') {
        res.status(403).json({ error: 'این کلاس به پایان رسیده است و امکان ورود وجود ندارد' });
        return;
      }

      const existingRoster = await getStudentsByClass(cls.id);
      const room = liveRooms.get(cls.id);
      const activeOnlineIds = new Set(
        room ? Array.from(room.participants.values()).map((p) => p.userId) : []
      );

      let studentRecord = preferredStudentId
        ? existingRoster.find((s) => s.id === preferredStudentId && s.name === studentName)
        : undefined;

      if (!studentRecord) {
        studentRecord = existingRoster.find(
          (s) => s.name === studentName && !activeOnlineIds.has(s.id)
        );
      }

      if (!studentRecord) {
        studentRecord = await addStudentToClass(cls.id, studentName, 'دانش‌آموز آنلاین', false);
      }

      const token = signSessionToken({
        role: 'student',
        studentId: studentRecord.id,
        studentName: studentRecord.name,
        avatar,
        classId: cls.id,
        classCode: cls.code,
      });

      res.json({
        token,
        classSession: cls,
        student: {
          id: studentRecord.id,
          name: studentRecord.name,
          micAllowed: studentRecord.mic_allowed,
          avatar,
        },
      });
    } catch (err) {
      console.error('Student join error:', err);
      res.status(500).json({ error: 'خطا در اتصال به کلاس آنلاین.' });
    }
  });

  router.get('/webrtc/ice-config', requireAuth, async (_req, res) => {
    const livekitConfigured = isLiveKitConfigured();
    try {
      const result = await resolveIceServers();
      res.json({
        ...result,
        livekitConfigured,
        mediaMode: livekitConfigured ? 'livekit-sfu' : 'mesh-webrtc',
      });
    } catch (err) {
      console.error('ICE config resolution error:', err);
      res.json({
        iceServers: getDefaultStunServers(),
        turnConfigured: false,
        iceTransportPolicy: 'all',
        livekitConfigured,
        mediaMode: livekitConfigured ? 'livekit-sfu' : 'mesh-webrtc',
      });
    }
  });

  router.post('/webrtc/livekit-token', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const lk = getLiveKitConfig();
      if (!lk) {
        res.status(503).json({ error: 'سرور رسانه LiveKit روی سرور تنظیم نشده است.' });
        return;
      }
      const session = req.session;
      if (!session) {
        res.status(401).json({ error: 'دسترسی غیرمجاز' });
        return;
      }
      const classId = typeof req.body?.classId === 'string' ? req.body.classId.trim() : '';
      if (!classId) {
        res.status(400).json({ error: 'شناسه کلاس مشخص نیست.' });
        return;
      }

      const cls = await findClassById(classId);
      if (!cls || cls.status === 'ended') {
        res.status(404).json({ error: 'کلاس فعال یافت نشد.' });
        return;
      }

      let identity = '';
      let participantName = '';
      if (session.role === 'teacher') {
        if (cls.teacher_id !== session.teacherId) {
          res.status(403).json({ error: 'شما مجاز به ورود به این کلاس نیستید.' });
          return;
        }
        identity = `teacher:${session.teacherId}`;
        participantName = session.teacherName;
      } else {
        if (session.classId !== cls.id) {
          res.status(403).json({ error: 'دسترسی شما فقط برای کلاس خودتان مجاز است.' });
          return;
        }
        identity = `student:${session.studentId}`;
        participantName = session.studentName;
      }

      const roomName = `kelasyar-${cls.id}`;
      const at = new AccessToken(lk.apiKey, lk.apiSecret, {
        identity,
        name: participantName,
        ttl: '4h',
      });
      at.addGrant({
        roomJoin: true,
        room: roomName,
        canPublish: true,
        canSubscribe: true,
        canPublishData: false,
      });
      const jwtToken = await at.toJwt();
      res.json({
        url: lk.url,
        token: jwtToken,
        roomName,
        identity,
        iceTransportPolicy: process.env.TURN_FORCE_RELAY === 'true' ? 'relay' : 'all',
      });
    } catch (err) {
      console.error('LiveKit token generation error:', err);
      res.status(500).json({ error: 'خطا در صدور مجوز اتصال صوت و تصویر.' });
    }
  });

  router.use((_req, res) => {
    res.status(404).json({ error: 'مسیر درخواستی یافت نشد.' });
  });

  return router;
}

function attachSocketServer(httpServer: http.Server, allowedOrigins: string[]) {
  const io = new SocketIOServer(httpServer, {
    cors: {
      origin: true,
      methods: ['GET', 'POST'],
      credentials: true,
    },
    allowRequest: (req, callback) => {
      const origin = typeof req.headers.origin === 'string' ? req.headers.origin : undefined;
      const rawHost = req.headers['x-forwarded-host'] || req.headers.host;
      const reqHost = Array.isArray(rawHost) ? rawHost[0] : rawHost;
      callback(null, isOriginAllowed(origin, allowedOrigins, reqHost));
    },
    transports: ['websocket', 'polling'],
    pingInterval: 15000,
    pingTimeout: 25000,
  });

  io.use(async (socket, next) => {
    try {
      const token =
        typeof socket.handshake.auth?.token === 'string' ? socket.handshake.auth.token : undefined;
      const session = await verifyActiveSession(token);
      if (!session) {
        next(new Error('UNAUTHORIZED'));
        return;
      }
      const requestedClassId =
        typeof socket.handshake.auth?.classId === 'string'
          ? socket.handshake.auth.classId
          : undefined;
      if (session.role === 'student' && requestedClassId && requestedClassId !== session.classId) {
        next(new Error('FORBIDDEN_CLASS'));
        return;
      }
      socket.data.session = session;
      next();
    } catch {
      next(new Error('AUTH_ERROR'));
    }
  });

  io.on('connection', async (socket: Socket) => {
    const session = socket.data.session as SessionPayload;
    const requestedClassId =
      typeof socket.handshake.auth?.classId === 'string'
        ? socket.handshake.auth.classId
        : undefined;

    const targetClassId =
      session.role === 'student' ? session.classId : requestedClassId || '';

    if (!targetClassId) {
      socket.emit('room:error', { error: 'شناسه کلاس مشخص نشده است.' });
      socket.disconnect(true);
      return;
    }

    const room = await getOrCreateRoomState(targetClassId);
    if (!room) {
      socket.emit('room:error', { error: 'کلاس فعال یافت نشد یا به پایان رسیده است.' });
      socket.disconnect(true);
      return;
    }

    if (session.role === 'teacher' && room.teacherId !== session.teacherId) {
      socket.emit('room:error', { error: 'شما مجوز ورود به این کلاس را ندارید.' });
      socket.disconnect(true);
      return;
    }

    let initialMicAllowed = session.role === 'teacher';
    if (session.role === 'student') {
      const roster = await getStudentsByClass(room.classId);
      const studentRow = roster.find((r) => r.id === session.studentId);
      if (!studentRow) {
        socket.emit('room:kicked', {
          reason: 'دسترسی شما به این کلاس لغو شده است.',
        });
        socket.disconnect(true);
        return;
      }
      initialMicAllowed = Boolean(studentRow.mic_allowed);
    }

    const participant: LiveParticipant = {
      socketId: socket.id,
      userId: session.role === 'teacher' ? `teacher-${session.teacherId}` : session.studentId,
      name: session.role === 'teacher' ? session.teacherName : session.studentName,
      role: session.role,
      avatar: session.role === 'student' ? session.avatar : undefined,
      micAllowed: initialMicAllowed,
      micOn: false,
      cameraOn: false,
      handRaised: false,
      screenSharing: false,
      screenStreamId: null,
      online: true,
    };

    const roomChannel = `class:${room.classId}`;

    // Evict any stale/duplicate socket for the same userId in this room (e.g. mobile reconnect)
    for (const [existingSid, existingParticipant] of Array.from(room.participants.entries())) {
      if (existingParticipant.userId === participant.userId && existingSid !== socket.id) {
        room.participants.delete(existingSid);
        io.to(roomChannel).emit('room:peer-left', { socketId: existingSid });
        const staleSocket = io.sockets.sockets.get(existingSid);
        if (staleSocket) {
          staleSocket.leave(roomChannel);
          staleSocket.disconnect(true);
        }
      }
    }

    await socket.join(roomChannel);
    room.participants.set(socket.id, participant);

    const history = await getChatMessages(room.classId);
    socket.emit('chat:history', {
      messages: history.map((m) => ({
        id: m.id,
        classId: m.class_id,
        senderName: m.sender_name,
        senderRole: m.sender_role,
        text: m.text,
        time: m.time_label,
      })),
    });

    socket.to(roomChannel).emit('room:peer-joined', {
      socketId: socket.id,
      participant,
    });

    await broadcastRoomState(io, room);

    socket.on(
      'media:update',
      async (payload: {
        micOn?: boolean;
        cameraOn?: boolean;
        handRaised?: boolean;
        screenSharing?: boolean;
        screenStreamId?: string | null;
      }) => {
        const current = room.participants.get(socket.id);
        if (!current) return;

        if (typeof payload?.micOn === 'boolean') {
          if (payload.micOn && !current.micAllowed) {
            current.micOn = false;
            socket.emit('permission:denied', {
              reason: 'شما مجوز فعال‌سازی میکروفون را از مدرس دریافت نکرده‌اید.',
            });
          } else {
            current.micOn = payload.micOn;
          }
        }
        if (typeof payload?.cameraOn === 'boolean') {
          current.cameraOn = payload.cameraOn;
        }
        if (typeof payload?.handRaised === 'boolean') {
          current.handRaised = payload.handRaised;
        }
        if (typeof payload?.screenSharing === 'boolean') {
          if (current.role === 'teacher') {
            current.screenSharing = payload.screenSharing;
            current.screenStreamId = payload.screenSharing
              ? typeof payload.screenStreamId === 'string'
                ? payload.screenStreamId
                : current.screenStreamId ?? null
              : null;
          } else if (payload.screenSharing) {
            socket.emit('permission:denied', {
              reason: 'فقط مدرس مجاز به اشتراک‌گذاری صفحه نمایش است.',
            });
          }
        } else if (payload?.screenStreamId !== undefined && current.role === 'teacher') {
          current.screenStreamId =
            typeof payload.screenStreamId === 'string' ? payload.screenStreamId : null;
        }

        await broadcastRoomState(io, room);
      }
    );

    socket.on(
      'teacher:set-student-mic',
      async (payload: { targetUserId?: string; allowed?: boolean }) => {
        if (session.role !== 'teacher' || room.teacherId !== session.teacherId) {
          socket.emit('permission:denied', {
            reason: 'فقط مدرس کلاس مجاز به تغییر مجوز میکروفون است.',
          });
          return;
        }
        const targetUserId = typeof payload?.targetUserId === 'string' ? payload.targetUserId : '';
        const allowed = Boolean(payload?.allowed);
        if (!targetUserId) return;

        await setStudentMicPermission(room.classId, targetUserId, allowed);

        for (const [sid, p] of room.participants.entries()) {
          if (p.userId === targetUserId && p.role === 'student') {
            p.micAllowed = allowed;
            if (!allowed) p.micOn = false;
            io.to(sid).emit('permission:mic-updated', { allowed });
          }
        }
        await broadcastRoomState(io, room);
      }
    );

    socket.on('teacher:mute-all', async () => {
      if (session.role !== 'teacher' || room.teacherId !== session.teacherId) {
        socket.emit('permission:denied', {
          reason: 'فقط مدرس کلاس مجاز به بستن صدای دانش‌آموزان است.',
        });
        return;
      }

      const roster = await getStudentsByClass(room.classId);
      await Promise.all(roster.map((s) => setStudentMicPermission(room.classId, s.id, false)));

      for (const [sid, p] of room.participants.entries()) {
        if (p.role === 'student') {
          p.micAllowed = false;
          p.micOn = false;
          io.to(sid).emit('permission:mic-updated', { allowed: false });
        }
      }
      await broadcastRoomState(io, room);
    });

    socket.on('teacher:set-global-chat', async (payload: { enabled?: boolean }) => {
      if (session.role !== 'teacher' || room.teacherId !== session.teacherId) {
        socket.emit('permission:denied', {
          reason: 'فقط مدرس کلاس مجاز به تغییر وضعیت گفتگوی متنی است.',
        });
        return;
      }

      const enabled = Boolean(payload?.enabled);
      room.globalChatEnabled = enabled;
      await setClassGlobalChat(room.classId, session.teacherId, enabled);
      await broadcastRoomState(io, room);
    });

    socket.on('chat:send', async (payload: { text?: string }) => {
      const current = room.participants.get(socket.id);
      if (!current) return;

      if (current.role === 'student' && !room.globalChatEnabled) {
        socket.emit('permission:denied', {
          reason: 'ارسال پیام متنی توسط مدرس غیرفعال شده است.',
        });
        return;
      }

      const text = typeof payload?.text === 'string' ? payload.text.trim() : '';
      if (!text || text.length > 1000) return;

      const saved = await saveChatMessage(
        room.classId,
        current.name,
        current.role,
        text,
        formatPersianTimeNow()
      );

      io.to(roomChannel).emit('chat:message', {
        id: saved.id,
        classId: saved.class_id,
        senderUserId: current.userId,
        senderName: saved.sender_name,
        senderRole: saved.sender_role,
        text: saved.text,
        time: saved.time_label,
      });
    });

    socket.on('webrtc:offer', (payload: { toSocketId?: string; sdp?: unknown }) => {
      if (
        !room.participants.has(socket.id) ||
        !payload?.toSocketId ||
        payload.toSocketId === socket.id ||
        !payload.sdp ||
        typeof payload.sdp !== 'object' ||
        !room.participants.has(payload.toSocketId)
      ) {
        return;
      }
      io.to(payload.toSocketId).emit('webrtc:offer', {
        fromSocketId: socket.id,
        sdp: payload.sdp,
      });
    });

    socket.on('webrtc:answer', (payload: { toSocketId?: string; sdp?: unknown }) => {
      if (
        !room.participants.has(socket.id) ||
        !payload?.toSocketId ||
        payload.toSocketId === socket.id ||
        !payload.sdp ||
        typeof payload.sdp !== 'object' ||
        !room.participants.has(payload.toSocketId)
      ) {
        return;
      }
      io.to(payload.toSocketId).emit('webrtc:answer', {
        fromSocketId: socket.id,
        sdp: payload.sdp,
      });
    });

    socket.on('webrtc:ice-candidate', (payload: { toSocketId?: string; candidate?: unknown }) => {
      if (
        !room.participants.has(socket.id) ||
        !payload?.toSocketId ||
        payload.toSocketId === socket.id ||
        !payload.candidate ||
        typeof payload.candidate !== 'object' ||
        !room.participants.has(payload.toSocketId)
      ) {
        return;
      }
      io.to(payload.toSocketId).emit('webrtc:ice-candidate', {
        fromSocketId: socket.id,
        candidate: payload.candidate,
      });
    });

    socket.on('webrtc:reconnect-request', (payload: { toSocketId?: string }) => {
      if (
        !room.participants.has(socket.id) ||
        !payload?.toSocketId ||
        payload.toSocketId === socket.id ||
        !room.participants.has(payload.toSocketId)
      ) {
        return;
      }
      io.to(payload.toSocketId).emit('webrtc:reconnect-request', {
        fromSocketId: socket.id,
      });
    });

    socket.on('disconnect', async () => {
      room.participants.delete(socket.id);
      socket.to(roomChannel).emit('room:peer-left', { socketId: socket.id });
      if (room.participants.size === 0) {
        liveRooms.delete(room.classId);
      } else {
        await broadcastRoomState(io, room);
      }
    });
  });

  return io;
}

function isOriginAllowed(
  origin: string | undefined,
  allowedOrigins: string[],
  requestHost?: string
): boolean {
  if (!origin) return true;
  let normalizedOrigin = origin.replace(/\/$/, '');
  try {
    const parsed = new URL(origin);
    normalizedOrigin = parsed.origin;
    if (requestHost && parsed.host === requestHost) return true;
    if (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1') return true;
  } catch {
    return false;
  }
  if (allowedOrigins.length > 0) {
    return allowedOrigins.includes(normalizedOrigin);
  }
  if (process.env.APP_URL) {
    try {
      if (normalizedOrigin === new URL(process.env.APP_URL).origin) return true;
    } catch {
      if (normalizedOrigin === process.env.APP_URL.replace(/\/$/, '')) return true;
    }
  }
  return false;
}

const PORT = Number(process.env.PORT || 3000);

async function startServer() {
  await ensureDbReady();

  const app = express();
  app.set('trust proxy', 1);

  const rawOrigins = process.env.CORS_ORIGIN?.trim();
  const allowedOrigins = rawOrigins
    ? rawOrigins
        .split(',')
        .map((o) => {
          const trimmed = o.trim().replace(/\/$/, '');
          if (!trimmed) return '';
          try {
            return new URL(trimmed).origin;
          } catch {
            return trimmed;
          }
        })
        .filter(Boolean)
    : [];

  let ioInstance: SocketIOServer | null = null;

  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    next();
  });

  app.use((req, res, next) => {
    const reqHost = req.get('x-forwarded-host') || req.get('host');
    cors({
      origin: (origin, callback) => {
        if (isOriginAllowed(origin, allowedOrigins, reqHost)) {
          callback(null, true);
        } else {
          callback(null, false);
        }
      },
      credentials: true,
    })(req, res, next);
  });

  app.use(express.json({ limit: '1mb' }));
  app.use('/api', buildApiRouter(() => ioInstance));

  const httpServer = http.createServer(app);
  ioInstance = attachSocketServer(httpServer, allowedOrigins);

  if (process.env.STANDALONE_BACKEND !== 'true') {
    if (process.env.NODE_ENV !== 'production') {
      const { createServer: createViteServer } = await import('vite');
      const vite = await createViteServer({
        server: { middlewareMode: true, allowedHosts: true },
        appType: 'spa',
      });
      app.use(vite.middlewares);
    } else {
      const distDir = path.resolve(process.cwd(), 'dist');
      if (fs.existsSync(distDir)) {
        app.use(express.static(distDir));
        app.get('*', (_req, res) => {
          res.sendFile(path.join(distDir, 'index.html'));
        });
      }
    }
  }

  app.use((err: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    console.error('Unhandled server error:', err);
    if (res.headersSent) return;
    res.status(500).json({ error: 'خطای داخلی سرور رخ داد.' });
  });

  httpServer.listen(PORT, '0.0.0.0', () => {
    console.log(`Kelasyar server listening on port ${PORT} (DB: ${getDatabaseEngine()})`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start Kelasyar server:', err);
  process.exit(1);
});
