# Security Policy

## Supported Versions

Only the latest release receives security patches. Always keep your deployment up to date.

| Version        | Supported          |
| -------------- | ------------------ |
| Latest release | :white_check_mark: |
| Older versions | :x:                |

## Reporting a Vulnerability

**Please do NOT report security vulnerabilities through public Issues.**

If you discover a vulnerability in NextList, report it privately through one of:

- **GitHub Private Security Advisory** (preferred): open the repository's _Security → Advisories → New draft security advisory_
- Contact a maintainer privately in the project's discussion/contact channel

Please include as much of the following as possible:

- A description of the vulnerability and its potential impact
- The affected version(s) and platform (Cloudflare Workers / EdgeOne / ESA / Vercel / Lambda / Node)
- Step-by-step reproduction steps
- Proof-of-concept code or screenshots (if applicable)
- Suggested mitigation or fix (optional but appreciated)

## Security Best Practices for Users

- Change the default admin credentials immediately; remove `ADMIN_PASSWORD` from `wrangler.toml` once the instance is initialized.
- Set a strong `JWT_SECRET` (≥ 32 random characters) as a Worker secret instead of leaving it unset.
- Serve over HTTPS only; enable the platform's WAF / rate limiting where available.
- Keep the storage bindings (KV / D1) private; never commit namespace ids together with tokens.
- Review `public_data/` and backups before uploading them anywhere.
