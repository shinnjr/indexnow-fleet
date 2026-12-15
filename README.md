# indexnow-fleet

Multi-domain SEO, `llms.txt`, sitemap health auditor, IndexNow bulk submitter, private-domain firewall checker, and Search Console snapshot parser.

Zero npm dependencies. Built on Node.js 20+ stdlib (`node:fs`, native `fetch`).

## Features

- **Fleet-wide health audit:** Checks homepage latency, `og:image`, `robots.txt`, `llms.txt`, and nested `<sitemapindex>` shard counts across all configured domains.
- **Verified IndexNow push (`--live`):** Verifies each host's IndexNow key file first, then batches URLs (up to 10,000 per request) with exponential backoff on 429/5xx.
- **Private-domain firewall:** Confirms internal/private origins return HTTP 401/403 or `Disallow: /` in `robots.txt` and refuses to submit them to IndexNow.
- **Honest Search Console / Bing snapshot parser:** Reads exported CSV and JSON reports to track real rank-1, top-3, and top-10 queries with zero synthetic numbers.

## Quickstart

```bash
git clone https://github.com/shinnjr/indexnow-fleet.git
cd indexnow-fleet
chmod +x bin/indexnow-fleet.mjs

# Dry-run audit (safe default)
node ./bin/indexnow-fleet.mjs --config examples/fleet.example.json

# Live IndexNow submission
node ./bin/indexnow-fleet.mjs --config fleet.json --live
```

## Verification

```bash
npm test
```

## License

All Rights Reserved (Source-Available, View-Only). See [LICENSE](LICENSE).
