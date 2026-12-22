// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {IEntryPoint} from "@account-abstraction/contracts/interfaces/IEntryPoint.sol";
import {Create2} from "@openzeppelin/contracts/utils/Create2.sol";
import {PQAccount, PQAlgorithm} from "./PQAccount.sol";

contract PQAccountFactory {
    IEntryPoint public immutable entryPoint;
    address public immutable senderCreator;

    error OnlySenderCreator();

    constructor(IEntryPoint entryPoint_) {
        entryPoint = entryPoint_;
        senderCreator = address(entryPoint_.senderCreator());
    }

    function getAddress(PQAlgorithm algorithm, bytes32 ownerKeyHash, bytes32 salt)
        public view returns (address)
    {
        bytes32 initCodeHash =
            keccak256(abi.encodePacked(type(PQAccount).creationCode, abi.encode(entryPoint, algorithm, ownerKeyHash)));
        return Create2.computeAddress(salt, initCodeHash);
    }

    function createAccount(PQAlgorithm algorithm, bytes32 ownerKeyHash, bytes32 salt)
        external returns (PQAccount)
    {
        if (msg.sender != senderCreator) revert OnlySenderCreator();
        address predicted = getAddress(algorithm, ownerKeyHash, salt);
        if (predicted.code.length != 0) return PQAccount(payable(predicted));
        return new PQAccount{salt: salt}(entryPoint, algorithm, ownerKeyHash);
    }
}
