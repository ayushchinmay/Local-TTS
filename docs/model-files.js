// Cache Storage resolves relative keys against the page or worker URL. After
// the Pages rename, existing voices and model parts still have the old path.
export async function cachedFile(cache, path) {
  if (!cache) return;
  const hit = await cache.match(path);
  if (hit || location.origin !== 'https://ayushchinmay.github.io' ||
      !location.pathname.startsWith('/Local-TTS/')) return hit;
  if (path === 'voice' || path.startsWith('models/')) {
    return cache.match('/neutts-voice-demo/' + path);
  }
}

// Local NeuTTS parts use their content-addressed names. Verify the full
// digest for each third-party Pocket file before using or caching it.
async function matches(bytes, sha256) {
  if (!sha256) return true;
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  return Array.from(digest, x => x.toString(16).padStart(2, '0')).join('') === sha256;
}

export async function part(cacheName, url, size, onBytes, sha256) {
  const cache = await self.caches?.open(cacheName).catch(() => null);
  const kept = await cachedFile(cache, url).catch(() => null);
  if (kept) {
    const bytes = new Uint8Array(await kept.arrayBuffer());
    if (bytes.length === size && await matches(bytes, sha256)) { onBytes(size); return bytes; }
    await cache.delete(url);
  }
  for (let attempt = 0; ; attempt++) {
    let got = 0;
    try {
      const response = await fetch(url, { cache: 'no-store', credentials: 'omit', referrerPolicy: 'no-referrer' });
      if (!response.ok) throw new Error(`the server answered ${response.status}`);
      const bytes = new Uint8Array(size), reader = response.body.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (got + value.length > size) throw new Error('a file is larger than expected');
        bytes.set(value, got);
        got += value.length;
        onBytes(value.length);
      }
      if (got !== size) throw new Error('the connection closed early');
      if (!await matches(bytes, sha256)) throw new Error('the file checksum did not match');
      await cache?.put(url, new Response(bytes)).catch(() => {});   // no room to keep it: use it this once
      return bytes;
    } catch (error) {
      onBytes(-got);
      if (attempt === (sha256 ? 1 : 3)) throw new Error(`The model didn't download: ${error.message}. Check your connection and try again.`);
      await new Promise((r) => setTimeout(r, 800 * 2 ** attempt));
    }
  }
}
