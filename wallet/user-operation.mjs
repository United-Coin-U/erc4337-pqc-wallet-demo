import { encodeAbiParameters, encodeFunctionData, erc20Abi, isAddressEqual, parseEventLogs, size } from "viem";
import { toPackedUserOperation } from "viem/account-abstraction";

const VERIFICATION_GAS_MARGIN = 10_000n;
const CALL_GAS_MARGIN = 10_000n;
const PRE_VERIFICATION_GAS_MARGIN = 16_000n;

export function buildCreationUserOperation(operation, { factory, factoryAbi, factoryArgs, accountAbi }) {
  return {
    ...operation,
    factory,
    factoryData: encodeFunctionData({ abi: factoryAbi, functionName: "createAccount", args: factoryArgs }),
    callData: encodeFunctionData({ abi: accountAbi, functionName: "execute", args: [operation.sender, 0n, "0x"] }),
  };
}

export function buildTokenTransferUserOperation(operation, { accountAbi, token, recipient, amount }) {
  const transfer = encodeFunctionData({ abi: erc20Abi, functionName: "transfer", args: [recipient, amount] });
  return {
    ...operation,
    callData: encodeFunctionData({ abi: accountAbi, functionName: "execute", args: [token, 0n, transfer] }),
  };
}

async function atStage(stage, operation, call) {
  try {
    return await call();
  } catch (error) {
    const signatureBytes = operation.signature ? size(operation.signature) : "n/a";
    const detail = error.details && error.details !== error.shortMessage ? ` | ${error.details}` : "";
    throw new Error(
      `Bundler ${stage} failed (signature ${signatureBytes} bytes): ${error.shortMessage ?? error.message}${detail}`,
      { cause: error },
    );
  }
}

async function signUserOperation({ chain, entryPoint, abi, signer }, operation) {
  const hash = await chain.readContract({
    address: entryPoint,
    abi,
    functionName: "getUserOpHash",
    args: [toPackedUserOperation(operation)],
  });
  return { hash, signed: { ...operation, signature: signer.sign(hash) } };
}

export async function estimateAndSignUserOperation(context, operation) {
  const { bundler, entryPoint } = context;
  const draft = await signUserOperation(context, {
    ...operation,
    verificationGasLimit: 490_000n,
    callGasLimit: 100_000n,
    preVerificationGas: 500_000n,
  });
  const estimate = await atStage("estimateUserOperationGas", draft.signed, () =>
    bundler.estimateUserOperationGas({ ...draft.signed, entryPointAddress: entryPoint }));
  if (estimate.verificationGasLimit <= 0n || estimate.preVerificationGas <= 0n) {
    throw new Error("The bundler returned an incomplete gas estimate.");
  }
  return signUserOperation(context, {
    ...operation,
    verificationGasLimit: estimate.verificationGasLimit * 5n / 4n + VERIFICATION_GAS_MARGIN,
    callGasLimit: estimate.callGasLimit + CALL_GAS_MARGIN,
    preVerificationGas: estimate.preVerificationGas + PRE_VERIFICATION_GAS_MARGIN,
  });
}

export async function submitUserOperation({ chain, bundler, entryPoint, abi }, { hash, signed }) {
  const returnedHash = await atStage("sendUserOperation", signed, () =>
    bundler.sendUserOperation({ ...signed, entryPointAddress: entryPoint }));
  if (returnedHash.toLowerCase() !== hash.toLowerCase()) throw new Error("Unexpected UserOperation hash.");
  const opReceipt = await bundler.waitForUserOperationReceipt({ hash, timeout: 90_000 });
  // Bundlers differ in receipt shape: prefer the nested transaction receipt, fall back to log entries.
  const transactionHash =
    opReceipt.receipt?.transactionHash ?? opReceipt.transactionHash ?? opReceipt.logs?.[0]?.transactionHash;
  if (!transactionHash) {
    throw new Error(
      `The bundler's UserOperation receipt has no transaction hash (success=${opReceipt.success}, ` +
      `fields: ${Object.keys(opReceipt).join(", ")}).`,
    );
  }
  const receipt = await chain.waitForTransactionReceipt({ hash: transactionHash });
  if (!opReceipt.success || receipt.status !== "success") {
    throw new Error(`UserOperation failed${opReceipt.reason ? `: ${opReceipt.reason}` : ""} (transaction ${transactionHash}).`);
  }

  const events = parseEventLogs({ abi, logs: receipt.logs }).filter(
    (event) => isAddressEqual(event.address, entryPoint) && event.args?.userOpHash === hash,
  );
  if (!events.some((event) => event.eventName === "UserOperationEvent" && event.args.success)) {
    throw new Error("Successful UserOperationEvent not found.");
  }
  const hashInputs = abi.find((item) => item.name === "getUserOpHash").inputs;
  const encodedBytes = size(encodeAbiParameters(hashInputs, [toPackedUserOperation(signed)]));
  return { hash, receipt, events, encodedBytes };
}
