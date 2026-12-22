import { ml_dsa65 } from "@noble/post-quantum/ml-dsa.js";
import { slh_dsa_sha2_128s } from "@noble/post-quantum/slh-dsa.js";
import { bytesToHex, concat, hexToBytes, keccak256 } from "viem";

const algorithms = {
  "ml-dsa-65": { id: 0, scheme: ml_dsa65 },
  "slh-dsa-sha2-128s": { id: 1, scheme: slh_dsa_sha2_128s },
};

export function generatePQSigner(name) {
  const algorithm = Object.hasOwn(algorithms, name) ? algorithms[name] : undefined;
  if (!algorithm) throw new Error("Choose ml-dsa-65 or slh-dsa-sha2-128s.");

  const { id, scheme } = algorithm;
  const { publicKey, secretKey } = scheme.keygen();
  const publicKeyHex = bytesToHex(publicKey);

  return {
    id,
    ownerKeyHash: keccak256(publicKeyHex),
    sign(userOpHash) {
      const signature = scheme.sign(hexToBytes(userOpHash), secretKey);
      return concat([publicKeyHex, bytesToHex(signature)]);
    },
    close() {
      secretKey.fill(0);
    },
  };
}
