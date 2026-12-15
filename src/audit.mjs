/**
 * Multi-domain SEO, llms.txt, sitemap, IndexNow, and private-domain firewall engine.
 */

export const DEFAULT_INDEXNOW_ENDPOINT = "https://api.indexnow.org/IndexNow";
export const MAX_URLS_PER_BATCH = 10000;

export async function fetchWithRetry(
  url,
  init = {},
  { retries = 2, baseDelayMs = 350, timeoutMs = 12000 } = {},
) {
  let lastErr;
  for (let attempt = 0; attempt <= retries; attempt += 1) {
    try {
      const res = await fetch(url, {
        ...init,
        redirect: "follow",
        signal: AbortSignal.timeout(timeoutMs),
      });
      if ([429, 502, 503, 504].includes(res.status) && attempt < retries) {
        await res.body?.cancel().catch(() => {});
        await new Promise((r) => setTimeout(r, baseDelayMs * (attempt + 1)));
        continue;
      }
      return res;
    } catch (err) {
      lastErr = err;
      if (attempt < retries) {
        await new Promise((r) => setTimeout(r, baseDelayMs * (attempt + 1)));
      }
    }
  }
  throw lastErr;
}

export function extractLocs(xml) {
  return [...String(xml).matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) =>
    m[1].trim(),
  );
}

export async function collectSitemap(origin, fetchOpts = {}) {
  const cleanOrigin = origin.replace(/\/+$/, "");
  const res = await fetchWithRetry(`${cleanOrigin}/sitemap.xml`, {}, fetchOpts);
  if (!res.ok) {
    await res.body?.cancel().catch(() => {});
    return { status: res.status, urls: [], childCounts: {}, emptyChildren: [] };
  }
  const xml = await res.text();
  if (/<sitemapindex\b/i.test(xml)) {
    const children = extractLocs(xml);
    const childCounts = {};
    const emptyChildren = [];
    const all = [];
    for (const child of children) {
      const cRes = await fetchWithRetry(child, {}, fetchOpts);
      if (!cRes.ok) {
        await cRes.body?.cancel().catch(() => {});
        childCounts[child] = -cRes.status;
        continue;
      }
      const cXml = await cRes.text();
      const locs = extractLocs(cXml);
      childCounts[child] = locs.length;
      if (locs.length === 0) emptyChildren.push(child);
      all.push(...locs);
    }
    return {
      status: res.status,
      urls: [...new Set(all)],
      childCounts,
      emptyChildren,
    };
  }
  return {
    status: res.status,
    urls: [...new Set(extractLocs(xml))],
    childCounts: {},
    emptyChildren: [],
  };
}

export async function submitIndexNow(
  site,
  urls,
  {
    live = false,
    endpoint = DEFAULT_INDEXNOW_ENDPOINT,
    privateOrigins = [],
    fetchOpts = {},
  } = {},
) {
  const cleanOrigin = site.origin.replace(/\/+$/, "");
  const privSet = new Set(privateOrigins.map((p) => p.replace(/\/+$/, "").toLowerCase()));
  if (privSet.has(cleanOrigin.toLowerCase())) {
    return {
      keyVerified: false,
      keyStatus: 0,
      submitted: 0,
      batches: 0,
      blockedByFirewall: true,
      note: "Refused IndexNow submission for private origin",
    };
  }

  const keyLocation = `${cleanOrigin}/${site.verificationId}.txt`;
  const keyRes = await fetchWithRetry(keyLocation, {}, fetchOpts);
  const keyBody = keyRes.ok ? (await keyRes.text()).trim() : "";
  const keyVerified = keyRes.ok && keyBody === site.verificationId;

  if (!keyVerified) {
    return {
      keyVerified: false,
      keyStatus: keyRes.status,
      submitted: 0,
      batches: 0,
      note: `Key file missing or mismatched at ${keyLocation}`,
    };
  }

  if (!live || urls.length === 0) {
    return {
      keyVerified: true,
      keyStatus: keyRes.status,
      submitted: 0,
      readyUrls: urls.length,
      batches: Math.ceil(urls.length / MAX_URLS_PER_BATCH),
      note: live ? "No URLs to submit" : "Dry-run verified",
    };
  }

  let submitted = 0;
  let batches = 0;
  let lastStatus = 0;
  for (let i = 0; i < urls.length; i += MAX_URLS_PER_BATCH) {
    const chunk = urls.slice(i, i + MAX_URLS_PER_BATCH);
    const res = await fetchWithRetry(
      endpoint,
      {
        method: "POST",
        headers: { "Content-Type": "application/json; charset=utf-8" },
        body: JSON.stringify({
          host: site.host || new URL(cleanOrigin).host,
          key: site.verificationId,
          keyLocation,
          urlList: chunk,
        }),
      },
      fetchOpts,
    );
    lastStatus = res.status;
    await res.text().catch(() => {});
    if (![200, 202].includes(res.status)) {
      return {
        keyVerified: true,
        keyStatus: keyRes.status,
        submitted,
        batches,
        httpStatus: res.status,
        ok: false,
      };
    }
    submitted += chunk.length;
    batches += 1;
  }

  return {
    keyVerified: true,
    keyStatus: keyRes.status,
    submitted,
    batches,
    httpStatus: lastStatus,
    ok: true,
  };
}

export async function auditSite(site, opts = {}) {
  const cleanOrigin = site.origin.replace(/\/+$/, "");
  const t0 = Date.now();
  const homeRes = await fetchWithRetry(cleanOrigin, {}, opts.fetchOpts);
  const homeMs = Date.now() - t0;
  const homeHtml = homeRes.ok ? await homeRes.text() : "";

  const robotsRes = await fetchWithRetry(`${cleanOrigin}/robots.txt`, {}, opts.fetchOpts);
  const robotsBody = robotsRes.ok ? await robotsRes.text() : "";
  const llmsRes = await fetchWithRetry(`${cleanOrigin}/llms.txt`, {}, opts.fetchOpts);
  await llmsRes.body?.cancel().catch(() => {});
  const sitemap = await collectSitemap(cleanOrigin, opts.fetchOpts);
  const indexNow = await submitIndexNow(site, sitemap.urls, opts);

  return {
    name: site.name || cleanOrigin,
    origin: cleanOrigin,
    homeStatus: homeRes.status,
    homeMs,
    robotsStatus: robotsRes.status,
    robotsDisallowAll: /Disallow:\s*\/\s*(?:\r?\n|$)/i.test(robotsBody),
    llmsStatus: llmsRes.status,
    sitemapStatus: sitemap.status,
    sitemapUrls: sitemap.urls.length,
    emptyChildSitemaps: sitemap.emptyChildren,
    hasOgImage: /property=["']og:image["']/i.test(homeHtml),
    indexNow,
  };
}

export async function checkPrivateFirewall(privateOrigins = [], fetchOpts = {}) {
  const checks = [];
  for (const raw of privateOrigins) {
    const clean = String(raw || "").replace(/\/+$/, "");
    if (!clean) continue;
    try {
      const res = await fetchWithRetry(`${clean}/robots.txt`, {}, fetchOpts);
      const body = await res.text();
      const intact = res.status === 401 || res.status === 403 || /Disallow:\s*\//i.test(body);
      checks.push({ origin: clean, status: res.status, firewallIntact: intact });
    } catch (err) {
      checks.push({
        origin: clean,
        status: 0,
        firewallIntact: false,
        error: String(err?.message || err),
      });
    }
  }
  return {
    checked: checks.length,
    allIntact: checks.every((c) => c.firewallIntact),
    checks,
  };
}

export async function verifySampleUrls(
  urls,
  { sampleSize = 40, concurrency = 6, fetchOpts = {} } = {},
) {
  const uniq = [...new Set(urls)].slice(0, sampleSize);
  const results = new Array(uniq.length);
  const workerCount = Math.max(1, Math.min(Number(concurrency) || 6, uniq.length || 1));
  let nextIdx = 0;

  const worker = async () => {
    while (nextIdx < uniq.length) {
      const idx = nextIdx;
      nextIdx += 1;
      const u = uniq[idx];
      try {
        const res = await fetchWithRetry(
          u,
          { method: "HEAD" },
          { timeoutMs: 10000, ...fetchOpts },
        );
        await res.body?.cancel().catch(() => {});
        results[idx] = { url: u, status: res.status, ok: res.status === 200 };
      } catch (err) {
        results[idx] = { url: u, status: 0, ok: false, error: String(err?.message || err) };
      }
    }
  };

  await Promise.all(Array.from({ length: workerCount }, () => worker()));
  return {
    checked: results.length,
    passed: results.filter((r) => r.ok).length,
    failed: results.filter((r) => !r.ok),
  };
}
