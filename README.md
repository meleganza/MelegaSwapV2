<p align="center">
  <img src="apps/web/public/logo.png" alt="Melega logo" width="120" />
</p>

<h1 align="center">Melega DEX</h1>

<p align="center">
  Open-source frontend and SDK workspace for <a href="https://www.melega.finance/">Melega DEX</a>, the decentralized exchange of the Melega Ecosystem.
</p>

<p align="center">
  <a href="https://www.melega.finance/">Launch App</a> ·
  <a href="https://melega.ai/">Melega Ecosystem</a> ·
  <a href="CONTRIBUTING.md">Contributing</a> ·
  <a href="SECURITY.md">Security</a>
</p>

---

## Overview

This repository contains the source code of the Melega DEX web application and the shared packages it is built on. Melega DEX lets users swap tokens, add and manage liquidity, and use farms and pools, with a focus on BNB Chain and multichain access across the Melega Ecosystem.

## Features

- **Swap**: token swaps through the Melega smart router.
- **Liquidity**: add, manage and remove liquidity positions.
- **Farms and pools**: yield products and staking pools.
- **Bridge**: cross-chain transfers (MARCO Bridge).
- **Project listing and discovery**: list and discover projects on Melega DEX.
- **Analytics**: token, pair and pool information pages.

## Repository structure

| Path | Description |
|---|---|
| `apps/web` | The live Melega DEX web application (Next.js), deployed at [www.melega.finance](https://www.melega.finance/) |
| `apps/next-gen` | Isolated shell for the Next Gen beta; not the live DEX |
| `packages/` | Shared libraries: swap SDK, smart router, farms, UI kit, wallet connectors, token lists, hooks and utilities |
| `contracts/` | Solidity contracts used by the DEX (smart router wrappers, SmartSwap executors, farm factory, token creation, liquidity building) |
| `docs/`, `doc/` | Technical documentation |
| `scripts/` | Build, maintenance and certification scripts |

## Getting started

### Requirements

- Node.js >= 16 (the CI certification workflow uses Node 24)
- Yarn (workspace monorepo managed with Turborepo)

### Install and run

```sh
git clone https://github.com/meleganza/MelegaSwapV2.git
cd MelegaSwapV2
yarn
yarn dev
```

The web app starts from `apps/web`.

### Build

```sh
yarn build
yarn start
```

### Checks

```sh
yarn lint
yarn typecheck
```

## Contributing

Contributions are welcome. Please read [CONTRIBUTING.md](CONTRIBUTING.md) before opening a pull request, and use the issue templates for bug reports and feature requests.

## Security

Please do **not** report security vulnerabilities through public issues. See [SECURITY.md](SECURITY.md) for private disclosure instructions.

## Credits and license

Melega DEX is built on open-source work from [PancakeSwap](https://github.com/pancakeswap/pancake-frontend) and is distributed under the **GNU General Public License v3.0**. See [LICENSE](LICENSE) for the full license text.
