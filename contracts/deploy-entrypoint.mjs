import { deploy, entryPointArtifact, run, verifyEntryPoint } from "./deploy.mjs";

await run(async (clients) => {
  const artifact = entryPointArtifact();
  const deployment = await deploy(clients, artifact);
  await verifyEntryPoint(clients.publicClient, deployment.address, artifact.abi);
  return deployment;
});
