import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { NextFunction, Request, Response } from 'express';
import { Pool } from 'pg';

const INITIAL_TEACHER_PASSWORD = process.env.INITIAL_TEACHER_PASSWORD?.trim() || '8944';
const SESSION_SECRET =
  process.env.SESSION_SECRET?.trim() || crypto.randomBytes(32).toString('hex');

export function getInitialTeacherPassword(): string {
  return INITIAL_TEACHER_PASSWORD;
}

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

export function verifyPassword(password: string, storedHash: string): boolean {
  const parts = storedHash.split(':');
  if (parts.length !== 2) return false;
  const [salt, expectedHex] = parts;
  const derived = crypto.scryptSync(password, salt, 64);
  const expected = Buffer.from(expectedHex, 'hex');
  if (derived.length !== expected.length) return false;
  return crypto.timingSafeEqual(derived, expected);
}

export function normalizeDigits(input: string): string {
  return input
    .replace(/[\u06F0-\u06F9]/g, (d) => String(d.charCodeAt(0) - 0x06f0))
    .replace(/[\u0660-\u0669]/g, (d) => String(d.charCodeAt(0) - 0x0660));
}

export function getPasswordStamp(passwordHash: string): string {
  return crypto.createHash('sha256').update(passwordHash).digest('base64url').slice(0, 16);
}

export type SessionPayload =
  | {
      role: 'teacher';
      teacherId: number;
      teacherName: string;
      pwStamp: string;
      exp: number;
    }
  | {
      role: 'student';
      studentId: string;
      studentName: string;
      avatar?: string;
      classId: string;
      classCode: string;
      exp: number;
    };

export function signSessionToken(
  payload:
    | Omit<Extract<SessionPayload, { role: 'teacher' }>, 'exp'>
    | Omit<Extract<SessionPayload, { role: 'student' }>, 'exp'>,
  ttlSeconds = 60 * 60 * 12
): string {
  const fullPayload: SessionPayload = {
    ...payload,
    exp: Math.floor(Date.now() / 1000) + ttlSeconds,
  };
  const encoded = Buffer.from(JSON.stringify(fullPayload), 'utf8').toString('base64url');
  const sig = crypto
    .createHmac('sha256', SESSION_SECRET)
    .update(encoded)
    .digest('base64url');
  return `${encoded}.${sig}`;
}

export function verifySessionToken(token: string | undefined): SessionPayload | null {
  if (!token || typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [encoded, sig] = parts;

  const expectedSig = crypto
    .createHmac('sha256', SESSION_SECRET)
    .update(encoded)
    .digest('base64url');

  const sigBuf = Buffer.from(sig);
  const expectedBuf = Buffer.from(expectedSig);
  if (sigBuf.length !== expectedBuf.length) return null;
  if (!crypto.timingSafeEqual(sigBuf, expectedBuf)) return null;

  try {
    const parsed = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8')) as SessionPayload;
    if (!parsed.exp || parsed.exp < Math.floor(Date.now() / 1000)) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export async function verifyActiveSession(token: string | undefined): Promise<SessionPayload | null> {
  const session = verifySessionToken(token);
  if (!session) return null;
  if (session.role === 'teacher') {
    const teacher = await findTeacherById(session.teacherId);
    if (!teacher || getPasswordStamp(teacher.password_hash) !== session.pwStamp) {
      return null;
    }
  }
  return session;
}

export interface AuthenticatedRequest extends Request {
  session?: SessionPayload;
}

function extractBearerToken(req: Request): string | undefined {
  const header = req.headers.authorization;
  if (!header || !header.startsWith('Bearer ')) return undefined;
  return header.slice(7).trim();
}

export async function requireAuth(req: AuthenticatedRequest, res: Response, next: NextFunction) {
  try {
    const session = await verifyActiveSession(extractBearerToken(req));
    if (!session) {
      res.status(401).json({ error: 'نشست کاربری نامعتبر یا منقضی شده است.' });
      return;
    }
    req.session = session;
    next();
  } catch (err) {
    next(err);
  }
}

export async function requireTeacherAuth(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
) {
  try {
    const session = await verifyActiveSession(extractBearerToken(req));
    if (!session || session.role !== 'teacher') {
      res.status(401).json({ error: 'دسترسی فقط برای مدرس احراز هویت شده مجاز است.' });
      return;
    }
    req.session = session;
    next();
  } catch (err) {
    next(err);
  }
}

export interface DbTeacher {
  id: number;
  name: string;
  password_hash: string;
  must_change_password: boolean;
}

export interface DbClass {
  id: string;
  title: string;
  code: string;
  teacher_id: number;
  teacher_name: string;
  status: 'active' | 'ended';
  schedule: string;
  weekdays: string;
  class_date: string;
  start_time: string;
  end_time: string;
  global_chat_enabled: boolean;
  created_at: string;
  student_count?: number;
}

export interface DbStudent {
  id: string;
  class_id: string;
  name: string;
  grade: string;
  mic_allowed: boolean;
  created_at: string;
}

export interface DbChatMessage {
  id: string;
  class_id: string;
  sender_name: string;
  sender_role: 'teacher' | 'student';
  text: string;
  time_label: string;
  created_at: string;
}

const usePostgres = Boolean(
  process.env.DATABASE_URL?.trim() || (process.env.PGHOST?.trim() && process.env.PGUSER?.trim())
);

let pgPool: Pool | null = null;
let sqliteDb: DatabaseSync | null = null;
let initPromise: Promise<void> | null = null;

function resolvePgSsl(): boolean | { rejectUnauthorized: false } {
  if (process.env.PGSSL === 'false') return false;
  if (process.env.PGSSL === 'true') return { rejectUnauthorized: false };
  const url = process.env.DATABASE_URL?.trim();
  if (url) {
    if (url.includes('sslmode=disable')) return false;
    try {
      const host = new URL(url).hostname;
      if (host !== 'localhost' && host !== '127.0.0.1' && !host.endsWith('.railway.internal')) {
        return { rejectUnauthorized: false };
      }
    } catch {
      return false;
    }
  }
  return false;
}

function getPgPool(): Pool {
  if (!pgPool) {
    const connectionString = process.env.DATABASE_URL?.trim();
    pgPool = new Pool(
      connectionString
        ? {
            connectionString,
            ssl: resolvePgSsl(),
            max: 10,
            connectionTimeoutMillis: 15000,
          }
        : {
            host: process.env.PGHOST,
            port: process.env.PGPORT ? Number(process.env.PGPORT) : 5432,
            user: process.env.PGUSER,
            password: process.env.PGPASSWORD,
            database: process.env.PGDATABASE || 'kelasyar',
            ssl: resolvePgSsl(),
            max: 10,
            connectionTimeoutMillis: 15000,
          }
    );
    pgPool.on('error', (err) => {
      console.error('PostgreSQL pool error:', err);
    });
  }
  return pgPool;
}

function getSqliteDb(): DatabaseSync {
  if (!sqliteDb) {
    const customPath = process.env.SQLITE_PATH?.trim();
    const dbPath = customPath
      ? path.resolve(customPath)
      : path.resolve(process.cwd(), 'database', 'kelasyar.db');
    const dbDir = path.dirname(dbPath);
    if (!fs.existsSync(dbDir)) {
      fs.mkdirSync(dbDir, { recursive: true });
    }
    sqliteDb = new DatabaseSync(dbPath);
    sqliteDb.exec('PRAGMA foreign_keys = ON;');
    sqliteDb.exec('PRAGMA journal_mode = WAL;');
  }
  return sqliteDb;
}

export function getDatabaseEngine(): 'postgresql' | 'sqlite' {
  return usePostgres ? 'postgresql' : 'sqlite';
}

export async function ensureDbReady(): Promise<void> {
  if (initPromise) return initPromise;
  initPromise = (async () => {
    if (usePostgres) {
      const schemaPath = path.resolve(process.cwd(), 'database', 'schema.sql');
      const ddl = fs.readFileSync(schemaPath, 'utf8');
      await getPgPool().query(ddl);
      await getPgPool().query(`
        ALTER TABLE classes ADD COLUMN IF NOT EXISTS weekdays TEXT NOT NULL DEFAULT '';
        ALTER TABLE classes ADD COLUMN IF NOT EXISTS class_date TEXT NOT NULL DEFAULT '';
        ALTER TABLE classes ADD COLUMN IF NOT EXISTS start_time TEXT NOT NULL DEFAULT '';
        ALTER TABLE classes ADD COLUMN IF NOT EXISTS end_time TEXT NOT NULL DEFAULT '';
      `);
    } else {
      const db = getSqliteDb();
      db.exec(`
        CREATE TABLE IF NOT EXISTS teachers (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          name TEXT NOT NULL UNIQUE,
          password_hash TEXT NOT NULL,
          must_change_password INTEGER NOT NULL DEFAULT 1,
          created_at TEXT NOT NULL DEFAULT (datetime('now')),
          updated_at TEXT NOT NULL DEFAULT (datetime('now'))
        );

        CREATE TABLE IF NOT EXISTS classes (
          id TEXT PRIMARY KEY,
          title TEXT NOT NULL,
          code TEXT NOT NULL,
          teacher_id INTEGER NOT NULL REFERENCES teachers(id) ON DELETE CASCADE,
          teacher_name TEXT NOT NULL,
          status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'ended')),
          schedule TEXT NOT NULL DEFAULT '',
          weekdays TEXT NOT NULL DEFAULT '',
          class_date TEXT NOT NULL DEFAULT '',
          start_time TEXT NOT NULL DEFAULT '',
          end_time TEXT NOT NULL DEFAULT '',
          global_chat_enabled INTEGER NOT NULL DEFAULT 1,
          created_at TEXT NOT NULL DEFAULT (datetime('now'))
        );

        CREATE UNIQUE INDEX IF NOT EXISTS idx_active_class_code
          ON classes (code)
          WHERE status = 'active';

        CREATE TABLE IF NOT EXISTS class_students (
          id TEXT PRIMARY KEY,
          class_id TEXT NOT NULL REFERENCES classes(id) ON DELETE CASCADE,
          name TEXT NOT NULL,
          grade TEXT NOT NULL DEFAULT 'پایه نهم',
          mic_allowed INTEGER NOT NULL DEFAULT 0,
          created_at TEXT NOT NULL DEFAULT (datetime('now'))
        );

        CREATE INDEX IF NOT EXISTS idx_class_students_class_id
          ON class_students (class_id);

        CREATE TABLE IF NOT EXISTS chat_messages (
          id TEXT PRIMARY KEY,
          class_id TEXT NOT NULL REFERENCES classes(id) ON DELETE CASCADE,
          sender_name TEXT NOT NULL,
          sender_role TEXT NOT NULL CHECK (sender_role IN ('teacher', 'student')),
          text TEXT NOT NULL,
          time_label TEXT NOT NULL,
          created_at TEXT NOT NULL DEFAULT (datetime('now'))
        );

        CREATE INDEX IF NOT EXISTS idx_chat_messages_class_id
          ON chat_messages (class_id, created_at);
      `);

      const existingCols = new Set(
        (db.prepare('PRAGMA table_info(classes)').all() as Array<{ name: string }>).map(
          (c) => c.name
        )
      );
      if (!existingCols.has('weekdays')) {
        db.exec("ALTER TABLE classes ADD COLUMN weekdays TEXT NOT NULL DEFAULT '';");
      }
      if (!existingCols.has('class_date')) {
        db.exec("ALTER TABLE classes ADD COLUMN class_date TEXT NOT NULL DEFAULT '';");
      }
      if (!existingCols.has('start_time')) {
        db.exec("ALTER TABLE classes ADD COLUMN start_time TEXT NOT NULL DEFAULT '';");
      }
      if (!existingCols.has('end_time')) {
        db.exec("ALTER TABLE classes ADD COLUMN end_time TEXT NOT NULL DEFAULT '';");
      }
    }

    await seedInitialDataIfEmpty();
  })();
  return initPromise;
}

async function generateUnusedRandomCode(used: Set<string>): Promise<string> {
  for (let i = 0; i < 30; i++) {
    const candidate = String(crypto.randomInt(100000, 1000000));
    if (!used.has(candidate) && !(await isActiveCodeTaken(candidate))) {
      used.add(candidate);
      return candidate;
    }
  }
  return String(crypto.randomInt(100000, 1000000));
}

async function seedInitialDataIfEmpty(): Promise<void> {
  const existing = await findTeacherByName('دکتر سهراب کیانی');
  if (existing) return;

  const defaultTeacher = await createTeacher('دکتر سهراب کیانی', INITIAL_TEACHER_PASSWORD, true);
  const usedCodes = new Set<string>();
  const todayIso = new Date().toISOString().slice(0, 10);

  const seedSpecs = [
    {
      title: 'ریاضی گسسته - پایه دوازدهم',
      status: 'active' as const,
      weekdays: 'دوشنبه، چهارشنبه',
      classDate: todayIso,
      startTime: '16:00',
      endTime: '17:30',
      schedule: 'دوشنبه و چهارشنبه • ساعت ۱۶:۰۰ تا ۱۷:۳۰',
    },
    {
      title: 'فیزیک مکانیک و حرکت‌شناسی',
      status: 'active' as const,
      weekdays: 'یکشنبه، سه‌شنبه',
      classDate: todayIso,
      startTime: '18:00',
      endTime: '19:30',
      schedule: 'یکشنبه و سه‌شنبه • ساعت ۱۸:۰۰ تا ۱۹:۳۰',
    },
    {
      title: 'مبانی برنامه‌نویسی پایتون',
      status: 'active' as const,
      weekdays: 'چهارشنبه',
      classDate: todayIso,
      startTime: '17:00',
      endTime: '18:30',
      schedule: 'چهارشنبه • ساعت ۱۷:۰۰ تا ۱۸:۳۰',
    },
    {
      title: 'کارگاه تخصصی طراحی رابط کاربری',
      status: 'active' as const,
      weekdays: 'شنبه، دوشنبه',
      classDate: todayIso,
      startTime: '10:00',
      endTime: '11:30',
      schedule: 'شنبه و دوشنبه • ساعت ۱۰:۰۰ تا ۱۱:۳۰',
    },
    {
      title: 'آمادگی آزمون المپیاد ریاضی',
      status: 'ended' as const,
      weekdays: 'پنج‌شنبه',
      classDate: todayIso,
      startTime: '09:00',
      endTime: '11:00',
      schedule: 'پنج‌شنبه • ساعت ۰۹:۰۰ تا ۱۱:۰۰ (پایان‌یافته)',
    },
  ];

  const seedStudents = [
    { id: 'stu-negar', name: 'نگار محمدی', grade: 'پایه یازدهم', micAllowed: true },
    { id: 'stu-amir', name: 'امیرحسین رضایی', grade: 'پایه دوازدهم', micAllowed: false },
    { id: 'stu-sara', name: 'سارا کریمی', grade: 'پایه دهم', micAllowed: true },
    { id: 'stu-parsa', name: 'پارسا شریفی', grade: 'پایه دوازدهم', micAllowed: true },
    { id: 'stu-akbari', name: 'نگار اکبری', grade: 'پایه نهم', micAllowed: false },
    { id: 'stu-kianoosh', name: 'کیانوش فرهادی', grade: 'پایه دوازدهم', micAllowed: true },
  ];

  const seededClasses: DbClass[] = [];
  for (const spec of seedSpecs) {
    const code = await generateUnusedRandomCode(usedCodes);
    const inserted = await insertClassRow({
      id: `cls-${crypto.randomUUID()}`,
      title: spec.title,
      code,
      teacherId: defaultTeacher.id,
      teacherName: defaultTeacher.name,
      status: spec.status,
      schedule: spec.schedule,
      weekdays: spec.weekdays,
      classDate: spec.classDate,
      startTime: spec.startTime,
      endTime: spec.endTime,
    });
    seededClasses.push(inserted);
  }

  for (const cls of seededClasses.slice(0, 4)) {
    for (const s of seedStudents) {
      await addStudentToClass(cls.id, s.name, s.grade, s.micAllowed, `${s.id}-${cls.id}`);
    }
    await saveChatMessage(
      cls.id,
      defaultTeacher.name,
      'teacher',
      'سلام به همگی. فایل تمرین جلسه قبل در پنل بارگذاری شد، لطفاً بررسی کنید.',
      '۱۰:۱۵'
    );
    await saveChatMessage(
      cls.id,
      'نگار محمدی',
      'student',
      'سلام استاد، صدا و تصویر بسیار واضح است.',
      '۱۰:۱۶'
    );
  }
}

function mapSqliteClass(row: Record<string, unknown>): DbClass {
  return {
    id: String(row.id),
    title: String(row.title),
    code: String(row.code),
    teacher_id: Number(row.teacher_id),
    teacher_name: String(row.teacher_name),
    status: row.status === 'ended' ? 'ended' : 'active',
    schedule: String(row.schedule ?? ''),
    weekdays: String(row.weekdays ?? ''),
    class_date: String(row.class_date ?? ''),
    start_time: String(row.start_time ?? ''),
    end_time: String(row.end_time ?? ''),
    global_chat_enabled: Boolean(row.global_chat_enabled),
    created_at: String(row.created_at),
    student_count: row.student_count !== undefined ? Number(row.student_count) : undefined,
  };
}

export function normalizeTeacherName(rawName: string): string {
  return rawName
    .replace(/\u064A/g, '\u06CC')
    .replace(/\u0649/g, '\u06CC')
    .replace(/\u0643/g, '\u06A9')
    .replace(/\s+/g, ' ')
    .trim();
}

export async function findTeacherByName(name: string): Promise<DbTeacher | null> {
  const normalized = normalizeTeacherName(name);
  if (!normalized) return null;
  if (usePostgres) {
    const res = await getPgPool().query(
      'SELECT id, name, password_hash, must_change_password FROM teachers WHERE name = $1 LIMIT 1',
      [normalized]
    );
    return res.rows[0] || null;
  }
  const row = getSqliteDb()
    .prepare('SELECT id, name, password_hash, must_change_password FROM teachers WHERE name = ? LIMIT 1')
    .get(normalized) as Record<string, unknown> | undefined;
  if (!row) return null;
  return {
    id: Number(row.id),
    name: String(row.name),
    password_hash: String(row.password_hash),
    must_change_password: Boolean(row.must_change_password),
  };
}

export async function findTeacherById(id: number): Promise<DbTeacher | null> {
  if (usePostgres) {
    const res = await getPgPool().query(
      'SELECT id, name, password_hash, must_change_password FROM teachers WHERE id = $1 LIMIT 1',
      [id]
    );
    return res.rows[0] || null;
  }
  const row = getSqliteDb()
    .prepare('SELECT id, name, password_hash, must_change_password FROM teachers WHERE id = ? LIMIT 1')
    .get(id) as Record<string, unknown> | undefined;
  if (!row) return null;
  return {
    id: Number(row.id),
    name: String(row.name),
    password_hash: String(row.password_hash),
    must_change_password: Boolean(row.must_change_password),
  };
}

export async function createTeacher(
  name: string,
  plainPassword: string,
  mustChangePassword = true
): Promise<DbTeacher> {
  const normalized = normalizeTeacherName(name);
  const passwordHash = hashPassword(plainPassword);
  if (usePostgres) {
    const res = await getPgPool().query(
      `INSERT INTO teachers (name, password_hash, must_change_password)
       VALUES ($1, $2, $3)
       RETURNING id, name, password_hash, must_change_password`,
      [normalized, passwordHash, mustChangePassword]
    );
    return res.rows[0];
  }
  const info = getSqliteDb()
    .prepare('INSERT INTO teachers (name, password_hash, must_change_password) VALUES (?, ?, ?)')
    .run(normalized, passwordHash, mustChangePassword ? 1 : 0);
  return {
    id: Number(info.lastInsertRowid),
    name: normalized,
    password_hash: passwordHash,
    must_change_password: mustChangePassword,
  };
}

export async function updateTeacherPasswordHash(
  teacherId: number,
  newPlainPassword: string
): Promise<string> {
  const newHash = hashPassword(newPlainPassword);
  if (usePostgres) {
    await getPgPool().query(
      `UPDATE teachers
       SET password_hash = $1, must_change_password = FALSE, updated_at = NOW()
       WHERE id = $2`,
      [newHash, teacherId]
    );
    return newHash;
  }
  getSqliteDb()
    .prepare(
      `UPDATE teachers
       SET password_hash = ?, must_change_password = 0, updated_at = datetime('now')
       WHERE id = ?`
    )
    .run(newHash, teacherId);
  return newHash;
}

async function insertClassRow(params: {
  id: string;
  title: string;
  code: string;
  teacherId: number;
  teacherName: string;
  status: 'active' | 'ended';
  schedule: string;
  weekdays?: string;
  classDate?: string;
  startTime?: string;
  endTime?: string;
}): Promise<DbClass> {
  const weekdays = params.weekdays || '';
  const classDate = params.classDate || '';
  const startTime = params.startTime || '';
  const endTime = params.endTime || '';

  if (usePostgres) {
    const res = await getPgPool().query(
      `INSERT INTO classes (id, title, code, teacher_id, teacher_name, status, schedule, weekdays, class_date, start_time, end_time, global_chat_enabled)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, TRUE)
       RETURNING id, title, code, teacher_id, teacher_name, status, schedule, weekdays, class_date, start_time, end_time, global_chat_enabled, created_at`,
      [
        params.id,
        params.title,
        params.code,
        params.teacherId,
        params.teacherName,
        params.status,
        params.schedule,
        weekdays,
        classDate,
        startTime,
        endTime,
      ]
    );
    return res.rows[0];
  }

  const db = getSqliteDb();
  db.prepare(
    `INSERT INTO classes (id, title, code, teacher_id, teacher_name, status, schedule, weekdays, class_date, start_time, end_time, global_chat_enabled)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)`
  ).run(
    params.id,
    params.title,
    params.code,
    params.teacherId,
    params.teacherName,
    params.status,
    params.schedule,
    weekdays,
    classDate,
    startTime,
    endTime
  );
  const row = db.prepare('SELECT * FROM classes WHERE id = ?').get(params.id) as Record<
    string,
    unknown
  >;
  return mapSqliteClass(row);
}

async function isActiveCodeTaken(code: string): Promise<boolean> {
  if (usePostgres) {
    const res = await getPgPool().query(
      "SELECT 1 FROM classes WHERE code = $1 AND status = 'active' LIMIT 1",
      [code]
    );
    return (res.rowCount ?? 0) > 0;
  }
  const row = getSqliteDb()
    .prepare("SELECT 1 FROM classes WHERE code = ? AND status = 'active' LIMIT 1")
    .get(code);
  return Boolean(row);
}

export async function createUniqueClass(
  teacherId: number,
  teacherName: string,
  title: string,
  schedule: string,
  details?: {
    weekdays?: string;
    classDate?: string;
    startTime?: string;
    endTime?: string;
  }
): Promise<DbClass> {
  for (let attempt = 0; attempt < 25; attempt++) {
    const code = String(crypto.randomInt(100000, 1000000));
    if (await isActiveCodeTaken(code)) continue;

    try {
      return await insertClassRow({
        id: `cls-${crypto.randomUUID()}`,
        title,
        code,
        teacherId,
        teacherName,
        status: 'active',
        schedule,
        weekdays: details?.weekdays,
        classDate: details?.classDate,
        startTime: details?.startTime,
        endTime: details?.endTime,
      });
    } catch (err) {
      if (await isActiveCodeTaken(code)) continue;
      throw err;
    }
  }
  throw new Error('امکان تولید کد یکتا برای کلاس در این لحظه وجود ندارد.');
}

export async function regenerateClassCode(
  classId: string,
  teacherId: number
): Promise<DbClass | null> {
  for (let attempt = 0; attempt < 25; attempt++) {
    const newCode = String(crypto.randomInt(100000, 1000000));
    if (await isActiveCodeTaken(newCode)) continue;
    try {
      if (usePostgres) {
        const res = await getPgPool().query(
          `UPDATE classes SET code = $1 WHERE id = $2 AND teacher_id = $3 RETURNING *`,
          [newCode, classId, teacherId]
        );
        return res.rows[0] || null;
      }
      const db = getSqliteDb();
      const info = db
        .prepare('UPDATE classes SET code = ? WHERE id = ? AND teacher_id = ?')
        .run(newCode, classId, teacherId);
      if (info.changes === 0) return null;
      const row = db
        .prepare('SELECT * FROM classes WHERE id = ? AND teacher_id = ?')
        .get(classId, teacherId) as Record<string, unknown> | undefined;
      return row ? mapSqliteClass(row) : null;
    } catch (err) {
      if (await isActiveCodeTaken(newCode)) continue;
      throw err;
    }
  }
  throw new Error('امکان تولید کد جدید در این لحظه وجود ندارد.');
}

export async function getClassesForTeacher(teacherId: number): Promise<DbClass[]> {
  if (usePostgres) {
    const res = await getPgPool().query(
      `SELECT c.*, COUNT(s.id)::int AS student_count
       FROM classes c
       LEFT JOIN class_students s ON s.class_id = c.id
       WHERE c.teacher_id = $1
       GROUP BY c.id
       ORDER BY c.created_at DESC`,
      [teacherId]
    );
    return res.rows;
  }

  const rows = getSqliteDb()
    .prepare(
      `SELECT c.*, COUNT(s.id) AS student_count
       FROM classes c
       LEFT JOIN class_students s ON s.class_id = c.id
       WHERE c.teacher_id = ?
       GROUP BY c.id
       ORDER BY c.created_at DESC`
    )
    .all(teacherId) as Record<string, unknown>[];
  return rows.map(mapSqliteClass);
}

export async function findClassByCodeAnyStatus(code: string): Promise<DbClass | null> {
  if (usePostgres) {
    const res = await getPgPool().query(
      `SELECT * FROM classes
       WHERE code = $1
       ORDER BY CASE WHEN status = 'active' THEN 0 ELSE 1 END, created_at DESC
       LIMIT 1`,
      [code]
    );
    return res.rows[0] || null;
  }
  const row = getSqliteDb()
    .prepare(
      `SELECT * FROM classes
       WHERE code = ?
       ORDER BY CASE WHEN status = 'active' THEN 0 ELSE 1 END, created_at DESC
       LIMIT 1`
    )
    .get(code) as Record<string, unknown> | undefined;
  return row ? mapSqliteClass(row) : null;
}

export async function findClassById(classId: string): Promise<DbClass | null> {
  if (usePostgres) {
    const res = await getPgPool().query('SELECT * FROM classes WHERE id = $1 LIMIT 1', [classId]);
    return res.rows[0] || null;
  }
  const row = getSqliteDb().prepare('SELECT * FROM classes WHERE id = ? LIMIT 1').get(classId) as
    | Record<string, unknown>
    | undefined;
  return row ? mapSqliteClass(row) : null;
}

export async function setClassStatus(
  classId: string,
  teacherId: number,
  status: 'active' | 'ended'
): Promise<DbClass | null> {
  if (status === 'active') {
    for (let attempt = 0; attempt < 25; attempt++) {
      const freshCode = String(crypto.randomInt(100000, 1000000));
      if (await isActiveCodeTaken(freshCode)) continue;
      try {
        if (usePostgres) {
          const res = await getPgPool().query(
            `UPDATE classes SET status = 'active', code = $1 WHERE id = $2 AND teacher_id = $3 RETURNING *`,
            [freshCode, classId, teacherId]
          );
          return res.rows[0] || null;
        }
        const db = getSqliteDb();
        const info = db
          .prepare("UPDATE classes SET status = 'active', code = ? WHERE id = ? AND teacher_id = ?")
          .run(freshCode, classId, teacherId);
        if (info.changes === 0) return null;
        const row = db
          .prepare('SELECT * FROM classes WHERE id = ? AND teacher_id = ?')
          .get(classId, teacherId) as Record<string, unknown> | undefined;
        return row ? mapSqliteClass(row) : null;
      } catch (err) {
        if (await isActiveCodeTaken(freshCode)) continue;
        throw err;
      }
    }
    throw new Error('امکان تولید کد یکتا برای فعال‌سازی مجدد کلاس وجود ندارد.');
  }

  if (usePostgres) {
    const res = await getPgPool().query(
      `UPDATE classes SET status = $1 WHERE id = $2 AND teacher_id = $3 RETURNING *`,
      [status, classId, teacherId]
    );
    return res.rows[0] || null;
  }
  const db = getSqliteDb();
  const info = db
    .prepare('UPDATE classes SET status = ? WHERE id = ? AND teacher_id = ?')
    .run(status, classId, teacherId);
  if (info.changes === 0) return null;
  const row = db
    .prepare('SELECT * FROM classes WHERE id = ? AND teacher_id = ?')
    .get(classId, teacherId) as Record<string, unknown> | undefined;
  return row ? mapSqliteClass(row) : null;
}

export async function setClassGlobalChat(
  classId: string,
  teacherId: number,
  enabled: boolean
): Promise<void> {
  if (usePostgres) {
    await getPgPool().query(
      'UPDATE classes SET global_chat_enabled = $1 WHERE id = $2 AND teacher_id = $3',
      [enabled, classId, teacherId]
    );
    return;
  }
  getSqliteDb()
    .prepare('UPDATE classes SET global_chat_enabled = ? WHERE id = ? AND teacher_id = ?')
    .run(enabled ? 1 : 0, classId, teacherId);
}

export async function deleteClassById(classId: string, teacherId: number): Promise<boolean> {
  if (usePostgres) {
    const res = await getPgPool().query('DELETE FROM classes WHERE id = $1 AND teacher_id = $2', [
      classId,
      teacherId,
    ]);
    return (res.rowCount ?? 0) > 0;
  }
  const info = getSqliteDb()
    .prepare('DELETE FROM classes WHERE id = ? AND teacher_id = ?')
    .run(classId, teacherId);
  return info.changes > 0;
}

export async function getStudentsByClass(classId: string): Promise<DbStudent[]> {
  if (usePostgres) {
    const res = await getPgPool().query(
      'SELECT * FROM class_students WHERE class_id = $1 ORDER BY created_at DESC',
      [classId]
    );
    return res.rows;
  }
  const rows = getSqliteDb()
    .prepare('SELECT * FROM class_students WHERE class_id = ? ORDER BY created_at DESC')
    .all(classId) as Record<string, unknown>[];
  return rows.map((r) => ({
    id: String(r.id),
    class_id: String(r.class_id),
    name: String(r.name),
    grade: String(r.grade),
    mic_allowed: Boolean(r.mic_allowed),
    created_at: String(r.created_at),
  }));
}

export async function addStudentToClass(
  classId: string,
  name: string,
  grade: string,
  micAllowed = false,
  customId?: string
): Promise<DbStudent> {
  const id = customId || `stu-${crypto.randomUUID()}`;
  if (usePostgres) {
    const res = await getPgPool().query(
      `INSERT INTO class_students (id, class_id, name, grade, mic_allowed)
       VALUES ($1, $2, $3, $4, $5)
       RETURNING *`,
      [id, classId, name, grade, micAllowed]
    );
    return res.rows[0];
  }
  const db = getSqliteDb();
  db.prepare(
    'INSERT OR IGNORE INTO class_students (id, class_id, name, grade, mic_allowed) VALUES (?, ?, ?, ?, ?)'
  ).run(id, classId, name, grade, micAllowed ? 1 : 0);
  const row = db.prepare('SELECT * FROM class_students WHERE id = ?').get(id) as Record<
    string,
    unknown
  >;
  return {
    id: String(row.id),
    class_id: String(row.class_id),
    name: String(row.name),
    grade: String(row.grade),
    mic_allowed: Boolean(row.mic_allowed),
    created_at: String(row.created_at),
  };
}

export async function setStudentMicPermission(
  classId: string,
  studentId: string,
  allowed: boolean
): Promise<void> {
  if (usePostgres) {
    await getPgPool().query(
      'UPDATE class_students SET mic_allowed = $1 WHERE id = $2 AND class_id = $3',
      [allowed, studentId, classId]
    );
    return;
  }
  getSqliteDb()
    .prepare('UPDATE class_students SET mic_allowed = ? WHERE id = ? AND class_id = ?')
    .run(allowed ? 1 : 0, studentId, classId);
}

export async function removeStudentFromClass(classId: string, studentId: string): Promise<void> {
  if (usePostgres) {
    await getPgPool().query('DELETE FROM class_students WHERE id = $1 AND class_id = $2', [
      studentId,
      classId,
    ]);
    return;
  }
  getSqliteDb()
    .prepare('DELETE FROM class_students WHERE id = ? AND class_id = ?')
    .run(studentId, classId);
}

export async function getChatMessages(classId: string): Promise<DbChatMessage[]> {
  if (usePostgres) {
    const res = await getPgPool().query(
      'SELECT * FROM chat_messages WHERE class_id = $1 ORDER BY created_at ASC LIMIT 200',
      [classId]
    );
    return res.rows;
  }
  const rows = getSqliteDb()
    .prepare('SELECT * FROM chat_messages WHERE class_id = ? ORDER BY created_at ASC LIMIT 200')
    .all(classId) as Record<string, unknown>[];
  return rows.map((r) => ({
    id: String(r.id),
    class_id: String(r.class_id),
    sender_name: String(r.sender_name),
    sender_role: r.sender_role === 'teacher' ? 'teacher' : 'student',
    text: String(r.text),
    time_label: String(r.time_label),
    created_at: String(r.created_at),
  }));
}

export async function saveChatMessage(
  classId: string,
  senderName: string,
  senderRole: 'teacher' | 'student',
  text: string,
  timeLabel: string
): Promise<DbChatMessage> {
  const id = `msg-${crypto.randomUUID()}`;
  if (usePostgres) {
    const res = await getPgPool().query(
      `INSERT INTO chat_messages (id, class_id, sender_name, sender_role, text, time_label)
       VALUES ($1, $2, $3, $4, $5, $6)
       RETURNING *`,
      [id, classId, senderName, senderRole, text, timeLabel]
    );
    return res.rows[0];
  }
  const db = getSqliteDb();
  db.prepare(
    'INSERT INTO chat_messages (id, class_id, sender_name, sender_role, text, time_label) VALUES (?, ?, ?, ?, ?, ?)'
  ).run(id, classId, senderName, senderRole, text, timeLabel);
  const row = db.prepare('SELECT * FROM chat_messages WHERE id = ?').get(id) as Record<
    string,
    unknown
  >;
  return {
    id: String(row.id),
    class_id: String(row.class_id),
    sender_name: String(row.sender_name),
    sender_role: row.sender_role === 'teacher' ? 'teacher' : 'student',
    text: String(row.text),
    time_label: String(row.time_label),
    created_at: String(row.created_at),
  };
}
