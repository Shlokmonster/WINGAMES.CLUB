/**
 * Private file storage (match screenshots, KYC documents, deposit proofs).
 *
 * The buckets are private: nobody can open a file from a public link. Players upload into
 * their own folder ("<userId>/..."), the database stores the path, and admins see files
 * through short-lived signed links made here with the service role.
 * Older rows hold full public URLs; those are turned back into paths.
 */
const BUCKETS = { screenshots: 'match-screenshots', kyc: 'kyc-documents', depositProofs: 'deposit-proofs' };
const SIGNED_URL_SECONDS = 15 * 60;

/** "https://…/storage/v1/object/public/<bucket>/<path>" or "<path>" → "<path>" */
function storagePath(bucket, value) {
  if (!value || typeof value !== 'string') return null;
  const marker = `/${bucket}/`;
  if (/^https?:\/\//i.test(value)) {
    const i = value.indexOf(marker);
    if (i === -1) return null;
    return decodeURIComponent(value.slice(i + marker.length).split('?')[0]);
  }
  return value.replace(/^\/+/, '');
}

async function signedUrl(supabase, bucket, value) {
  const path = storagePath(bucket, value);
  if (!path) return null;
  try {
    const { data, error } = await supabase.storage.from(bucket).createSignedUrl(path, SIGNED_URL_SECONDS);
    if (error) return null;
    return data?.signedUrl || null;
  } catch {
    return null;
  }
}

/** A player may only reference files inside their own folder. */
function isOwnPath(userId, path) {
  return typeof path === 'string' && path.startsWith(`${userId}/`) && !path.includes('..') && path.length < 300;
}

module.exports = { BUCKETS, storagePath, signedUrl, isOwnPath };
