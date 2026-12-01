# دليل رفع صفحة الوصول للعملاء 24/7 على Render.com المجاني

هذا السيرفر يعمل 24/7 حتى والحاسوب مطفأ بالكامل، وتقدر تفتحه من **الموبايل أو أي متصفح** برابط خاص بك.

## الخطوة 1: تجهيز جدول الحفظ الدائم في Supabase (دقيقة واحدة)
1. افتح مشروعك في **Supabase** ← **SQL Editor** ← **New query**.
2. انسخ محتوى ملف `supabase_schema.sql` واضغط **Run**.
*(هذا يضمن أن جلسة الواتساب وجميع العملاء والمحادثات لا تضيع أبداً عند إعادة تشغيل السيرفر المجاني).*

## الخطوة 2: الرفع على Render.com المجاني (دقيقتان)
1. ارفع مجلد المشروع على حسابك في **GitHub** (أو مجلد `cloud_outreach_server` لوحده).
2. ادخل إلى [https://render.com](https://render.com) ← **New +** ← **Web Service** (أو **Blueprint** إذا رفعت المشروع كاملاً مع `render.yaml`).
3. اختر المستودع (Repository) واضبط التالي:
   - **Root Directory**: `cloud_outreach_server`
   - **Build Command**: `npm install --omit=dev`
   - **Start Command**: `node server.js`
   - **Instance Type**: `Free`
4. من قسم **Environment Variables** أضف المفاتيح التالية (موجودة لديك في ملف `.env`):
   - `OPENROUTER_API_KEY` = مفتاح OpenRouter الخاص بك
   - `SUPABASE_URL` = رابط مشروع Supabase الخاص بك
   - `SUPABASE_ANON_KEY` = مفتاح Supabase Anon الخاص بك
   - `DASHBOARD_PASSWORD` = كلمة سر تختارها لحماية صفحتك من أي شخص آخر
5. اضغط **Create Web Service** وخلال دقيقتين سيعطيك رابطاً دائماً مثل:
   `https://codemaster-outreach-247.onrender.com`

## الخطوة 3: إبقاء السيرفر مستيقظاً 24/7 مجاناً (منع النوم على الخطة المجانية)
- Render Free ينام بعد 15 دقيقة إذا لم تصله أي زيارة.
- لمنع ذلك نهائياً ومجاناً: افتح [https://uptimerobot.com](https://uptimerobot.com) (مجاني 100%) ← **Add New Monitor** ← **HTTP(s)** ← ضع رابط:
  `https://<your-render-url>/health`
  بفاصل كل **5 دقائق** ← سيبقى سيرفرك والواتساب يعملان 24/7 بدون انقطاع حتى لو أطفأت حاسوبك!
