import { getAddress, isAddressEqual } from "viem";
import { contractFile, deploy, entryPointArtifact, run, verifyEntryPoint } from "./deploy.mjs";

await run(async (clients) => {
  const { publicClient } = clients;
  if (!process.env.ENTRY_POINT_ADDRESS) throw new Error("Set ENTRY_POINT_ADDRESS before deploying the factory.");
  const entryPoint = getAddress(process.env.ENTRY_POINT_ADDRESS);
  const senderCreator = await verifyEntryPoint(publicClient, entryPoint, entryPointArtifact().abi);

  const abi = JSON.parse(contractFile("./build/PQAccountFactory_sol_PQAccountFactory.abi"));
  const bytecode = `0x${contractFile("./build/PQAccountFactory_sol_PQAccountFactory.bin")}`;
  const deployment = await deploy(clients, { abi, bytecode }, [entryPoint]);

  const [boundEntryPoint, boundSenderCreator] = await Promise.all([
    publicClient.readContract({ address: deployment.address, abi, functionName: "entryPoint" }),
    publicClient.readContract({ address: deployment.address, abi, functionName: "senderCreator" }),
  ]);
  if (!isAddressEqual(boundEntryPoint, entryPoint) || !isAddressEqual(boundSenderCreator, senderCreator)) {
    throw new Error("The factory is bound to the wrong EntryPoint or SenderCreator.");
  }
  return deployment;
});
