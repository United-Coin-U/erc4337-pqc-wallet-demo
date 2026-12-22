// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {IAccount} from "@account-abstraction/contracts/interfaces/IAccount.sol";
import {IEntryPoint} from "@account-abstraction/contracts/interfaces/IEntryPoint.sol";
import {PackedUserOperation} from "@account-abstraction/contracts/interfaces/PackedUserOperation.sol";

enum PQAlgorithm {
    MLDSA65,
    SLHDSASHA2128s
}

contract PQAccount is IAccount {
    uint256 private constant SIG_VALIDATION_FAILED = 1;

    address private constant ML_DSA_65_PRECOMPILE = address(0x71);
    uint256 private constant ML_DSA_65_PUBLIC_KEY_LENGTH = 1952;
    uint256 private constant ML_DSA_65_SIGNATURE_LENGTH = 3309;

    address private constant SLH_DSA_SHA2_128S_PRECOMPILE = address(0x72);
    uint256 private constant SLH_DSA_SHA2_128S_PUBLIC_KEY_LENGTH = 32;
    uint256 private constant SLH_DSA_SHA2_128S_SIGNATURE_LENGTH = 7856;

    IEntryPoint public immutable entryPoint;
    PQAlgorithm public immutable algorithm;
    bytes32 public immutable ownerKeyHash;

    error OnlyEntryPoint();
    error PrefundFailed();

    constructor(IEntryPoint entryPoint_, PQAlgorithm algorithm_, bytes32 ownerKeyHash_) {
        entryPoint = entryPoint_;
        algorithm = algorithm_;
        ownerKeyHash = ownerKeyHash_;
    }

    modifier onlyEntryPoint() {
        if (msg.sender != address(entryPoint)) revert OnlyEntryPoint();
        _;
    }

    receive() external payable {}

    function validateUserOp(
        PackedUserOperation calldata userOp,
        bytes32 userOpHash,
        uint256 missingAccountFunds
    ) external override onlyEntryPoint returns (uint256 validationData) {
        validationData = _verify(userOp.signature, userOpHash) ? 0 : SIG_VALIDATION_FAILED;
        if (missingAccountFunds != 0) {
            (bool paid,) = payable(msg.sender).call{value: missingAccountFunds}("");
            if (!paid) revert PrefundFailed();
        }
    }

    function execute(address target, uint256 value, bytes calldata data) external onlyEntryPoint {
        (bool success, bytes memory result) = target.call{value: value}(data);
        if (!success) {
            assembly ("memory-safe") {
                revert(add(result, 32), mload(result))
            }
        }
    }

    function _verify(bytes calldata signatureData, bytes32 userOpHash) private view returns (bool) {
        bool mlDsa = algorithm == PQAlgorithm.MLDSA65;
        uint256 publicKeyLength = mlDsa ? ML_DSA_65_PUBLIC_KEY_LENGTH : SLH_DSA_SHA2_128S_PUBLIC_KEY_LENGTH;
        uint256 signatureLength = mlDsa ? ML_DSA_65_SIGNATURE_LENGTH : SLH_DSA_SHA2_128S_SIGNATURE_LENGTH;
        if (signatureData.length != publicKeyLength + signatureLength) return false;

        bytes calldata publicKey = signatureData[:publicKeyLength];
        if (keccak256(publicKey) != ownerKeyHash) return false;

        address verifier = mlDsa ? ML_DSA_65_PRECOMPILE : SLH_DSA_SHA2_128S_PRECOMPILE;
        (bool success, bytes memory result) =
            verifier.staticcall(abi.encodePacked(publicKey, userOpHash, signatureData[publicKeyLength:]));
        return success && result.length == 32 && abi.decode(result, (uint256)) == 1;
    }
}
