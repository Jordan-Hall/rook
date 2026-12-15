# Rook Fork Operations & Release Architecture

> **Unofficial fork of T3 Code; not affiliated with T3 Tools, Inc.**
>
> Rook is built from the MIT-licensed source code of [pingdotgg/t3code](https://github.com/pingdotgg/t3code) and published independently from [Jordan-Hall/rook](https://github.com/Jordan-Hall/rook). See [`README.md`](./README.md) for installation instructions.

## Distribution identity (`T3CODE_DISTRIBUTION`)

Distribution identity is selected at build time via `T3CODE_DISTRIBUTION` (defined in [`packages/shared/src/distribution.ts`](./packages/shared/src/distribution.ts)):

- Unset / empty: upstream `t3code` defaults (kept intact for clean upstream merges and tests).
- `T3CODE_DISTRIBUTION=rook`: selects the Rook identity:
  - Product name: `Rook` (`Rook (Nightly)` on nightly)
  - App ID: `dev.jordanhall.rook` (Linux `StartupWMClass`: `dev.jordanhall.Rook`)
  - Executable & CLI bin: `rook`
  - Artifact prefix: `Rook`
  - npm launcher package: `@jordan-hall/rook` (`https://npm.pkg.github.com`)
  - Release & desktop update feed repository: `Jordan-Hall/rook`
  - Brand assets, icons, DMG backgrounds, and Linux AppStream metainfo: [`branding/rook/`](./branding/rook/)

## Automated upstream sync & releases

- **Sync ([`.github/workflows/fork-sync.yml`](./.github/workflows/fork-sync.yml)):** Runs every 30 minutes (`*/30 * * * *`) and on `workflow_dispatch`. Fetches `https://github.com/pingdotgg/t3code.git` (`main` + tags into isolated `refs/upstream-tags/*`), sets `merge.ours.driver=true` so fork-owned brand files in `.gitattributes` never conflict, and merges `upstream/main` into fork `main`.
  - **Clean merge:** Pushes `main` using `secrets.FORK_SYNC_TOKEN || github.token`, closes any open `upstream-sync-conflict` issue, and dispatches `release.yml` (`channel=nightly`) when `main` advances (unless a release is already active, a mirrored stable tag was just triggered, or `vars.PAUSE_NIGHTLY == 'true'`).
  - **Conflict or blocked push:** Aborts the merge without pushing and opens or updates a single open `upstream-sync-conflict` issue listing the conflicting files or push error.
- **Stable tag mirroring:** Checks `refs/upstream-tags/vX.Y.Z` (exact semver, non-prerelease) merged into fork `main`. Picks only the single newest merged tag that does not already exist on `origin` tags or releases (so historical upstream tags copied at fork creation are never backfilled) and dispatches `release.yml` with `channel=stable` and `version=X.Y.Z`.
- **Release workflow ([`.github/workflows/release.yml`](./.github/workflows/release.yml) & [`.github/workflows/release-desktop.yml`](./.github/workflows/release-desktop.yml)):**
  - Uses standard GitHub-hosted runners (`ubuntu-latest`, `ubuntu-24.04-arm`, `macos-latest`, `windows-latest`, `windows-11-arm`) on non-upstream repositories and builds with `T3CODE_DISTRIBUTION=rook`.
  - Signs/notarizes only when Apple / Azure signing secrets are present; builds unsigned cleanly when absent.
  - Maintains `update-feed/nightly.json` on `Jordan-Hall/rook` for nightly desktop auto-updates.
  - Publishes `@jordan-hall/rook` to GitHub Packages with `GITHUB_TOKEN` (`permissions: packages: write`).
  - Disables upstream-only services (Discord, Vercel, AUR, Cloudflare relay/Clerk production config, mobile/EAS store publishing, OpenAI release notes, and `finalize` version-bump commits) on non-upstream repositories.

## Repository secrets & variables

| Name                                                                                                                                          | Type          | Required?   | Purpose                                                                                                                                                                                             |
| --------------------------------------------------------------------------------------------------------------------------------------------- | ------------- | ----------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Built-in `GITHUB_TOKEN`                                                                                                                       | Automatic     | Built-in    | GitHub Releases, `update-feed/nightly.json`, GitHub Packages (`@jordan-hall/rook`), workflow dispatch, conflict issues, normal `main` sync pushes                                                   |
| `FORK_SYNC_TOKEN`                                                                                                                             | Secret        | Recommended | PAT with `repo` + `workflow` (or fine-grained `contents: write`, `workflows: write`, `actions: write`, `issues: write`) so `fork-sync.yml` can push upstream commits touching `.github/workflows/*` |
| `PAUSE_NIGHTLY`                                                                                                                               | Variable      | Optional    | Set to `true` to pause automatic nightly releases                                                                                                                                                   |
| `CSC_LINK`, `CSC_KEY_PASSWORD`, `APPLE_API_KEY`, `APPLE_API_KEY_ID`, `APPLE_API_ISSUER`, `MACOS_PROVISIONING_PROFILE` (+ var `APPLE_TEAM_ID`) | Secrets / Var | Optional    | Enables macOS code signing and notarization (required for macOS auto-update)                                                                                                                        |
| `AZURE_TENANT_ID`, `AZURE_CLIENT_ID`, `AZURE_CLIENT_SECRET`, `AZURE_TRUSTED_SIGNING_*`                                                        | Secrets       | Optional    | Enables Windows Azure Trusted Signing                                                                                                                                                               |
