# BSC ERC-4337 Post-Quantum Wallet Demo

[中文](README_CN.md)

Create a post-quantum wallet on BSC and send the `U` token with an ERC-4337 UserOperation. The demo supports ML-DSA-65 and SLH-DSA-SHA2-128s. Gas is paid in BNB.

## Overall architecture

![BSC ERC-4337 post-quantum wallet architecture](assets/pq-wallet-flow.svg)

## Component requirements

1. **PQC wallet.** Use the demo as a reference for PQ key management and UserOperation signing. Adapt the factory and account contracts to your project's needs.
2. **ERC-4337 bundler.** Use a bundler that recognizes the BSC precompiles. Raise its UserOperation size limit for SLH-DSA-SHA2-128s.
3. **BSC validator network.** Run validators that support the PQ precompiles with Hooke active. [BEP-736](https://github.com/bnb-chain/BEPs/pull/743), [Geth-BSC](https://github.com/bnb-chain/bsc/pull/3927), [Reth-BSC](https://github.com/bnb-chain/reth-bsc/pull/687)

> The wallet verifies signatures through the precompiles at `0x71` (ML-DSA-65) and `0x72` (SLH-DSA-SHA2-128s). Before Hooke activates, these addresses have no code and every UserOperation fails validation, so the demo only runs on a network where Hooke is active.

## Testnet environment

| Item | Value |
| --- | --- |
| Network | BSC Chapel Testnet (chain ID `97`), Hooke active |
| `U` token | [`0xcE24439F2D9C6a2289F741120FE202248B666666`](https://testnet.bscscan.com/address/0xcE24439F2D9C6a2289F741120FE202248B666666) (18 decimals) |
| EntryPoint v0.8 | [`0x4337084D9E255Ff0702461CF8895CE9E3b5Ff108`](https://testnet.bscscan.com/address/0x4337084D9E255Ff0702461CF8895CE9E3b5Ff108) (already deployed) |
| Bundler | `https://bsc-megafuel-testnet.nodereal.io/4337/bundler` |
| PQAccountFactory | Deploy your own (see below) |

## Prerequisites

- Node.js 20.19 or later.
- A BSC Testnet HTTPS RPC (for example Alchemy or NodeReal) and an HTTPS bundler endpoint. URLs must not contain `user:pass@`.
- A throwaway testnet account that holds:
  - enough tBNB to deploy the factory, plus about 0.02 tBNB of gas reserve per demo run;
  - at least 1 `U`. Each run sends 1 `U` to the new wallet, which then sends it to a random address.
- Scripts sign locally with a private key and submit via `eth_sendRawTransaction`, so no self-hosted node is needed. Pass keys through environment variables only. Never write them to a file or commit them, and never use an account that holds real assets.
- The node behind your RPC must already run Hooke. Otherwise `eth_estimateGas` and `eth_call` cannot recognize the precompiles. Test your RPC to confirm.

## Quick start

Run all commands from the repository root.

### 1. Install dependencies and compile

```sh
npm ci --prefix contract
npm run compile --prefix contract
npm ci --prefix wallet
```

Output goes to `contract/build/`: the `.abi` and `.bin` files for `PQAccountFactory` and `PQAccount`. `wallet/demo.mjs` reads these ABIs, so **recompile after any contract change**.

### 2. Deploy PQAccountFactory

EntryPoint is already deployed on the testnet, so there is no need to deploy it again.

```sh
export BSC_RPC_URL=https://<your-bsc-testnet-rpc>
export DEPLOYER_PRIVATE_KEY=0x...
export ENTRY_POINT_ADDRESS=0x4337084D9E255Ff0702461CF8895CE9E3b5Ff108

export FACTORY_ADDRESS=$(node contract/deploy-factory.mjs)
printf '%s\n' "$FACTORY_ADDRESS"
```

The contract address goes to stdout and the transaction hash to stderr. The script verifies that the factory is bound to the expected EntryPoint and SenderCreator, and exits with an error otherwise.

> The factory embeds the `PQAccount` bytecode. Whenever `PQAccount` changes, recompile and deploy a new factory. An old factory keeps creating old wallets.

### 3. Run the demo

```sh
export ENTRY_POINT_ADDRESS=0x4337084D9E255Ff0702461CF8895CE9E3b5Ff108
export FACTORY_ADDRESS=0x<factory address from the previous step>
export BSC_RPC_URL=https://<your-bsc-testnet-rpc>
export BUNDLER_RPC_URL=https://bsc-megafuel-testnet.nodereal.io/4337/bundler
export FUNDER_PRIVATE_KEY=0x...
# export TOKEN_ADDRESS=0x...   # optional, defaults to U from the table above

npm run demo --prefix wallet -- ml-dsa-65
npm run demo --prefix wallet -- slh-dsa-sha2-128s
```

## Demo flow

1. **Generate a PQ key pair.** Create a fresh key pair and compute the public key hash. The private key stays in memory.
2. **Predict the wallet address.** Call `PQAccountFactory.getAddress` to get the CREATE2 address.
3. **Fund the predicted address.** Send 0.02 tBNB for gas and 1 `U`. The wallet is not deployed yet (`code = 0x`).
4. **Create the wallet.** Submit a UserOperation with `factory` and `factoryData`. EntryPoint deploys the wallet through SenderCreator. The demo checks the `AccountDeployed` event, the deployed code, and the nonce.
5. **Transfer `U`.** Submit a UserOperation that calls `PQAccount.execute(U, 0, transfer(recipient, 1 U))`.
6. **Verify.** The recipient's `U` balance increases by exactly 1 and the wallet nonce is 2.

For both UserOperations the demo estimates gas and signs, then submits to the bundler and waits for the receipt. The signature field contains the PQ public key followed by the PQ signature over `userOpHash`.

Expected output:

```
Scheme ml-dsa-65
Predicted wallet 0x...
Funded undeployed wallet 0x... with 0.02 BNB for gas in 0x... (code = 0x)
Funded undeployed wallet 0x... with 1 U in 0x...
Created 0x... in 0x... (UserOperation 0x..., N bytes)
Sent 1 U to 0x... in 0x... (UserOperation 0x..., N bytes)
```

Inspect the transactions on [BscScan Testnet](https://testnet.bscscan.com). The wallet's `U` transfer appears under Token Transfers.

## Gas and `U` transfers

- The bundler pays for the outer transaction. EntryPoint charges the wallet's deposit.
- During validation the wallet tops up that deposit from its own BNB balance, and unused prefund stays in the deposit. The wallet must therefore hold BNB. Once the 0.02 tBNB is used up, fund it again.
- `execute(target, value, data)` can only be called by EntryPoint after the PQ signature is verified. It can call any contract, so besides transferring `U` it can also be used for `approve`, batched calls, and so on.
- To change the transfer amount, edit `TRANSFER_AMOUNT` in `wallet/demo.mjs` (default `parseUnits("1", 18)`).

## Troubleshooting

| Error | Cause and fix |
| --- | --- |
| `must be an HTTPS URL` | The RPC and bundler must use HTTPS and must not contain a username or password. |
| `Funder ... holds X U; 1 required` | The account has too little `U`. Fund it first. |
| `Expected U to use 18 decimals` | `TOKEN_ADDRESS` points to a different token, or the address is wrong. |
| `The factory uses a different EntryPoint` | `FACTORY_ADDRESS` is bound to an EntryPoint other than `ENTRY_POINT_ADDRESS`. Redeploy the factory. |
| `Funding U was not confirmed` | The balance change after the transfer is not exactly 1 `U`. The token may charge a transfer fee or have blocklist logic. |
| `UserOperation failed` | The wallet lacks `U`, or the token rejected the transfer. `PQAccount.execute` bubbles up the target's revert reason, so check the bundler's error message. |
| SLH-DSA UserOperation rejected by the bundler | It exceeds the bundler's size limit (8,192 bytes by default). Raise the limit. |
| `verificationGasLimit` too low when creating the wallet | A self-hosted bundler may need to allow 500,000 or more. See the [ERC-7562 limits](https://eips.ethereum.org/EIPS/eip-7562#limitations). |

## Disclaimer

This is demo code and has not been audited. Do not use it on mainnet or with real assets.
