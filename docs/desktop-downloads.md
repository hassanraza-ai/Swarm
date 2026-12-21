# Swarm desktop preview

Swarm’s desktop preview packages include the app runtime. These are **unsigned development builds**, not signed production installers. Live Codex agent work requires Git and a separate Codex CLI sign-in; the [fixture mode](setup.md#start-the-local-app) can be tried without a provider account.

## Download and open

1. **Sign in to GitHub** and open the [verified desktop build](https://github.com/hassanraza-ai/Swarm/actions/runs/47681119242#artifacts).
2. In **Artifacts**, select your platform. Extract the downloaded archive, then open the package below.

| Platform | GitHub artifact | Package inside |
| --- | --- | --- |
| Ubuntu or Debian x64 | `swarm-desktop-Linux-X64` | `Swarm-0.1.0-linux-amd64.deb` |
| Windows x64 | `swarm-desktop-Windows-X64` | `Swarm-0.1.0-win-x64.exe` |
| Apple Silicon macOS | `swarm-desktop-macOS-ARM64` | `Swarm-0.1.0-mac-arm64.zip` (extract it to open the app) |

Actions artifacts require [a GitHub sign-in](https://docs.github.com/en/actions/how-tos/manage-workflow-runs/download-workflow-artifacts), even for a public repository. These archives are scheduled to expire on 6 March 2027. If they're unavailable, choose a successful run on the [Desktop workflow page](https://github.com/hassanraza-ai/Swarm/actions/workflows/desktop.yml). If your system policy blocks unsigned software, use the [local browser build](setup.md#start-the-local-app) instead.

If you use an authenticated GitHub CLI, this extracts the Linux package from the Actions archive:

```sh
gh run download 47681119242 --repo hassanraza-ai/Swarm --name swarm-desktop-Linux-X64
```

For Windows or macOS, replace the artifact name with the corresponding value in the table.

## Build verification

Run [47681119242](https://github.com/hassanraza-ai/Swarm/actions/runs/47681119242#artifacts) built commit [`fcdbeaa`](https://github.com/hassanraza-ai/Swarm/commit/fcdbeaaecbc4675e147ce2f2292fe1fc42ef6761). Linux packaging and the desktop smoke test passed; Windows and macOS passed packaging. All three downloaded Actions archives matched GitHub’s SHA-256 digests. The **extracted packages** have these distinct SHA-256 digests:

| Package | SHA-256 |
| --- | --- |
| `Swarm-0.1.0-linux-amd64.deb` | `756775a94f8d62a4ad46ad0ad8d0546de6d13f0a5b284cf05ff17228ead2d8c3` |
| `Swarm-0.1.0-win-x64.exe` | `16016ac78f955ff989fba4c254dbe6418b44d2ddf40b25d18167e0967a1db03c` |
| `Swarm-0.1.0-mac-arm64.zip` | `60e3c9a832a67804b6a4bd4034b4d38eb4ed1f425aecd42dde1886558d3dfe21` |
