<p align="center">
  <img src="./branding/rook/icon-256.png" width="80" height="80" alt="Rook icon" />
</p>

<h1 align="center">Rook</h1>

<p align="center">Desktop GUI and CLI for coding agents.</p>

> [!IMPORTANT]
> **Rook is an unofficial fork based on the [T3 Code](https://github.com/pingdotgg/t3code) source code. It is not affiliated with, endorsed by, or maintained by T3 Tools, Inc.**
>
> All T3 trademarks, logos, and branding belong to T3 Tools, Inc. See [`TRADEMARK.md`](./TRADEMARK.md) and [`LICENSE`](./LICENSE).

## What Rook adds on top of upstream

- **Usage-aware model selection & automatic failover:** Tracks provider rate-limit / usage headroom and automatically switches models when limits are reached.
- **Computer use (sandboxed & opt-in host):** Lets coding agents inspect and drive UI workflows inside isolated sandboxes or opt-in host sessions.
- **Independent automated builds & releases:** Continuously syncs with upstream `pingdotgg/t3code` and publishes signed-when-configured Linux, Windows, and macOS desktop builds plus a GitHub Packages CLI on [`Jordan-Hall/rook`](https://github.com/Jordan-Hall/rook/releases).

## Installation

### Desktop app (Linux, Windows, macOS)

Download installers from [GitHub Releases](https://github.com/Jordan-Hall/rook/releases):

- **Linux (`x64`, `arm64`):** AppImage (`Rook-<arch>.AppImage` / `Rook-Nightly-<arch>.AppImage`) and `.deb` packages. Supports automatic updates from `Jordan-Hall/rook`.
- **Windows (`x64`, `arm64`):** NSIS installers (`Rook-<version>-<arch>.exe`). Supports automatic updates from `Jordan-Hall/rook`.
- **macOS (`arm64`, `x64`):** DMG / ZIP archives (`Rook-<version>-<arch>.dmg`).
  - **Unsigned build note:** Fork macOS builds are currently unsigned and unnotarized, so automatic updates do not run on macOS. Download newer releases manually from [GitHub Releases](https://github.com/Jordan-Hall/rook/releases) (and run `xattr -dr com.apple.quarantine "/Applications/Rook.app"` if Gatekeeper blocks first launch).

### CLI (`@jordan-hall/rook`) via GitHub Packages

The CLI launcher package `@jordan-hall/rook` is published to **GitHub Packages** (`https://npm.pkg.github.com`). GitHub Packages requires a GitHub token with `read:packages` even for public packages.

1. Add the scope registry and token to `~/.npmrc`:

```ini
@jordan-hall:registry=https://npm.pkg.github.com
//npm.pkg.github.com/:_authToken=YOUR_GITHUB_TOKEN
```

2. Install and run:

```sh
# Stable
npm install -g @jordan-hall/rook
rook --help

# Nightly
npm install -g @jordan-hall/rook@nightly
```

CLI self-update checks resolve versions from public GitHub Releases on `Jordan-Hall/rook`.

## Fork operations & release pipeline

See [`FORK.md`](./FORK.md) for the upstream sync workflow, versioning scheme, distribution build flags (`T3CODE_DISTRIBUTION=rook`), and optional repository secrets/variables.

## Attribution & license

- Source code is licensed under the [MIT License](./LICENSE), derived from the MIT-licensed source code of [pingdotgg/t3code](https://github.com/pingdotgg/t3code).
- For upstream trademark terms, see [`TRADEMARK.md`](./TRADEMARK.md).
