# PQ wallet demo

## Run

Run from the repository root. Follow the [deployment guide](../contract/README.md) to set `ENTRY_POINT_ADDRESS` and `FACTORY_ADDRESS`. Set `BSC_RPC_URL` and `BUNDLER_RPC_URL` to HTTPS endpoints, and connect the bundler to the same BSC network and EntryPoint.

If the bundler traces validation, configure its tracer to recognize BSC precompiles `0x71` and `0x72`. For local testing, allow packed SLH-DSA-SHA2-128s UserOperations larger than 8,192 bytes and, if needed, a wallet deployment with a `verificationGasLimit` of 500,000 or more. [ERC-7562 limits](https://eips.ethereum.org/EIPS/eip-7562#limitations)

```sh
export ENTRY_POINT_ADDRESS FACTORY_ADDRESS
npm ci --prefix wallet
npm run demo --prefix wallet -- ml-dsa-65
npm run demo --prefix wallet -- slh-dsa-sha2-128s
```

- `FUNDER_PRIVATE_KEY` signs the funding transactions locally. Use a throwaway testnet key.
- `BSC_RPC_URL` is the BSC Testnet HTTPS RPC.
- `BUNDLER_RPC_URL` is the bundler HTTPS endpoint.
- `TOKEN_ADDRESS` defaults to the BSC Testnet `U` token (`0xcE24…6666`, 18 decimals).
- The funder account needs tBNB (for gas) and at least 1 `U` for the initial transfers.

## Wallet flow

1. [**Generate a PQ key pair.**](pq.mjs#L10 "generatePQSigner") Generate a fresh key pair and compute the public key hash used by the account. The private key stays in memory.
2. [**Predict the address.**](demo.mjs#L37 "predictAccountAddress") Call `PQAccountFactory.getAddress(algorithm, ownerKeyHash, salt)` to get the CREATE2 address.
3. [**Fund the predicted address.**](demo.mjs#L43 "fundPredictedAccount") Send 0.02 BNB for gas and 1 `U` before deployment.
4. [**Build the wallet creation UserOperation.**](user-operation.mjs#L8 "buildCreationUserOperation") Encode the factory call with the same algorithm, public key hash, and salt. After submission, EntryPoint deploys the wallet through SenderCreator and calls `validateUserOp`. The demo checks `AccountDeployed` and the deployed bytecode.
5. [**Build the `U` transfer UserOperation.**](user-operation.mjs#L17 "buildTokenTransferUserOperation") Encode `PQAccount.execute(token, 0, transfer(recipient, amount))`. After submission, the demo checks the recipient's `U` balance increase and the wallet nonce.

For both UserOperations, [estimate gas and sign](user-operation.mjs#L34 "estimateAndSignUserOperation"), then [submit to the bundler and confirm the receipt](user-operation.mjs#L57 "submitUserOperation"). The signature field contains the public key followed by the PQ signature over EntryPoint's `userOpHash`.

The bundler pays for the outer transaction. EntryPoint charges the wallet's deposit, which the wallet tops up from its BNB balance during validation. Unused prefund stays in the deposit.
