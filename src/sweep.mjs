/**
 * Multi-domain SEO HTML meta, canonical, OpenGraph, JSON-LD, noindex, and 301 redirect sweep.
 */

import { fetchWithRetry } from "./audit.mjs";

function extractTagAttr(html, regex) {
  const m = String(html || "").match(regex);
  return m ? m[1].trim() : "";
}

export function inspectPageMeta(url, html, expectedOrigin = "") {
  const doc = String(html || "");
  const titleMatch = doc.match(/<title[^>]*>([^<]+)<\/title>/i);
  const title = titleMatch ? titleMatch[1].trim() : "";
  const description =
    extractTagAttr(doc, /<meta[^>]+name=["']description["'][^>]+content=["']([^"']+)["']/i) ||
    extractTagAttr(doc, /<meta[^>]+content=["']([^"']+)["'][^>]+name=["']description["']/i);
  const canonical =
    extractTagAttr(doc, /<link[^>]+rel=["']canonical["'][^>]+href=["']([^"']+)["']/i) ||
    extractTagAttr(doc, /<link[^>]+href=["']([^"']+)["'][^>]+rel=["']canonical["']/i);
  const ogImage =
    extractTagAttr(doc, /<meta[^>]+property=["']og:image["'][^>]+content=["']([^"']+)["']/i) ||
    extractTagAttr(doc, /<meta[^>]+content=["']([^"']+)["'][^>]+property=["']og:image["']/i);
  const robotsMeta =
    extractTagAttr(doc, /<meta[^>]+name=["']robots["'][^>]+content=["']([^"']+)["']/i) || "";
  const hasNoindex = /\bnoindex\b/i.test(robotsMeta);

  const jsonLdBlocks = [...doc.matchAll(/<script[^>]+type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)];
  let validJsonLdCount = 0;
  const jsonLdErrors = [];
  for (const blk of jsonLdBlocks) {
    try {
      JSON.parse(blk[1].trim());
      validJsonLdCount += 1;
    } catch (err) {
      jsonLdErrors.push(err.message);
    }
  }

  const canonicalMatchesOrigin = !expectedOrigin || !canonical || canonical.startsWith(expectedOrigin);
  return {
    url,
    hasTitle: Boolean(title),
    title,
    hasDescription: Boolean(description),
    canonical,
    canonicalMatchesOrigin,
    hasOgImage: Boolean(ogImage),
    hasNoindex,
    validJsonLdCount,
    jsonLdErrors,
    ok: Boolean(title) && Boolean(description) && !hasNoindex && canonicalMatchesOrigin && jsonLdErrors.length === 0,
  };
}

export async function verifyRedirects(redirectSpecs = [], fetchOpts = {}) {
  const results = [];
  for (const spec of redirectSpecs) {
    const res = await fetchWithRetry(spec.from, { method: "GET", redirect: "manual" }, fetchOpts).catch((e) => ({ status: 0, error: e.message, headers: new Headers() }));
    await res.body?.cancel?.().catch(() => {});
    const status = res.status || 0;
    const location = res.headers?.get?.("location") || "";
    const ok = (status === 301 || status === 308) && location.startsWith(spec.toPrefix);
    results.push({ from: spec.from, toPrefix: spec.toPrefix, status, location, ok });
  }
  return results;
}

export async function runSeoSweep({ origins = [], redirects = [], fetchOpts = {} } = {}) {
  const redirectResults = await verifyRedirects(redirects, fetchOpts);
  const pageResults = [];
  for (const origin of origins) {
    const clean = origin.replace(/\/+$/, "");
    const res = await fetchWithRetry(`${clean}/`, {}, fetchOpts).catch((e) => ({ ok: false, status: 0, error: e.message }));
    if (!res.ok) {
      await res.body?.cancel?.().catch(() => {});
      pageResults.push({ url: `${clean}/`, status: res.status || 0, ok: false });
      continue;
    }
    const html = await res.text();
    const meta = inspectPageMeta(`${clean}/`, html, clean);
    pageResults.push({ ...meta, status: res.status });
  }
  return {
    ok: redirectResults.every((r) => r.ok) && pageResults.every((p) => p.ok),
    redirectResults,
    pageResults,
  };
}
