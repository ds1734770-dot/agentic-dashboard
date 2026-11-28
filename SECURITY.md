# Security

Delta runs on your own computer and can start terminals and agents that run commands **as you**. Treat access to it like access to your machine.

## Safe defaults
- Listens on `127.0.0.1` only. No default password: the first run asks you to create one.
- Terminals are off for non-local access unless you set `TERMINALS_ALLOW_REMOTE=1` and your own `DASHBOARD_PASSWORD`.
- To use Delta from your phone or another laptop, put it behind a private network such as Tailscale. Don't expose it to the public internet.

## Reporting a vulnerability
Please report it privately through GitHub: **Security → Report a vulnerability** on this repository (or contact the owner directly). Don't post exploit details in a public issue. You will get a reply as soon as the owner can.

## In scope
Authentication and session handling, the Origin check, folder and path restrictions, file uploads, the installer allowlist (`server/installer.js`), and anything that lets a web page or another user run commands or read files they should not.
