import { readFileSync } from "node:fs";
import { createPublicClient, createWalletClient, encodeDeployData, getAddress, http, isHex } from "viem";
import { privateKeyToAccount } from "viem/accounts";

export function contractFile(path) {
  return readFileSync(new URL(path, import.meta.url), "utf8").trim();
}

export function entryPointArtifact() {
  return JSON.parse(contractFile("./node_modules/@account-abstraction/contracts/artifacts/EntryPoint.json"));
}

export async function verifyEntryPoint(publicClient, address, abi) {
  const code = await publicClient.getBytecode({ address });
  if (!code || code === "0x") throw new Error("EntryPoint has no deployed code.");

  const senderCreator = await publicClient.readContract({ address, abi, functionName: "senderCreator" });
  const creatorCode = await publicClient.getBytecode({ address: senderCreator });
  if (!creatorCode || creatorCode === "0x") throw new Error("EntryPoint's SenderCreator has no deployed code.");
  return senderCreator;
}

async function resolveDeployer(walletClient, localAccount) {
  if (localAccount) return localAccount;
  const accounts = await walletClient.getAddresses();
  const configured = process.env.DEPLOYER_ADDRESS;
  if (!configured && accounts.length !== 1) {
    throw new Error("Set DEPLOYER_ADDRESS to a funded, unlocked account on the local RPC.");
  }
  const account = configured ? getAddress(configured) : accounts[0];
  if (!accounts.some((address) => address.toLowerCase() === account.toLowerCase())) {
    throw new Error("DEPLOYER_ADDRESS is not managed by the local RPC.");
  }
  return account;
}

export async function deploy({ publicClient, walletClient, localAccount }, artifact, args = []) {
  const account = await resolveDeployer(walletClient, localAccount);

  const data = encodeDeployData({ ...artifact, args });
  const gas = await publicClient.estimateGas({ account, data });
  const gasPrice = await publicClient.getGasPrice();
  const hash = await walletClient.sendTransaction({
    account,
    chain: null,
    data,
    gas,
    gasPrice,
    type: "legacy",
  });
  const receipt = await publicClient.waitForTransactionReceipt({ hash, timeout: 60_000 });
  if (receipt.status !== "success" || !receipt.contractAddress) throw new Error("Deployment failed.");
  return { address: receipt.contractAddress, hash };
}

export async function run(main) {
  try {
    // With DEPLOYER_PRIVATE_KEY the transaction is signed locally, so any HTTPS RPC works.
    // Without it, the RPC node must sign, so only loopback endpoints are accepted.
    const privateKey = process.env.DEPLOYER_PRIVATE_KEY;
    if (privateKey && !isHex(privateKey, { strict: true })) throw new Error("DEPLOYER_PRIVATE_KEY must be a 0x-prefixed hex string.");
    const localAccount = privateKey ? privateKeyToAccount(privateKey) : undefined;
    const rpcURL = new URL(process.env.BSC_RPC_URL ?? "http://127.0.0.1:8545");
    const loopback = ["127.0.0.1", "localhost", "[::1]"].includes(rpcURL.hostname);
    const allowedProtocol = localAccount && !loopback ? rpcURL.protocol === "https:" : ["http:", "https:"].includes(rpcURL.protocol);
    if (!allowedProtocol || (!localAccount && !loopback) || rpcURL.username || rpcURL.password) {
      throw new Error(localAccount
        ? "BSC_RPC_URL must be an HTTPS endpoint (or loopback HTTP) without username/password."
        : "BSC_RPC_URL must be a loopback HTTP(S) endpoint without credentials; set DEPLOYER_PRIVATE_KEY to use a remote RPC.");
    }
    const transport = http(rpcURL.href);
    const { address, hash } = await main({
      publicClient: createPublicClient({ transport }),
      walletClient: createWalletClient({ transport }),
      localAccount,
    });
    console.error(`Deployment transaction ${hash}`);
    console.log(address);
  } catch (error) {
    console.error(error.shortMessage ?? error.message);
    process.exitCode = 1;
  }
}
