# MelegaSwap V2 Frontend

This repository contains the MelegaSwap V2 frontend and SDK workspace for the [live Melega DEX interface](https://www.melega.finance/swap).

## BNB Smart Chain deployment

The production exchange operates on BNB Smart Chain mainnet (chain ID 56). The [frontend chain configuration](apps/web/src/config/chains.ts) includes BSC. The deployed V2 factory and router for this network are:

| Role | BNB Smart Chain contract |
| --- | --- |
| Factory | [`0xb7E5848e1d0CB457f2026670fCb9BbdB7e9E039C`](https://bscscan.com/address/0xb7E5848e1d0CB457f2026670fCb9BbdB7e9E039C) |
| Router | [`0xc25033218D181b27D4a2944Fbb04FC055da4EAB3`](https://bscscan.com/address/0xc25033218D181b27D4a2944Fbb04FC055da4EAB3) |

If you want to contribute, please refer to the [contributing guidelines](./CONTRIBUTING.md) of this project.

## Documentation

- [Info](doc/Info.md)
- [Cypress tests](doc/Cypress.md)

> Install dependencies using **yarn**

## `Invironment`
<node.js@18.0.0>

## `apps/web`
<details>
<summary>
How to start
</summary>

```sh
yarn
```

start the development server
```sh
yarn dev
```

build with production mode
```sh
yarn build

# start the application after build
yarn start
```
</details>

## `apps/aptos`
<details>
<summary>
How to start
</summary>

```sh
yarn dev:aptos
```
```sh
yarn turbo run build --filter=aptos-web
```
</details>

## `apps/blog`
<details>
<summary>
How to start
</summary>

```sh
yarn dev:blog
```
```sh
yarn turbo run build --filter=blog
```
</details>


## Packages

| Package                                                       | Description                                                                                                            |
|---------------------------------------------------------------|------------------------------------------------------------------------------------------------------------------------|
| [sdk](/packages/swap-sdk)                                     | An SDK for building applications on top of Pancakeswap                                                                 |
| [aptos-swap-sdk](/packages/aptos-swap-sdk)                    | Aptos version of Swap SDK                                                                                              |
| [swap-sdk-core](/packages/swap-sdk-core)                      | Swap SDK Shared code                                                                                                   |
| [wagmi](/packages/wagmi)                                      | Extension for [wagmi](https://github.com/wagmi-dev/wagmi), including bsc chain and binance wallet connector            |
| [awgmi](/packages/awgmi)                                      | connect to Aptos with similar wagmi React hooks.                                                                       |

test
