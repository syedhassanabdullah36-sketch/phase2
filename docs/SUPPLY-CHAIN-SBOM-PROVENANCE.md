# DISTROVA — SBOM, Build Provenance & Artifact Integrity

**Policy:** `docs/supply-chain-integrity-policy.json` (`f1.26.v1`)  
**Predecessors:** F1.13 (Dependency Governance), F1.17 (Toolchain Registry), F1.25 (Dependency Vulnerability & License Controls)

## Overview

DISTROVA produces three machine-readable, zero-dependency supply-chain artifacts without adding packages or altering `bun.lock`:

1. **`docs/sbom.cdx.json`** — CycloneDX `1.5` JSON Software Bill of Materials covering declared, locked, installed, and bundled/runtime-referenced dependencies.
2. **`docs/build-provenance.json`** — Honest build provenance record capturing source identity, build command, toolchain versions, lockfile identity, timestamp, build result, and unsupported capability flags.
3. **`docs/artifact-manifest.json`** — SHA-256 integrity manifest covering every actual production output inside `dist/` plus a deterministic `manifestRootSha256`.

## Dependency Evidence Classifications

| Classification | Source | Meaning |
| --- | --- | --- |
| `DECLARED` | `package.json` | Direct `dependencies` and `devDependencies` declared by the root package. |
| `LOCKED` | `bun.lock` | Resolved versions, dependency edges, and `sha512` integrity hashes in `bun.lock`. |
| `INSTALLED` | `node_modules` | Physically installed packages on the host platform (`linux-x64`) with local `package.json` license evidence. |
| `BUNDLED_OR_RUNTIME_REFERENCED` | `dist/` + static imports | Packages confirmed inside client bundles (`dist/assets/*.js`) or referenced externally by `dist/server.js`. |

## Commands & Update Governance

- Generate / refresh after a verified build: `npm run sbom:generate`
- Validate policy, SBOM, provenance, and `dist/` hashes: `npm run verify:supply-chain`
- Cascade check: automatically executed by `npm run verify:architecture` under rule `SUPPLY_CHAIN`.

Never hand-edit generated files. Regenerate them via `npm run sbom:generate` whenever `package.json`, `bun.lock`, build inputs, toolchain versions, or `dist/` outputs change.

## Secret Safety & Honest Limitations

- No environment variable dumps, `.env` values, secrets, or user emails are ever written to the SBOM, provenance record, or artifact manifest.
- Because `.git` is absent (`NO_GIT_REPO`, `OD-IR-10`), source identity uses `commitSha: null` paired with a deterministic SHA-256 digest of build-input files (`LOCAL_SOURCE_TREE_DIGEST_NO_GIT`).
- Cryptographic signing (`cosign`/GPG keyring), SLSA/in-toto attestation, CI provenance, remote transparency logs (Rekor/Fulcio), and independent cross-environment reproducible builds are **not** implemented and are explicitly marked `false`.
- Open gaps are tracked honestly as `SC-GAP-01` through `SC-GAP-07` in `docs/supply-chain-integrity-policy.json`.
