---
title: Kelasyar
emoji: 🎓
colorFrom: blue
colorTo: indigo
sdk: docker
app_port: 7860
pinned: false
---

# سامانه آموزش مجازی «کلاس‌یار» (Kelasyar)

سامانه واقعی کلاس آنلاین مشابه Skyroom با ارتباط صوتی و تصویری زنده (**WebRTC** + **STUN/TURN**)، گفتگوی متنی لحظه‌ای (**Socket.IO**)، احراز هویت امن معلمان و دانش‌آموزان، و مدیریت مجوزهای کلاس در سمت سرور.

---

## ساختار فشرده پروژه

- `index.html` — فایل HTML اصلی پروژه
- `src/index.css` — فایل CSS واحد (توکن‌های طراحی و استایل‌های Tailwind CSS)
- `src/App.tsx` — فایل JS/TSX واحد فرانت‌اند (رابط کاربری، مدیریت وضعیت، کلاینت WebRTC و Socket.IO)
- `server.ts` — سرور Node.js / Express.js / Socket.IO (REST API، کنترل دسترسی و سیگنالینگ WebRTC)
- `backend/db.ts` — لایه دیتابیس (پشتیبانی از PostgreSQL و SQLite محلی) و امنیت (هش `scrypt` و توکن‌های HMAC-SHA256)
- `database/schema.sql` — اسکیمای پایگاه داده PostgreSQL (شامل ایندکس یکتا برای کدهای ۶ رقمی فعال)
- `.github/workflows/deploy-pages.yml` — گردش‌کار انتشار خودکار فرانت‌اند روی GitHub Pages
- `.env.example` — الگوی متغیرهای محیطی

---

## قابلیت‌های کلیدی و امنیتی

1. **ورود معلم با حساب اختصاصی و رمز اولیه `8944`:** هر معلم حساب جداگانه در دیتابیس دارد؛ تغییر رمز نیازمند تایید رمز فعلی است و تنها رمز همان معلم را تغییر می‌دهد.
2. **ورود دانش‌آموز با کد ۶ رقمی:** بررسی اعتبار کلاس فعال در سرور و محدود کردن دسترسی کاربر فقط به همان کلاس.
3. **ساخت کلاس با کد یکتای ۶ رقمی:** بررسی یکتایی کد بین کلاس‌های فعال در دیتابیس و امکان کپی سریع کد.
4. **اعمال مجوزها در سرور:** مجوز میکروفون هر دانش‌آموز و گزینه «اجازه ارسال پیام برای دانش‌آموزان» مستقیماً در سرور Socket.IO بررسی و اعمال می‌شوند.
5. **محیط زنده کلاس:** نمایش افراد دارای میکروفون فعال، شبکه دوربین کاربران با نام زیر هر کادر، اشتراک‌گذاری صفحه و چت زنده.

---

## نصب و اجرای محلی

```bash
npm install
cp .env.example .env
npm run dev
```

برنامه روی `http://localhost:3000` اجرا می‌شود (اگر متغیرهای PostgreSQL تنظیم نشده باشند، به‌صورت خودکار از SQLite محلی `database/kelasyar.db` استفاده می‌شود).

---

## راه‌اندازی PostgreSQL، استقرار Backend و تنظیم STUN/TURN

۱. اسکیمای `database/schema.sql` را روی دیتابیس PostgreSQL اجرا کرده و متغیرهای `PGHOST`, `PGPORT`, `PGUSER`, `PGPASSWORD`, `PGDATABASE`, `PGSSL` را در سرور تنظیم کنید.
۲. سرور Backend را با دستور زیر روی میزبان Node.js (Render / Railway / Fly.io / VPS با HTTPS و WSS) اجرا کنید:
   ```bash
   npm run start:backend
   ```
۳. متغیرهای امنیتی و WebRTC را در `.env` سرور تنظیم کنید:
   - `SESSION_SECRET` (یک کلید تصادفی امن)
   - `CORS_ORIGIN` (آدرس دامنه فرانت‌اند روی GitHub Pages)
   - `STUN_URLS`, `TURN_URL`, `TURN_USERNAME`, `TURN_CREDENTIAL`

---

## انتشار Frontend روی GitHub Pages

در تنظیمات مخزن GitHub (`Settings > Secrets and variables > Actions > Variables`) مقادیر `VITE_API_URL` و `VITE_SOCKET_URL` را با آدرس سرور Backend خود ثبت کرده و منبع Pages را روی **GitHub Actions** قرار دهید. با هر Push روی `main`، فایل `.github/workflows/deploy-pages.yml` خروجی `dist/` را ساخته و منتشر می‌کند (یا به‌صورت دستی با `npm run build:pages`).
