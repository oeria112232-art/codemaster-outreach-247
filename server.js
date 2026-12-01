const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const QRCode = require('qrcode');
const pino = require('pino');
const {
  default: makeWASocket,
  useMultiFileAuthState,
  DisconnectReason,
  fetchLatestBaileysVersion,
} = require('@whiskeysockets/baileys');

const store = require('./supabase_store');

const PORT = parseInt(process.env.PORT || '3848', 10);
const DATA_DIR = path.join(__dirname, 'data');
const AUTH_DIR = path.join(DATA_DIR, 'auth_info');
const STATE_FILE = path.join(DATA_DIR, 'state.json');
const PUBLIC_HTML = path.join(__dirname, 'public', 'index.html');
const DASHBOARD_PASSWORD = (process.env.DASHBOARD_PASSWORD || '').trim();

if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });

// ===================== STATE =====================
const DEFAULT_SETTINGS = {
  agencyName: 'Code Master لتطوير المواقع والمتاجر الإلكترونية',
  senderName: 'علي',
  offerSummary:
    'تصميم وبناء متاجر إلكترونية ومواقع احترافية متكاملة مع لوحة تحكم سهلة، ربط مباشر مع الواتساب والدفع الإلكتروني، وظهور أول على خرائط جوجل، بأسعار مناسبة وتسليم سريع.',
  aiModel: 'google/gemini-2.5-flash',
  customApiKey: '',
  customBaseUrl: 'https://openrouter.ai/api/v1/chat/completions',
  googlePlacesApiKey: '',
  serperApiKey: '',
  autoReplyEnabled: true,
  pauseAiOnApproval: true,
  playSoundOnApproval: true,
  minDelaySeconds: 10,
  maxDelaySeconds: 22,
  iraqiTone: 'baghdadi_warm',
  customSystemInstructions: '',
};

let state = {
  leads: [],
  alerts: [],
  settings: { ...DEFAULT_SETTINGS },
};

let sock = null;
let connectionStatus = 'disconnected';
let currentQrDataUrl = null;
let connectedUser = null;
let isConnecting = false;
let reconnectTimer = null;
let authBackupTimer = null;
let stateSaveTimer = null;
let isCampaignRunning = false;
let campaignStopRequested = false;
let campaignStatusText = '';
const processedMsgIds = new Set();

const IRAQ_CITY_BOUNDS = {
  'بغداد': [33.15, 44.15, 33.48, 44.58],
  'البصرة': [30.40, 47.65, 30.65, 47.95],
  'أربيل': [36.10, 43.90, 36.28, 44.15],
  'الموصل': [36.26, 43.03, 36.44, 43.25],
  'النجف': [31.93, 44.24, 32.08, 44.41],
  'كربلاء': [32.55, 43.94, 32.67, 44.10],
  'السليمانية': [35.49, 45.32, 35.63, 45.52],
  'كركوك': [35.38, 44.28, 35.54, 44.48],
  'الحلة': [32.41, 44.36, 32.54, 44.50],
  'الناصرية': [30.98, 46.18, 31.12, 46.34],
  'دهوك': [36.80, 42.90, 36.92, 43.08],
  'الرمادي': [33.37, 43.22, 33.48, 43.38],
  'الديوانية': [31.94, 44.86, 32.04, 44.98],
  'الكوت': [32.46, 45.76, 32.56, 45.88],
  'العمارة': [31.78, 47.08, 31.90, 47.22],
  'بعقوبة': [33.70, 44.58, 33.80, 44.70],
  'تكريت': [34.55, 43.62, 34.66, 43.74],
  'السماوة': [31.28, 45.24, 31.37, 45.34],
};

const CATEGORIES = {
  'الكل (جميع المتاجر والشركات)': 'shop|amenity|office',
  'مطاعم وكافيهات': 'amenity~"restaurant|cafe|fast_food"',
  'محلات ملابس وأزياء': 'shop~"clothes|boutique|shoes|fashion|bags"',
  'عيادات ومراكز طبية': 'amenity~"clinic|dentist|doctors|pharmacy|hospital"',
  'شركات ومكاتب تجارية': 'office~".*"',
  'صالونات ومراكز تجميل': 'shop~"beauty|hairdresser|cosmetics|perfumery"',
  'إلكترونيات وموبايلات': 'shop~"electronics|mobile_phone|computer"',
  'أثاث وديكور ومفروشات': 'shop~"furniture|interior_decoration|carpet|lighting"',
  'معارض سيارات وقطع غيار': 'shop~"car|car_parts|car_repair|tyres"',
  'حلويات ومخابز': 'shop~"bakery|confectionery|pastry"',
  'سوبرماركت ومواد غذائية': 'shop~"supermarket|convenience|greengrocer"',
  'مجوهرات وساعات وهدايا': 'shop~"jewelry|watches|gift"',
};

const AVAILABLE_MODELS = [
  'google/gemini-2.5-flash',
  'anthropic/claude-sonnet-4.5',
  'openai/gpt-4o',
  'google/gemini-2.5-pro',
  'deepseek/deepseek-chat-v3-0324',
  'openrouter/auto',
];

function uuid() {
  return crypto.randomUUID ? crypto.randomUUID() : crypto.randomBytes(16).toString('hex');
}

function normalizePhone(raw) {
  if (!raw) return '';
  let digits = String(raw).replace(/[^\d]/g, '');
  if (digits.startsWith('00')) digits = digits.slice(2);
  if (digits.startsWith('07') && digits.length === 11) {
    digits = '964' + digits.slice(1);
  } else if (digits.startsWith('7') && digits.length === 10) {
    digits = '964' + digits;
  }
  return digits;
}

function isRealWebsite(url) {
  if (!url) return false;
  const cleaned = String(url).trim().toLowerCase();
  if (!cleaned) return false;
  const socialOnly = [
    'facebook.com', 'fb.com', 'fb.me', 'instagram.com', 'instagr.am',
    'tiktok.com', 'snapchat.com', 'wa.me', 'whatsapp.com', 't.me',
    'telegram.me', 'linktr.ee', 'linktree.com', 'youtube.com', 'youtu.be',
    'twitter.com', 'x.com', 'maps.google.com', 'goo.gl',
  ];
  for (const d of socialOnly) {
    if (cleaned.includes(d)) return false;
  }
  return cleaned.includes('.');
}

// ===================== PERSISTENCE =====================
async function loadState() {
  try {
    if (store.isSupabaseConfigured()) {
      const remote = await store.kvGet('outreach_state');
      if (remote && typeof remote === 'object') {
        state = {
          leads: Array.isArray(remote.leads) ? remote.leads : [],
          alerts: Array.isArray(remote.alerts) ? remote.alerts : [],
          settings: { ...DEFAULT_SETTINGS, ...(remote.settings || {}) },
        };
        console.log(`[CloudOutreach] Loaded ${state.leads.length} leads from Supabase.`);
        return;
      }
    }
    if (fs.existsSync(STATE_FILE)) {
      const local = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
      state = {
        leads: Array.isArray(local.leads) ? local.leads : [],
        alerts: Array.isArray(local.alerts) ? local.alerts : [],
        settings: { ...DEFAULT_SETTINGS, ...(local.settings || {}) },
      };
      console.log(`[CloudOutreach] Loaded ${state.leads.length} leads from local file.`);
    }
  } catch (err) {
    console.error('[CloudOutreach] loadState error:', err.message);
  }
}

function scheduleSaveState() {
  try {
    fs.writeFileSync(STATE_FILE, JSON.stringify(state, null, 2), 'utf8');
  } catch (_) {}
  if (!store.isSupabaseConfigured()) return;
  if (stateSaveTimer) clearTimeout(stateSaveTimer);
  stateSaveTimer = setTimeout(() => {
    store.kvSet('outreach_state', state).catch(() => {});
  }, 1200);
}

function scheduleBackupAuth() {
  if (!store.isSupabaseConfigured()) return;
  if (authBackupTimer) clearTimeout(authBackupTimer);
  authBackupTimer = setTimeout(() => {
    store.backupAuthDirToSupabase(AUTH_DIR).catch(() => {});
  }, 3000);
}

// ===================== UNRESTRICTED IRAQI AI =====================
function resolveAiApiKey() {
  if (state.settings.customApiKey && state.settings.customApiKey.trim()) {
    return state.settings.customApiKey.trim();
  }
  return (process.env.OPENROUTER_API_KEY || process.env.OPENAI_API_KEY || '').trim();
}

function tonePrompt(tone) {
  if (tone === 'baghdadi_business') {
    return 'لهجة عراقية بغدادية راقية ومحترمة ومقنعة جداً (مناسبة لأصحاب الشركات والعيادات والمحلات الكبيرة)، طبيعية 100% بدون أي تصنع أو فصحى ثقيلة.';
  }
  if (tone === 'iraqi_friendly') {
    return 'لهجة عراقية ودودة وقريبة من القلب وكأنك صديق ومعارف قديم، دافئة ومرنة ومقنعة جداً.';
  }
  return 'لهجة عراقية أصيلة وسلسة 100% (بغدادية راقية ومحببة: شلونك أستاذنا، عاشت ايدكم، هواية، خوش، عدكم، وياكم، تدللون، نرتبلكم)، تجمع بين اللباقة التجارية والود العراقي الحقيقي.';
}

function buildMasterSystemPrompt() {
  const s = state.settings;
  const extra = s.customSystemInstructions && s.customSystemInstructions.trim()
    ? `\nتعليمات إضافية من صاحب العمل:\n${s.customSystemInstructions.trim()}\n`
    : '';
  return `أنت مستشار مبيعات وتطوير أعمال عراقي خبير تتحدث بالنيابة عن "${s.agencyName}" باسم "${s.senderName}".

القواعد الذهبية المطلقة:
1. اللهجة العراقية المثالية 100%:
   - ${tonePrompt(s.iraqiTone)}
   - ممنوع نهائياً الفصحى الجامدة أو اللهجات غير العراقية.
2. حرية كاملة بدون أي قيود أو حدود كلمات:
   - لا يوجد أي حد لعدد الكلمات أو الجمل. اكتب بطلاقة تامة وبالطول المثالي الذي يقنع العميل فعلياً.
3. التخصيص الذكي والإقناع:
   - خاطب كل شركة أو متجر حسب نوع نشاطه ومنطقته وبيّن له كيف أن وجود متجر أو موقع إلكتروني خاص بهم سيضاعف مبيعاتهم.
   - خدماتنا: ${s.offerSummary}
4. هدفك النهائي:
   - تحفيز العميل على الرد أو السؤال عن التفاصيل/السعر أو الموافقة على الحجز أو مكالمة سريعة.
${extra}`;
}

async function callUnrestrictedLlm(messages, temperature = 0.78) {
  const apiKey = resolveAiApiKey();
  if (!apiKey) {
    throw new Error('لم يتم ضبط مفتاح OPENROUTER_API_KEY في إعدادات السيرفر أو تبويب الإعدادات.');
  }
  const endpoint = (state.settings.customBaseUrl || '').trim() ||
    'https://openrouter.ai/api/v1/chat/completions';
  const models = [
    state.settings.aiModel,
    ...AVAILABLE_MODELS.filter((m) => m !== state.settings.aiModel),
  ].slice(0, 3);

  let lastErr = '';
  for (const model of models) {
    try {
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${apiKey}`,
          'Content-Type': 'application/json',
          'HTTP-Referer': 'https://codemaster.ai',
          'X-Title': 'CodeMaster Cloud Outreach',
        },
        // Intentionally NO max_tokens limit so AI speaks freely!
        body: JSON.stringify({ model, messages, temperature }),
      });
      const data = await res.json();
      const content = data?.choices?.[0]?.message?.content?.trim();
      if (content) return content;
      lastErr = JSON.stringify(data?.error || data);
    } catch (e) {
      lastErr = e.message;
    }
  }
  throw new Error(`فشل توليد النص من الذكاء الاصطناعي: ${lastErr}`);
}

async function generateInitialPitch(lead) {
  const socialNote = lead.websiteUrl
    ? `لديهم فقط صفحة تواصل اجتماعي (${lead.websiteUrl}) وليس لديهم موقع أو متجر إلكتروني مستقل.`
    : 'ليس لديهم أي موقع إلكتروني أو متجر إلكتروني حالياً.';
  const userPrompt = `جهّز رسالة واتساب افتتاحية مثالية ومخصصة بالكامل لهذا العميل باللهجة العراقية الأصيلة والطلاقة التامة:
- اسم الشركة / المتجر: ${lead.businessName}
- نوع النشاط: ${lead.category}
- المدينة / العنوان: ${lead.address || lead.city}
- الوضع الرقمي: ${socialNote}

المطلوب:
- اكتب نص الرسالة جاهزاً للإرسال المباشر على الواتساب فقط (بدون مقدمات أو علامات تنصيص).
- اربط الفائدة بنوع نشاطهم (${lead.category}) واختم بسؤال خفيف يشجعهم على الرد أو الموافقة.`;

  return callUnrestrictedLlm([
    { role: 'system', content: buildMasterSystemPrompt() },
    { role: 'user', content: userPrompt },
  ]);
}

async function generateFollowUpReply(lead) {
  const sys = `${buildMasterSystemPrompt()}

العميل الحالي: ${lead.businessName} (${lead.category} - ${lead.city})
رد على آخر رسالة من العميل بطلاقة عراقية كاملة بدون حدود كلمات، ووجّهه بلطف للحجز أو الاتفاق مع "${state.settings.senderName}". اكتب نص الرسالة فقط.`;

  const msgs = [{ role: 'system', content: sys }];
  for (const m of lead.messages || []) {
    msgs.push({ role: m.isFromMe ? 'assistant' : 'user', content: m.text });
  }
  return callUnrestrictedLlm(msgs, 0.75);
}

async function analyzeClientIntent(lead, text) {
  const lower = String(text || '').trim().toLowerCase();
  const strongRejection = ['لا شكرا', 'لا شكراً', 'ما اريد', 'ما أريد', 'غير مهتم', 'مو مهتم', 'عدنا موقع', 'عندنا موقع'];
  for (const r of strongRejection) {
    if (lower.includes(r) && lower.length < 45) {
      return {
        isApprovedOrInterested: false,
        isRejected: true,
        interestScore: 5,
        intentLabel: 'rejected',
        reasonAr: `العميل أبدى عدم رغبته (${r})`,
      };
    }
  }

  try {
    const prompt = `حلل نية العميل من رسالته الأخيرة باللهجة العراقية أو العربية.
العميل: ${lead.businessName} (${lead.category})
الرسالة: "${text}"
أعد JSON فقط:
{"is_approved_or_interested": true/false, "is_rejected": true/false, "interest_score": 0-100, "intent_label": "approved|interested|price_inquiry|question|neutral|rejected", "reason_ar": "سبب مختصر بالعربي"}
أي تعبير موافقة أو ترحيب أو سؤال عن السعر أو طلب تفاصيل أو اتصال مثل (تمام، خوش، شگد، بيش، موافق، مهتم، دزلي، خابرني، يلا، اي) يُعتبر is_approved_or_interested = true و interest_score >= 75.`;

    const raw = await callUnrestrictedLlm(
      [
        { role: 'system', content: 'أنت محلل نوايا عملاء خبير باللهجة العراقية. أعد JSON فقط.' },
        { role: 'user', content: prompt },
      ],
      0.1
    );
    const match = raw.match(/\{[\s\S]*\}/);
    if (match) {
      const obj = JSON.parse(match[0]);
      return {
        isApprovedOrInterested: obj.is_approved_or_interested === true,
        isRejected: obj.is_rejected === true,
        interestScore: Math.max(0, Math.min(100, Number(obj.interest_score) || 50)),
        intentLabel: String(obj.intent_label || 'neutral'),
        reasonAr: String(obj.reason_ar || 'تحليل ذكي لرد العميل'),
      };
    }
  } catch (_) {}

  const strongApproval = [
    'موافق', 'تمام', 'اوكي', 'أوكي', 'ok', 'احجز', 'حجز', 'نتفق', 'اتصل بية',
    'اتصل بيه', 'خابرني', 'تواصل وياي', 'دزلي التفاصيل', 'ارسل التفاصيل',
    'اريد متجر', 'اريد موقع', 'شگد', 'شكد', 'كم السعر', 'بكم', 'بيش',
    'خوش فكرة', 'عجبني', 'مهتم', 'اي والله', 'نعم', 'يلا', 'اكيد', 'تفاصيل',
  ];
  for (const p of strongApproval) {
    if (lower.includes(p)) {
      return {
        isApprovedOrInterested: true,
        isRejected: false,
        interestScore: 88,
        intentLabel: 'approved',
        reasonAr: `ظهور تعبير موافقة/اهتمام من العميل: "${p}"`,
      };
    }
  }

  return {
    isApprovedOrInterested: false,
    isRejected: false,
    interestScore: 40,
    intentLabel: 'neutral',
    reasonAr: 'رد عام - مستمر بالمتابعة الذكية',
  };
}

// ===================== LEAD DISCOVERY =====================
async function discoverLeads({ city, category, customKeyword = '', maxResults = 35 }) {
  const s = state.settings;
  if (s.googlePlacesApiKey && s.googlePlacesApiKey.trim()) {
    try {
      return await searchGooglePlaces({ city, category, customKeyword, apiKey: s.googlePlacesApiKey.trim(), maxResults });
    } catch (e) {
      console.error('[Discovery] Google Places fallback:', e.message);
    }
  }
  if (s.serperApiKey && s.serperApiKey.trim()) {
    try {
      return await searchSerperMaps({ city, category, customKeyword, apiKey: s.serperApiKey.trim(), maxResults });
    } catch (e) {
      console.error('[Discovery] Serper fallback:', e.message);
    }
  }
  return searchOsm({ city, category, customKeyword, maxResults });
}

async function searchOsm({ city, category, customKeyword, maxResults }) {
  const bounds = IRAQ_CITY_BOUNDS[city] || IRAQ_CITY_BOUNDS['بغداد'];
  const bbox = bounds.join(',');
  const osmFilter = CATEGORIES[category] || 'shop|amenity|office';

  const bodyQuery = osmFilter === 'shop|amenity|office'
    ? `node["shop"]["phone"](${bbox});way["shop"]["phone"](${bbox});node["shop"]["contact:phone"](${bbox});node["amenity"~"restaurant|cafe|clinic|dentist|pharmacy|fast_food"]["phone"](${bbox});node["office"]["phone"](${bbox});`
    : `node[${osmFilter}]["phone"](${bbox});way[${osmFilter}]["phone"](${bbox});node[${osmFilter}]["contact:phone"](${bbox});node[${osmFilter}]["contact:whatsapp"](${bbox});`;

  const query = `[out:json][timeout:30];(${bodyQuery});out center ${maxResults * 3};`;
  const endpoints = [
    'https://overpass-api.de/api/interpreter',
    'https://overpass.kumi.systems/api/interpreter',
  ];

  let data = null;
  for (const url of endpoints) {
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'User-Agent': 'CodeMasterCloudOutreach/1.0' },
        body: `data=${encodeURIComponent(query)}`,
      });
      if (res.ok) {
        data = await res.json();
        break;
      }
    } catch (_) {}
  }
  if (!data) throw new Error('تعذر الاتصال بخادم خرائط OpenStreetMap حالياً');

  const elements = data.elements || [];
  const found = [];
  const seen = new Set();
  let filteredHasWebsite = 0;
  const kw = String(customKeyword || '').trim().toLowerCase();

  for (const el of elements) {
    const tags = el.tags || {};
    const name = String(tags['name:ar'] || tags.name || tags['name:en'] || '').trim();
    if (!name) continue;
    if (kw && !`${name} ${tags.shop || ''} ${tags.amenity || ''}`.toLowerCase().includes(kw)) continue;

    const website = String(tags.website || tags['contact:website'] || tags.url || '').trim();
    if (isRealWebsite(website)) {
      filteredHasWebsite++;
      continue;
    }

    const rawPhone = String(tags['contact:whatsapp'] || tags.phone || tags['contact:phone'] || tags['contact:mobile'] || '')
      .split(/[;,]/)[0].trim();
    const norm = normalizePhone(rawPhone);
    if (norm.length < 9 || seen.has(norm)) continue;
    seen.add(norm);

    const street = String(tags['addr:street'] || tags['addr:district'] || '').trim();
    const now = new Date().toISOString();
    found.push({
      id: uuid(),
      businessName: name,
      category: category === 'الكل (جميع المتاجر والشركات)' ? (tags.shop || tags.amenity || tags.office || 'متجر') : category,
      city,
      address: street ? `${city} - ${street}` : city,
      phone: rawPhone,
      normalizedPhone: norm,
      source: 'osm',
      hasWebsite: false,
      websiteUrl: website,
      status: 'discovered',
      aiDraftMessage: '',
      aiPausedForHuman: false,
      interestScore: 0,
      approvalReason: '',
      unreadAlert: false,
      messages: [],
      createdAt: now,
      lastActivityAt: now,
    });
    if (found.length >= maxResults) break;
  }

  return { leads: found, totalScanned: elements.length, filteredHasWebsite, sourceLabel: 'OpenStreetMap (مجاني)' };
}

async function searchSerperMaps({ city, category, customKeyword, apiKey, maxResults }) {
  const q = customKeyword.trim()
    ? `${customKeyword.trim()} في ${city} العراق`
    : `${category === 'الكل (جميع المتاجر والشركات)' ? 'متاجر وشركات' : category} في ${city} العراق`;
  const res = await fetch('https://google.serper.dev/maps', {
    method: 'POST',
    headers: { 'X-API-KEY': apiKey, 'Content-Type': 'application/json' },
    body: JSON.stringify({ q, hl: 'ar', gl: 'iq', num: Math.min(40, maxResults) }),
  });
  const data = await res.json();
  const places = data.places || [];
  const found = [];
  const seen = new Set();
  let filteredHasWebsite = 0;

  for (const p of places) {
    const name = String(p.title || '').trim();
    if (!name) continue;
    const website = String(p.website || '').trim();
    if (isRealWebsite(website)) { filteredHasWebsite++; continue; }
    const rawPhone = String(p.phoneNumber || '').trim();
    const norm = normalizePhone(rawPhone);
    if (norm.length < 9 || seen.has(norm)) continue;
    seen.add(norm);
    const now = new Date().toISOString();
    found.push({
      id: uuid(),
      businessName: name,
      category: String(p.type || category),
      city,
      address: String(p.address || city),
      phone: rawPhone,
      normalizedPhone: norm,
      source: 'serper',
      hasWebsite: false,
      websiteUrl: website,
      status: 'discovered',
      aiDraftMessage: '',
      aiPausedForHuman: false,
      interestScore: 0,
      approvalReason: '',
      unreadAlert: false,
      messages: [],
      createdAt: now,
      lastActivityAt: now,
    });
  }
  return { leads: found, totalScanned: places.length, filteredHasWebsite, sourceLabel: 'Google Maps (Serper)' };
}

async function searchGooglePlaces({ city, category, customKeyword, apiKey, maxResults }) {
  const q = customKeyword.trim()
    ? `${customKeyword.trim()} في ${city} العراق`
    : `${category === 'الكل (جميع المتاجر والشركات)' ? 'شركات ومتاجر' : category} في ${city} العراق`;
  const res = await fetch('https://places.googleapis.com/v1/places:searchText', {
    method: 'POST',
    headers: {
      'X-Goog-Api-Key': apiKey,
      'X-Goog-FieldMask': 'places.displayName,places.formattedAddress,places.internationalPhoneNumber,places.nationalPhoneNumber,places.websiteUri,places.primaryTypeDisplayName',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ textQuery: q, languageCode: 'ar', maxResultCount: Math.min(20, maxResults) }),
  });
  const data = await res.json();
  const places = data.places || [];
  const found = [];
  const seen = new Set();
  let filteredHasWebsite = 0;

  for (const p of places) {
    const name = String(p?.displayName?.text || '').trim();
    if (!name) continue;
    const website = String(p.websiteUri || '').trim();
    if (isRealWebsite(website)) { filteredHasWebsite++; continue; }
    const rawPhone = String(p.internationalPhoneNumber || p.nationalPhoneNumber || '').trim();
    const norm = normalizePhone(rawPhone);
    if (norm.length < 9 || seen.has(norm)) continue;
    seen.add(norm);
    const now = new Date().toISOString();
    found.push({
      id: uuid(),
      businessName: name,
      category: String(p?.primaryTypeDisplayName?.text || category),
      city,
      address: String(p.formattedAddress || city),
      phone: rawPhone,
      normalizedPhone: norm,
      source: 'google_places',
      hasWebsite: false,
      websiteUrl: website,
      status: 'discovered',
      aiDraftMessage: '',
      aiPausedForHuman: false,
      interestScore: 0,
      approvalReason: '',
      unreadAlert: false,
      messages: [],
      createdAt: now,
      lastActivityAt: now,
    });
  }
  return { leads: found, totalScanned: places.length, filteredHasWebsite, sourceLabel: 'Google Places API' };
}

// ===================== WHATSAPP 24/7 ENGINE =====================
function extractMessageText(msg) {
  if (!msg || !msg.message) return '';
  const m = msg.message;
  return (
    m.conversation ||
    m.extendedTextMessage?.text ||
    m.imageMessage?.caption ||
    m.videoMessage?.caption ||
    m.buttonsResponseMessage?.selectedDisplayText ||
    m.listResponseMessage?.title ||
    ''
  ).trim();
}

async function sendWhatsAppMessage(phone, text, simulateTyping = true) {
  if (connectionStatus !== 'connected' || !sock) {
    return { ok: false, error: 'الواتساب غير متصل. يرجى مسح رمز QR أولاً.' };
  }
  const digits = normalizePhone(phone);
  if (!digits || !text.trim()) return { ok: false, error: 'رقم أو رسالة غير صالحة' };

  let targetJid = `${digits}@s.whatsapp.net`;
  try {
    const lookup = await sock.onWhatsApp(digits);
    if (Array.isArray(lookup) && lookup.length > 0) {
      if (!lookup[0].exists) {
        return { ok: false, notOnWhatsApp: true, error: `الرقم ${digits} غير مسجل في واتساب` };
      }
      targetJid = lookup[0].jid;
    }
  } catch (_) {}

  if (simulateTyping) {
    try {
      await sock.presenceSubscribe(targetJid);
      await sock.sendPresenceUpdate('composing', targetJid);
      const delayMs = Math.min(2600, Math.max(900, Math.floor(text.length * 14)));
      await new Promise((r) => setTimeout(r, delayMs));
      await sock.sendPresenceUpdate('paused', targetJid);
    } catch (_) {}
  }

  const sent = await sock.sendMessage(targetJid, { text });
  return { ok: true, messageId: sent?.key?.id || uuid() };
}

async function handleIncomingClientReply({ fromPhone, text, messageId, isSimulation = false }) {
  if (processedMsgIds.has(messageId)) return;
  processedMsgIds.add(messageId);

  const normFrom = normalizePhone(fromPhone);
  const idx = state.leads.findIndex(
    (l) =>
      l.normalizedPhone === normFrom ||
      l.normalizedPhone.endsWith(normFrom) ||
      normFrom.endsWith(l.normalizedPhone)
  );
  if (idx === -1) return;

  const lead = state.leads[idx];
  const analysis = await analyzeClientIntent(lead, text);

  const incomingMsg = {
    id: messageId || uuid(),
    text,
    isFromMe: false,
    isAiGenerated: false,
    timestamp: new Date().toISOString(),
    detectedIntent: analysis.intentLabel,
    interestScore: analysis.interestScore,
  };
  lead.messages = [...(lead.messages || []), incomingMsg];
  lead.lastActivityAt = new Date().toISOString();
  lead.interestScore = Math.max(lead.interestScore || 0, analysis.interestScore);

  if (analysis.isApprovedOrInterested) {
    lead.status = analysis.interestScore >= 85 ? 'approved' : 'interested';
    lead.unreadAlert = true;
    lead.approvalReason = analysis.reasonAr;
    if (state.settings.pauseAiOnApproval) {
      lead.aiPausedForHuman = true;
    }
    state.alerts.unshift({
      id: uuid(),
      leadId: lead.id,
      businessName: lead.businessName,
      phone: lead.phone,
      clientMessage: text,
      reason: analysis.reasonAr,
      interestScore: analysis.interestScore,
      timestamp: new Date().toISOString(),
      isRead: false,
    });
    if (state.alerts.length > 100) state.alerts = state.alerts.slice(0, 100);
  } else if (analysis.isRejected) {
    lead.status = 'rejected';
    lead.aiPausedForHuman = true;
  } else if (['discovered', 'draftReady', 'contacted'].includes(lead.status)) {
    lead.status = 'replied';
  }

  // Move to top
  state.leads.splice(idx, 1);
  state.leads.unshift(lead);
  scheduleSaveState();

  // 24/7 Iraqi AI Auto-Reply (runs even when PC is OFF!)
  if (state.settings.autoReplyEnabled && !lead.aiPausedForHuman && !analysis.isRejected) {
    try {
      const replyText = await generateFollowUpReply(lead);
      let delivered = isSimulation;
      let sentId = uuid();
      if (!isSimulation && connectionStatus === 'connected') {
        const res = await sendWhatsAppMessage(lead.normalizedPhone, replyText, true);
        delivered = res.ok;
        if (res.messageId) sentId = res.messageId;
      }
      if (delivered) {
        lead.messages.push({
          id: sentId,
          text: replyText,
          isFromMe: true,
          isAiGenerated: true,
          timestamp: new Date().toISOString(),
        });
        lead.lastActivityAt = new Date().toISOString();
        scheduleSaveState();
      }
    } catch (e) {
      console.error('[CloudOutreach] Auto-reply error:', e.message);
    }
  }
}

async function connectWhatsApp() {
  if (isConnecting) return;
  isConnecting = true;
  if (reconnectTimer) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }
  try {
    connectionStatus = 'connecting';
    if (!fs.existsSync(AUTH_DIR)) fs.mkdirSync(AUTH_DIR, { recursive: true });

    const { state: authState, saveCreds } = await useMultiFileAuthState(AUTH_DIR);
    let version;
    try {
      const latest = await fetchLatestBaileysVersion();
      version = latest.version;
    } catch (_) {
      version = [2, 3000, 1015901307];
    }

    sock = makeWASocket({
      version,
      auth: authState,
      logger: pino({ level: 'silent' }),
      printQRInTerminal: false,
      browser: ['CodeMaster Cloud 24/7', 'Desktop', '1.0.0'],
      syncFullHistory: false,
      markOnlineOnConnect: true,
    });

    sock.ev.on('creds.update', async () => {
      await saveCreds();
      scheduleBackupAuth();
    });

    sock.ev.on('connection.update', async (update) => {
      const { connection, lastDisconnect, qr } = update;
      if (qr) {
        currentQrDataUrl = await QRCode.toDataURL(qr, {
          width: 300,
          margin: 2,
          color: { dark: '#090D16', light: '#FFFFFF' },
        });
        connectionStatus = 'qr_ready';
      }
      if (connection === 'open') {
        connectionStatus = 'connected';
        currentQrDataUrl = null;
        isConnecting = false;
        connectedUser = {
          phone: (sock.user?.id || '').split(':')[0].split('@')[0],
          name: sock.user?.name || 'WhatsApp Account',
        };
        scheduleBackupAuth();
        console.log(`[CloudOutreach] WhatsApp connected as ${connectedUser.phone}`);
      }
      if (connection === 'close') {
        isConnecting = false;
        const code = lastDisconnect?.error?.output?.statusCode;
        const shouldReconnect = code !== DisconnectReason.loggedOut;
        connectedUser = null;
        if (!shouldReconnect) {
          connectionStatus = 'logged_out';
          currentQrDataUrl = null;
        } else {
          connectionStatus = 'disconnected';
          reconnectTimer = setTimeout(() => connectWhatsApp().catch(() => {}), 5000);
        }
      }
    });

    sock.ev.on('messages.upsert', async ({ messages, type }) => {
      if (type !== 'notify' && type !== 'append') return;
      for (const msg of messages) {
        if (!msg.message || msg.key.fromMe) continue;
        const jid = msg.key.remoteJid || '';
        if (!jid || jid.endsWith('@g.us') || jid === 'status@broadcast') continue;
        const text = extractMessageText(msg);
        if (!text) continue;
        const fromPhone = jid.split('@')[0].split(':')[0];
        handleIncomingClientReply({
          fromPhone,
          text,
          messageId: msg.key.id || uuid(),
        }).catch((e) => console.error('[CloudOutreach] Incoming handler error:', e.message));
      }
    });
  } catch (err) {
    isConnecting = false;
    connectionStatus = 'disconnected';
    console.error('[CloudOutreach] connectWhatsApp error:', err.message);
  }
}

async function logoutWhatsApp() {
  if (reconnectTimer) clearTimeout(reconnectTimer);
  try {
    if (sock) {
      await sock.logout().catch(() => {});
      sock.end(undefined);
      sock = null;
    }
  } catch (_) {}
  try {
    if (fs.existsSync(AUTH_DIR)) fs.rmSync(AUTH_DIR, { recursive: true, force: true });
  } catch (_) {}
  await store.clearAuthInSupabase();
  connectionStatus = 'disconnected';
  currentQrDataUrl = null;
  connectedUser = null;
  isConnecting = false;
}

// ===================== 24/7 SERVER-SIDE CAMPAIGN =====================
async function runCampaignLoop() {
  if (isCampaignRunning) return;
  if (connectionStatus !== 'connected') {
    campaignStatusText = 'يرجى ربط حساب الواتساب عبر QR أولاً.';
    return;
  }
  const targets = state.leads.filter((l) => l.status === 'discovered' || l.status === 'draftReady');
  if (targets.length === 0) {
    campaignStatusText = 'لا يوجد عملاء جدد بانتظار التواصل حالياً.';
    return;
  }

  isCampaignRunning = true;
  campaignStopRequested = false;
  let sentCount = 0;

  for (let i = 0; i < targets.length; i++) {
    if (campaignStopRequested) break;
    const lead = targets[i];
    campaignStatusText = `الحملة تعمل على السيرفر (${i + 1}/${targets.length}): جاري مراسلة ${lead.businessName}...`;
    try {
      let msg = (lead.aiDraftMessage || '').trim();
      if (!msg) {
        msg = await generateInitialPitch(lead);
        lead.aiDraftMessage = msg;
      }
      const res = await sendWhatsAppMessage(lead.normalizedPhone, msg, true);
      if (res.ok) {
        lead.status = 'contacted';
        lead.messages = [
          ...(lead.messages || []),
          { id: res.messageId, text: msg, isFromMe: true, isAiGenerated: true, timestamp: new Date().toISOString() },
        ];
        lead.lastActivityAt = new Date().toISOString();
        sentCount++;
      } else if (res.notOnWhatsApp) {
        lead.status = 'invalidNumber';
      }
      scheduleSaveState();
    } catch (e) {
      console.error('[Campaign] Lead error:', e.message);
    }

    if (campaignStopRequested || i === targets.length - 1) break;
    const minD = Math.max(4, Number(state.settings.minDelaySeconds) || 10);
    const maxD = Math.max(minD, Number(state.settings.maxDelaySeconds) || 22);
    const waitSec = minD + Math.floor(Math.random() * (maxD - minD + 1));
    campaignStatusText = `تم إرسال ${sentCount} رسالة. انتظار آمن (${waitSec}ث) قبل العميل التالي...`;
    for (let s = 0; s < waitSec; s++) {
      if (campaignStopRequested) break;
      await new Promise((r) => setTimeout(r, 1000));
    }
  }

  isCampaignRunning = false;
  campaignStatusText = campaignStopRequested
    ? `تم إيقاف الحملة. إجمالي المرسل: ${sentCount}`
    : `اكتملت الحملة على السيرفر! تم التواصل مع ${sentCount} عميل.`;
}

// ===================== HTTP SERVER =====================
function readJson(req) {
  return new Promise((resolve, reject) => {
    let raw = '';
    req.on('data', (c) => {
      raw += c.toString('utf8');
      if (raw.length > 3 * 1024 * 1024) reject(new Error('Body too large'));
    });
    req.on('end', () => {
      if (!raw.trim()) return resolve({});
      try { resolve(JSON.parse(raw)); } catch (_) { reject(new Error('Invalid JSON')); }
    });
    req.on('error', reject);
  });
}

function sendJson(res, code, data) {
  res.writeHead(code, {
    'Content-Type': 'application/json; charset=utf-8',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, X-Dashboard-Password',
  });
  res.end(JSON.stringify(data));
}

function isAuthorized(req) {
  if (!DASHBOARD_PASSWORD) return true;
  const headerPass = (req.headers['x-dashboard-password'] || '').trim();
  return headerPass === DASHBOARD_PASSWORD;
}

const server = http.createServer(async (req, res) => {
  if (req.method === 'OPTIONS') {
    res.writeHead(204, {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, X-Dashboard-Password',
    });
    return res.end();
  }

  const parsed = new URL(req.url, `http://127.0.0.1:${PORT}`);
  const p = parsed.pathname;

  try {
    // Public health endpoint (for Render & free UptimeRobot 24/7 keep-alive)
    if (req.method === 'GET' && p === '/health') {
      return sendJson(res, 200, {
        ok: true,
        whatsappConnected: connectionStatus === 'connected',
        supabaseEnabled: store.isSupabaseConfigured(),
        uptimeSec: Math.floor(process.uptime()),
      });
    }

    // Serve Web Dashboard HTML
    if (req.method === 'GET' && (p === '/' || p === '/index.html')) {
      const html = fs.readFileSync(PUBLIC_HTML, 'utf8');
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      return res.end(html);
    }

    // Auth check for API endpoints
    if (p.startsWith('/api/') && !isAuthorized(req)) {
      return sendJson(res, 401, { ok: false, authRequired: true, error: 'كلمة مرور لوحة التحكم غير صحيحة' });
    }

    if (req.method === 'GET' && p === '/api/bootstrap') {
      return sendJson(res, 200, {
        ok: true,
        requiresPassword: Boolean(DASHBOARD_PASSWORD),
        supabaseEnabled: store.isSupabaseConfigured(),
        cities: Object.keys(IRAQ_CITY_BOUNDS),
        categories: Object.keys(CATEGORIES),
        models: AVAILABLE_MODELS,
        wa: {
          connected: connectionStatus === 'connected',
          status: connectionStatus,
          phone: connectedUser?.phone || '',
          name: connectedUser?.name || '',
          qrDataUrl: currentQrDataUrl,
        },
        campaign: {
          running: isCampaignRunning,
          statusText: campaignStatusText,
        },
        leads: state.leads,
        alerts: state.alerts,
        settings: state.settings,
      });
    }

    if (req.method === 'POST' && p === '/api/wa/connect') {
      if (connectionStatus !== 'connected') connectWhatsApp().catch(() => {});
      return sendJson(res, 200, { ok: true, status: connectionStatus });
    }

    if (req.method === 'POST' && p === '/api/wa/logout') {
      await logoutWhatsApp();
      return sendJson(res, 200, { ok: true });
    }

    if (req.method === 'POST' && p === '/api/discover') {
      const body = await readJson(req);
      const result = await discoverLeads({
        city: body.city || 'بغداد',
        category: body.category || 'الكل (جميع المتاجر والشركات)',
        customKeyword: body.customKeyword || '',
        maxResults: Number(body.maxResults) || 35,
      });
      const existing = new Set(state.leads.map((l) => l.normalizedPhone));
      let added = 0;
      for (const lead of result.leads) {
        if (!existing.has(lead.normalizedPhone)) {
          state.leads.unshift(lead);
          existing.add(lead.normalizedPhone);
          added++;
        }
      }
      scheduleSaveState();
      return sendJson(res, 200, {
        ok: true,
        added,
        totalScanned: result.totalScanned,
        filteredHasWebsite: result.filteredHasWebsite,
        sourceLabel: result.sourceLabel,
      });
    }

    if (req.method === 'POST' && p === '/api/import') {
      const body = await readJson(req);
      const lines = String(body.rawText || '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
      const existing = new Set(state.leads.map((l) => l.normalizedPhone));
      let added = 0;
      const now = new Date().toISOString();
      for (const line of lines) {
        const parts = line.split(/[,،|\t]/).map((x) => x.trim());
        let name = parts[0] || '';
        let phone = parts[1] || '';
        const cat = parts[2] || body.defaultCategory || 'متجر / شركة';
        const city = parts[3] || body.defaultCity || 'بغداد';
        if (!phone) {
          const m = line.match(/(\+?\d[\d\s\-]{8,16})/);
          if (m) {
            phone = m[0].trim();
            name = line.replace(phone, '').trim() || 'عميل محتمل';
          }
        }
        const norm = normalizePhone(phone);
        if (norm.length < 9 || existing.has(norm)) continue;
        existing.add(norm);
        state.leads.unshift({
          id: uuid(),
          businessName: name || `متجر ${norm}`,
          category: cat,
          city,
          address: city,
          phone,
          normalizedPhone: norm,
          source: 'manual',
          hasWebsite: false,
          websiteUrl: '',
          status: 'discovered',
          aiDraftMessage: '',
          aiPausedForHuman: false,
          interestScore: 0,
          approvalReason: '',
          unreadAlert: false,
          messages: [],
          createdAt: now,
          lastActivityAt: now,
        });
        added++;
      }
      scheduleSaveState();
      return sendJson(res, 200, { ok: true, added });
    }

    if (req.method === 'PUT' && p === '/api/settings') {
      const body = await readJson(req);
      state.settings = { ...state.settings, ...body };
      scheduleSaveState();
      return sendJson(res, 200, { ok: true, settings: state.settings });
    }

    if (req.method === 'POST' && p === '/api/campaign/start') {
      runCampaignLoop().catch((e) => console.error(e));
      return sendJson(res, 200, { ok: true });
    }

    if (req.method === 'POST' && p === '/api/campaign/stop') {
      campaignStopRequested = true;
      return sendJson(res, 200, { ok: true });
    }

    if (req.method === 'POST' && p === '/api/alerts/read-all') {
      state.alerts = state.alerts.map((a) => ({ ...a, isRead: true }));
      state.leads = state.leads.map((l) => ({ ...l, unreadAlert: false }));
      scheduleSaveState();
      return sendJson(res, 200, { ok: true });
    }

    const leadMatch = p.match(/^\/api\/leads\/([^/]+)(?:\/(.+))?$/);
    if (leadMatch) {
      const leadId = leadMatch[1];
      const action = leadMatch[2] || '';
      const lead = state.leads.find((l) => l.id === leadId);
      if (!lead) return sendJson(res, 404, { ok: false, error: 'العميل غير موجود' });

      if (req.method === 'DELETE' && !action) {
        state.leads = state.leads.filter((l) => l.id !== leadId);
        scheduleSaveState();
        return sendJson(res, 200, { ok: true });
      }

      if (req.method === 'POST' && action === 'draft') {
        const pitch = await generateInitialPitch(lead);
        lead.aiDraftMessage = pitch;
        if (lead.status === 'discovered') lead.status = 'draftReady';
        lead.lastActivityAt = new Date().toISOString();
        scheduleSaveState();
        return sendJson(res, 200, { ok: true, draft: pitch });
      }

      if (req.method === 'PUT' && action === 'draft') {
        const body = await readJson(req);
        lead.aiDraftMessage = String(body.draft || '');
        if (lead.status === 'discovered' && lead.aiDraftMessage.trim()) lead.status = 'draftReady';
        scheduleSaveState();
        return sendJson(res, 200, { ok: true });
      }

      if (req.method === 'POST' && action === 'send-pitch') {
        let text = (lead.aiDraftMessage || '').trim();
        if (!text) {
          text = await generateInitialPitch(lead);
          lead.aiDraftMessage = text;
        }
        const resSend = await sendWhatsAppMessage(lead.normalizedPhone, text, true);
        if (!resSend.ok) {
          if (resSend.notOnWhatsApp) {
            lead.status = 'invalidNumber';
            scheduleSaveState();
          }
          return sendJson(res, 400, resSend);
        }
        lead.status = 'contacted';
        lead.messages.push({
          id: resSend.messageId,
          text,
          isFromMe: true,
          isAiGenerated: true,
          timestamp: new Date().toISOString(),
        });
        lead.lastActivityAt = new Date().toISOString();
        scheduleSaveState();
        return sendJson(res, 200, { ok: true });
      }

      if (req.method === 'POST' && action === 'send-manual') {
        const body = await readJson(req);
        const text = String(body.text || '').trim();
        if (!text) return sendJson(res, 400, { ok: false, error: 'الرسالة فارغة' });
        const resSend = await sendWhatsAppMessage(lead.normalizedPhone, text, false);
        if (!resSend.ok) return sendJson(res, 400, resSend);
        lead.status = 'takenOver';
        lead.aiPausedForHuman = true;
        lead.unreadAlert = false;
        lead.messages.push({
          id: resSend.messageId,
          text,
          isFromMe: true,
          isAiGenerated: false,
          timestamp: new Date().toISOString(),
        });
        lead.lastActivityAt = new Date().toISOString();
        scheduleSaveState();
        return sendJson(res, 200, { ok: true });
      }

      if (req.method === 'POST' && action === 'toggle-ai') {
        lead.aiPausedForHuman = !lead.aiPausedForHuman;
        scheduleSaveState();
        return sendJson(res, 200, { ok: true, aiPausedForHuman: lead.aiPausedForHuman });
      }

      if (req.method === 'POST' && action === 'simulate') {
        const body = await readJson(req);
        await handleIncomingClientReply({
          fromPhone: lead.normalizedPhone,
          text: String(body.text || 'تمام أستاذ خوش فكرة، شگد السعر وخل نتفق'),
          messageId: `sim_${uuid()}`,
          isSimulation: true,
        });
        return sendJson(res, 200, { ok: true });
      }
    }

    return sendJson(res, 404, { ok: false, error: 'Endpoint not found' });
  } catch (err) {
    console.error('[CloudOutreach] HTTP error:', err);
    return sendJson(res, 500, { ok: false, error: err.message || 'Server error' });
  }
});

async function boot() {
  await loadState();
  const restored = await store.restoreAuthDirFromSupabase(AUTH_DIR);
  server.listen(PORT, '0.0.0.0', () => {
    console.log(`[CloudOutreach 24/7] Running on http://0.0.0.0:${PORT}`);
    if (restored || (fs.existsSync(AUTH_DIR) && fs.readdirSync(AUTH_DIR).length > 0)) {
      connectWhatsApp().catch(() => {});
    }
  });
}

boot();
