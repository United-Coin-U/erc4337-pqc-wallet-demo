import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import {
  bytesToHex, createPublicClient, createWalletClient, erc20Abi, formatEther, formatUnits,
  getAddress, http, isAddressEqual, isHex, parseEther, parseUnits,
} from "viem";
import { createBundlerClient } from "viem/account-abstraction";
import { generatePrivateKey, privateKeyToAccount, privateKeyToAddress } from "viem/accounts";
import { generatePQSigner } from "./pq.mjs";
import {
  buildCreationUserOperation, buildTokenTransferUserOperation, estimateAndSignUserOperation, submitUserOperation,
} from "./user-operation.mjs";

const GAS_RESERVE = parseEther("0.02");
const TOKEN_ADDRESS = getAddress(process.env.TOKEN_ADDRESS ?? "0xcE24439F2D9C6a2289F741120FE202248B666666");
const TOKEN_SYMBOL = "U";
const TOKEN_DECIMALS = 18;
const TRANSFER_AMOUNT = parseUnits("1", TOKEN_DECIMALS);

// With FUNDER_PRIVATE_KEY the funding transactions are signed locally, so remote HTTPS endpoints are allowed.
// Without it, the RPC node must sign, so only loopback endpoints are accepted.
function transportFor(value, variable, remoteAllowed) {
  const url = new URL(value);
  const loopback = ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname);
  const protocolOk = remoteAllowed && !loopback ? url.protocol === "https:" : ["http:", "https:"].includes(url.protocol);
  if (!protocolOk || (!remoteAllowed && !loopback) || url.username || url.password) {
    throw new Error(remoteAllowed
      ? `${variable} must be an HTTPS URL (or loopback HTTP) without username/password.`
      : `${variable} must be a loopback HTTP(S) RPC URL without credentials; set FUNDER_PRIVATE_KEY to use a remote RPC.`);
  }
  return http(url.href);
}

function localFunderAccount() {
  const key = process.env.FUNDER_PRIVATE_KEY;
  if (!key) return undefined;
  if (!isHex(key, { strict: true })) throw new Error("FUNDER_PRIVATE_KEY must be a 0x-prefixed hex string.");
  return privateKeyToAccount(key);
}

function requiredAddress(variable) {
  const value = process.env[variable];
  if (!value) throw new Error(`Set ${variable} before running the demo.`);
  return getAddress(value);
}

function readJson(path) {
  return JSON.parse(readFileSync(new URL(path, import.meta.url), "utf8"));
}

function predictAccountAddress(chain, factory, factoryAbi, factoryArgs) {
  return chain.readContract({
    address: factory, abi: factoryAbi, functionName: "getAddress", args: factoryArgs,
  });
}

async function fundPredictedAccount({ chain, wallet, funder, sender, amount, gasPrice }) {
  const existingCode = await chain.getBytecode({ address: sender });
  if (existingCode && existingCode !== "0x") throw new Error("The predicted wallet is already deployed.");

  const balanceBeforeFunding = await chain.getBalance({ address: sender });
  const hash = await wallet.sendTransaction({
    account: funder, chain: null, to: sender, value: amount, gasPrice, type: "legacy",
  });
  const receipt = await chain.waitForTransactionReceipt({ hash });
  if (receipt.status !== "success") throw new Error(`Funding the undeployed wallet reverted in ${hash}.`);
  // Read at the receipt's block so a lagging RPC replica cannot return stale state.
  const [fundedBalance, fundedCode] = await Promise.all([
    chain.getBalance({ address: sender, blockNumber: receipt.blockNumber }),
    chain.getBytecode({ address: sender, blockNumber: receipt.blockNumber }),
  ]);
  if (fundedBalance - balanceBeforeFunding !== amount) {
    throw new Error(
      `Funding in ${hash} changed the wallet balance by ${formatEther(fundedBalance - balanceBeforeFunding)} BNB, ` +
      `expected ${formatEther(amount)} (before ${formatEther(balanceBeforeFunding)}, after ${formatEther(fundedBalance)}).`,
    );
  }
  if (fundedCode && fundedCode !== "0x") throw new Error("The predicted wallet already has code after funding.");
  return hash;
}

async function fundTokenBalance({ chain, wallet, funder, sender, amount, gasPrice }) {
  const read = (functionName, args) => chain.readContract({ address: TOKEN_ADDRESS, abi: erc20Abi, functionName, args });
  const decimals = await read("decimals");
  if (decimals !== TOKEN_DECIMALS) throw new Error(`Expected ${TOKEN_SYMBOL} to use ${TOKEN_DECIMALS} decimals, got ${decimals}.`);
  const [funderBalance, before] = await Promise.all([read("balanceOf", [funder.address ?? funder]), read("balanceOf", [sender])]);
  if (funderBalance < amount) {
    throw new Error(`Funder ${funder.address ?? funder} holds ${formatUnits(funderBalance, decimals)} ${TOKEN_SYMBOL}; ${formatUnits(amount, decimals)} required.`);
  }
  const hash = await wallet.writeContract({
    account: funder, chain: null, address: TOKEN_ADDRESS, abi: erc20Abi,
    functionName: "transfer", args: [sender, amount], gasPrice, type: "legacy",
  });
  const receipt = await chain.waitForTransactionReceipt({ hash });
  if (receipt.status !== "success") throw new Error(`Funding ${TOKEN_SYMBOL} reverted in ${hash}.`);
  // Read at the receipt's block so a lagging RPC replica cannot return a stale balance.
  const after = await chain.readContract({
    address: TOKEN_ADDRESS, abi: erc20Abi, functionName: "balanceOf", args: [sender], blockNumber: receipt.blockNumber,
  });
  if (after - before !== amount) {
    throw new Error(
      `Funding ${TOKEN_SYMBOL} in ${hash} changed the wallet balance by ${formatUnits(after - before, decimals)}, ` +
      `expected ${formatUnits(amount, decimals)} (before ${formatUnits(before, decimals)}, after ${formatUnits(after, decimals)}).`,
    );
  }
  return hash;
}

async function run(algorithm, signer) {
  const entryPoint = requiredAddress("ENTRY_POINT_ADDRESS");
  const factory = requiredAddress("FACTORY_ADDRESS");
  const localAccount = localFunderAccount();
  const chainTransport = transportFor(process.env.BSC_RPC_URL ?? "http://127.0.0.1:8545", "BSC_RPC_URL", !!localAccount);
  const chain = createPublicClient({ transport: chainTransport });
  const wallet = createWalletClient({ transport: chainTransport });
  const bundler = createBundlerClient({
    transport: transportFor(process.env.BUNDLER_RPC_URL ?? "http://127.0.0.1:3001/rpc", "BUNDLER_RPC_URL", !!localAccount),
  });
  const abi = readJson("../contract/node_modules/@account-abstraction/contracts/artifacts/EntryPoint.json").abi;
  const factoryAbi = readJson("../contract/build/PQAccountFactory_sol_PQAccountFactory.abi");
  const accountAbi = readJson("../contract/build/PQAccount_sol_PQAccount.abi");

  const [entryPoints, chainId, bundlerChainId, boundEntryPoint, gasPrice] = await Promise.all([
    bundler.getSupportedEntryPoints(),
    chain.getChainId(),
    bundler.getChainId(),
    chain.readContract({ address: factory, abi: factoryAbi, functionName: "entryPoint" }),
    chain.getGasPrice(),
  ]);
  if (chainId !== bundlerChainId || !entryPoints.some((address) => isAddressEqual(address, entryPoint))) {
    throw new Error("The bundler does not serve this chain and EntryPoint.");
  }
  if (!isAddressEqual(boundEntryPoint, entryPoint)) throw new Error("The factory uses a different EntryPoint.");
  // `funder` is a local account object (signs locally) or an address managed by the RPC node.
  let funder = localAccount;
  if (!funder) {
    const accounts = await wallet.getAddresses();
    const configuredFunder = process.env.FUNDER_ADDRESS;
    if (!configuredFunder && accounts.length !== 1) throw new Error("Set FUNDER_ADDRESS to a funded, unlocked RPC account.");
    const address = configuredFunder ? getAddress(configuredFunder) : accounts[0];
    if (!accounts.some((item) => isAddressEqual(item, address))) throw new Error("FUNDER_ADDRESS is not managed by the BSC RPC.");
    funder = address;
  }

  const salt = bytesToHex(randomBytes(32));
  const factoryArgs = [signer.id, signer.ownerKeyHash, salt];
  const sender = await predictAccountAddress(chain, factory, factoryAbi, factoryArgs);
  const getNonce = (blockNumber) =>
    chain.readContract({ address: entryPoint, abi, functionName: "getNonce", args: [sender, 0n], blockNumber });
  const baseOperation = { sender, maxFeePerGas: gasPrice, maxPriorityFeePerGas: gasPrice };
  const operationContext = { chain, bundler, entryPoint, abi, signer };

  console.log(`Scheme ${algorithm}`);
  console.log(`Predicted wallet ${sender}`);
  const fundingTx = await fundPredictedAccount({
    chain, wallet, funder, sender, amount: GAS_RESERVE, gasPrice,
  });
  console.log(`Funded undeployed wallet ${sender} with ${formatEther(GAS_RESERVE)} BNB for gas in ${fundingTx} (code = 0x)`);
  const tokenFundingTx = await fundTokenBalance({ chain, wallet, funder, sender, amount: TRANSFER_AMOUNT, gasPrice });
  console.log(`Funded undeployed wallet ${sender} with ${formatUnits(TRANSFER_AMOUNT, TOKEN_DECIMALS)} ${TOKEN_SYMBOL} in ${tokenFundingTx}`);

  const creationOperation = buildCreationUserOperation(
    { ...baseOperation, nonce: await getNonce() },
    { factory, factoryAbi, factoryArgs, accountAbi },
  );
  const signedCreation = await estimateAndSignUserOperation(operationContext, creationOperation);
  const created = await submitUserOperation(operationContext, signedCreation);
  const deployed = created.events.find((event) => event.eventName === "AccountDeployed");
  if (!deployed || !isAddressEqual(deployed.args.sender, sender) || !isAddressEqual(deployed.args.factory, factory)) {
    throw new Error("Expected AccountDeployed event not found.");
  }
  const createdBlock = created.receipt.blockNumber;
  const accountCode = await chain.getBytecode({ address: sender, blockNumber: createdBlock });
  if (!accountCode || accountCode === "0x" || await getNonce(createdBlock) !== 1n) throw new Error("Wallet creation was not confirmed.");
  console.log(`Created ${sender} in ${created.receipt.transactionHash} (UserOperation ${created.hash}, ${created.encodedBytes} bytes)`);

  const recipient = privateKeyToAddress(generatePrivateKey());
  const tokenBalance = (address, blockNumber) =>
    chain.readContract({ address: TOKEN_ADDRESS, abi: erc20Abi, functionName: "balanceOf", args: [address], blockNumber });
  const before = await tokenBalance(recipient);
  const transferOperation = buildTokenTransferUserOperation(
    { ...baseOperation, nonce: await getNonce(createdBlock) },
    { accountAbi, token: TOKEN_ADDRESS, recipient, amount: TRANSFER_AMOUNT },
  );
  const signedTransfer = await estimateAndSignUserOperation(operationContext, transferOperation);
  const sent = await submitUserOperation(operationContext, signedTransfer);
  const sentBlock = sent.receipt.blockNumber;
  const after = await tokenBalance(recipient, sentBlock);
  if (after - before !== TRANSFER_AMOUNT || await getNonce(sentBlock) !== 2n) throw new Error("Transfer was not confirmed.");
  console.log(`Sent ${formatUnits(after - before, TOKEN_DECIMALS)} ${TOKEN_SYMBOL} to ${recipient} in ${sent.receipt.transactionHash} (UserOperation ${sent.hash}, ${sent.encodedBytes} bytes)`);
}

try {
  const algorithm = process.argv[2] ?? "ml-dsa-65";
  const signer = generatePQSigner(algorithm);
  try {
    await run(algorithm, signer);
  } finally {
    signer.close();
  }
} catch (error) {
  console.error((error.shortMessage ?? error.message).replace(/0x[0-9a-f]{65,}/gi, "[hex data]"));
  process.exitCode = 1;
}
