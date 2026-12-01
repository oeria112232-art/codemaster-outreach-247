const fs = require('fs');
const path = require('path');

const SUPABASE_URL = (process.env.SUPABASE_URL || '').replace(/\/+$/, '');
const SUPABASE_KEY =
  process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_ANON_KEY || '';
const TABLE = process.env.SUPABASE_KV_TABLE || 'outreach_kv';

function isSupabaseConfigured() {
  return Boolean(SUPABASE_URL && SUPABASE_KEY);
}

async function kvGet(key) {
  if (!isSupabaseConfigured()) return null;
  try {
    const url = `${SUPABASE_URL}/rest/v1/${TABLE}?key=eq.${encodeURIComponent(key)}&select=value`;
    const res = await fetch(url, {
      headers: {
        apikey: SUPABASE_KEY,
        Authorization: `Bearer ${SUPABASE_KEY}`,
        Accept: 'application/json',
      },
    });
    if (!res.ok) return null;
    const rows = await res.json();
    if (Array.isArray(rows) && rows.length > 0) {
      return rows[0].value;
    }
  } catch (err) {
    console.error('[SupabaseStore] kvGet error:', err.message);
  }
  return null;
}

async function kvSet(key, value) {
  if (!isSupabaseConfigured()) return false;
  try {
    const url = `${SUPABASE_URL}/rest/v1/${TABLE}?on_conflict=key`;
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        apikey: SUPABASE_KEY,
        Authorization: `Bearer ${SUPABASE_KEY}`,
        'Content-Type': 'application/json',
        Prefer: 'resolution=merge-duplicates,return=minimal',
      },
      body: JSON.stringify({
        key,
        value,
        updated_at: new Date().toISOString(),
      }),
    });
    if (!res.ok) {
      const txt = await res.text().catch(() => '');
      console.error(`[SupabaseStore] kvSet(${key}) HTTP ${res.status}: ${txt}`);
      return false;
    }
    return true;
  } catch (err) {
    console.error('[SupabaseStore] kvSet error:', err.message);
    return false;
  }
}

/**
 * Restores WhatsApp Baileys auth_info files from Supabase into local authDir
 * so Render Free restarts never lose the WhatsApp session!
 */
async function restoreAuthDirFromSupabase(authDir) {
  if (!isSupabaseConfigured()) return false;
  const bundle = await kvGet('wa_auth_bundle');
  if (!bundle || typeof bundle !== 'object' || Object.keys(bundle).length === 0) {
    return false;
  }
  if (!fs.existsSync(authDir)) {
    fs.mkdirSync(authDir, { recursive: true });
  }
  let count = 0;
  for (const [filename, content] of Object.entries(bundle)) {
    if (!filename || filename.includes('..') || filename.includes('/') || filename.includes('\\')) {
      continue;
    }
    fs.writeFileSync(path.join(authDir, filename), String(content), 'utf8');
    count++;
  }
  console.log(`[SupabaseStore] Restored ${count} WhatsApp auth files from Supabase.`);
  return count > 0;
}

/**
 * Backs up local auth_info files to Supabase.
 */
async function backupAuthDirToSupabase(authDir) {
  if (!isSupabaseConfigured()) return false;
  if (!fs.existsSync(authDir)) return false;
  const files = fs.readdirSync(authDir);
  const bundle = {};
  for (const file of files) {
    const full = path.join(authDir, file);
    if (fs.statSync(full).isFile()) {
      bundle[file] = fs.readFileSync(full, 'utf8');
    }
  }
  if (Object.keys(bundle).length === 0) return false;
  return kvSet('wa_auth_bundle', bundle);
}

async function clearAuthInSupabase() {
  if (!isSupabaseConfigured()) return;
  await kvSet('wa_auth_bundle', {});
}

module.exports = {
  isSupabaseConfigured,
  kvGet,
  kvSet,
  restoreAuthDirFromSupabase,
  backupAuthDirToSupabase,
  clearAuthInSupabase,
};
