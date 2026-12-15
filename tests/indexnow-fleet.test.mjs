import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import {
  auditSite,
  checkPrivateFirewall,
  collectSitemap,
  submitIndexNow,
  verifySampleUrls,
} from "../src/audit.mjs";
import { parseGscSnapshots, summarizeGscTelemetry } from "../src/ranks.mjs";
import { inspectPageMeta, runSeoSweep } from "../src/sweep.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function listen(server) {
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      resolve(`http://127.0.0.1:${server.address().port}`);
    });
  });
}

function closeServer(server) {
  return new Promise((resolve) => server.close(() => resolve()));
}

function walkRepo(dir, files = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === ".git" || entry.name === "node_modules") continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walkRepo(full, files);
    else if (entry.isFile()) files.push(full);
  }
  return files;
}

describe("indexnow-fleet auditor, private firewall, IndexNow, and GSC parser", () => {
  let srv;
  let baseUrl;
  const submittedBatches = [];
  const KEY = "indexnow-test-key-001";

  before(async () => {
    srv = http.createServer(async (req, res) => {
      if (req.url === "/public/" || req.url === "/") {
        res.writeHead(200, { "content-type": "text/html" });
        res.end(
          `<html><head><title>Public Hub</title><meta name="description" content="Public telemetry." /><link rel="canonical" href="${baseUrl}/" /><meta property="og:image" content="/og.png" /><script type="application/ld+json">{"@context":"https://schema.org","@type":"WebSite"}</script></head><body>Public</body></html>`,
        );
        return;
      }
      if (req.url === "/old-alias") {
        res.writeHead(301, { location: `${baseUrl}/` });
        res.end();
        return;
      }
      if (req.url === "/robots.txt") {
        res.writeHead(200, { "content-type": "text/plain" });
        res.end("User-agent: *\nAllow: /\n");
        return;
      }
      if (req.url === "/private/robots.txt") {
        res.writeHead(200, { "content-type": "text/plain" });
        res.end("User-agent: *\nDisallow: /\n");
        return;
      }
      if (req.url === "/llms.txt") {
        res.writeHead(200, { "content-type": "text/plain" });
        res.end("# Test site");
        return;
      }
      if (req.url === "/sitemap.xml") {
        res.writeHead(200, { "content-type": "application/xml" });
        res.end(`<sitemapindex><sitemap><loc>${baseUrl}/sitemap-child.xml</loc></sitemap></sitemapindex>`);
        return;
      }
      if (req.url === "/sitemap-child.xml") {
        res.writeHead(200, { "content-type": "application/xml" });
        res.end(`<urlset><url><loc>${baseUrl}/</loc></url><url><loc>${baseUrl}/robots.txt</loc></url></urlset>`);
        return;
      }
      if (req.url === `/${KEY}.txt`) {
        res.writeHead(200, { "content-type": "text/plain" });
        res.end(KEY);
        return;
      }
      if (req.url === "/indexnow" && req.method === "POST") {
        const chunks = [];
        for await (const c of req) chunks.push(c);
        submittedBatches.push(JSON.parse(Buffer.concat(chunks).toString("utf8")));
        res.writeHead(202).end();
        return;
      }
      res.writeHead(404).end();
    });
    baseUrl = await listen(srv);
  });

  after(async () => {
    await closeServer(srv);
  });

  it("collects nested sitemaps, submits IndexNow batches, and blocks private origins", async () => {
    const sm = await collectSitemap(baseUrl, { baseDelayMs: 5 });
    assert.equal(sm.urls.length, 2);

    const audit = await auditSite(
      { name: "LocalTest", origin: baseUrl, host: "127.0.0.1", verificationId: KEY },
      { live: true, endpoint: `${baseUrl}/indexnow`, fetchOpts: { baseDelayMs: 5 } },
    );
    assert.equal(audit.homeStatus, 200);
    assert.equal(audit.hasOgImage, true);
    assert.equal(audit.indexNow.keyVerified, true);
    assert.equal(audit.indexNow.submitted, 2);
    assert.equal(submittedBatches[0].urlList.length, 2);

    const blocked = await submitIndexNow(
      { name: "PrivateSite", origin: baseUrl, verificationId: KEY },
      [`${baseUrl}/secret`],
      { live: true, endpoint: `${baseUrl}/indexnow`, privateOrigins: [baseUrl], fetchOpts: { baseDelayMs: 5 } },
    );
    assert.equal(blocked.blockedByFirewall, true);
    assert.equal(blocked.submitted, 0);

    const fw = await checkPrivateFirewall([`${baseUrl}/private`], { baseDelayMs: 5 });
    assert.equal(fw.allIntact, true);

    const sample = await verifySampleUrls([`${baseUrl}/`, `${baseUrl}/llms.txt`], {
      concurrency: 2,
      fetchOpts: { baseDelayMs: 5 },
    });
    assert.equal(sample.passed, 2);
  });

  it("verifies 301 redirects, HTML meta/JSON-LD/noindex sweep, and multi-snapshot rank deltas", async () => {
    const sweep = await runSeoSweep({
      origins: [baseUrl],
      redirects: [{ from: `${baseUrl}/old-alias`, toPrefix: `${baseUrl}/` }],
      fetchOpts: { baseDelayMs: 5 },
    });
    assert.equal(sweep.ok, true);
    assert.equal(sweep.redirectResults[0].status, 301);
    assert.equal(sweep.pageResults[0].validJsonLdCount, 1);

    const noindexCheck = inspectPageMeta(`${baseUrl}/`, '<title>X</title><meta name="robots" content="noindex" />', baseUrl);
    assert.equal(noindexCheck.hasNoindex, true);
    assert.equal(noindexCheck.ok, false);

    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "idx-gsc-"));
    try {
      fs.writeFileSync(
        path.join(tmp, "01.csv"),
        'Date,Search query,Clicks,Impressions,CTR,Avg_Position\n2026-12-01,"local widget benchmark",24,400,6%,4.0\n',
        "utf8",
      );
      fs.writeFileSync(
        path.join(tmp, "02.json"),
        JSON.stringify({ rows: [null, { query: "local widget benchmark", clicks: 35, impressions: 500, position: 1.0 }, { query: "another   query", clicks: 5, impressions: 50, position: 4.2 }] }),
        "utf8",
      );
      const parsed = parseGscSnapshots(tmp);
      assert.equal(parsed.files.length, 2);
      const summary = summarizeGscTelemetry(parsed, 100);
      assert.equal(summary.verified_rank_1_terms, 1);
      assert.equal(summary.verified_top_10_terms, 2);
      assert.equal(summary.total_clicks, 40);
      assert.equal(summary.rank_deltas.compared, true);
      assert.equal(summary.rank_deltas.improved, 1);
      assert.equal(summary.rank_deltas.newEntries, 1);
      assert.equal(summary.rank_deltas.topMovers[0].delta, 3);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("repo hygiene: zero em/en-dashes, home paths, or secrets", () => {
    const secretRe =
      /(?:\x2fUsers\x2f[A-Za-z0-9._-]+|\b100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d+\.\d+\b|\b(?:sk_live|sk_test|gho_|ghp_|xoxb-|AKIA)[A-Za-z0-9_-]{8,}\b)/;
    for (const file of walkRepo(ROOT)) {
      const text = fs.readFileSync(file, "utf8");
      assert.ok(!text.includes("\u2014") && !text.includes("\u2013"), `Banned dash in ${file}`);
      const m = secretRe.exec(text);
      if (m !== null) {
        assert.fail(`Disallowed literal ${m[0]} found in ${file}`);
      }
    }
  });
});
