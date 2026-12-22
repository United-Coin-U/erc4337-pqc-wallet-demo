# BSC ERC-4337 后量子钱包 Demo

在 BSC 上创建后量子（PQ）钱包，并通过 ERC-4337 UserOperation 发送稳定币 `U`。Demo 支持 ML-DSA-65 和 SLH-DSA-SHA2-128s 两种签名算法，gas 使用 BNB 支付。

## 整体架构

![BSC ERC-4337 后量子钱包架构](assets/pq-wallet-flow.svg)

## 组件要求

1. **PQ 钱包**：本 Demo 可作为 PQ 密钥管理和 UserOperation 签名的参考实现。请根据自己的项目需求调整工厂合约和账户合约。
2. **ERC-4337 Bundler**：需要使用能识别 BSC 预编译合约的 Bundler。使用 SLH-DSA-SHA2-128s 时，需要调高其 UserOperation 大小限制。
3. **BSC 验证者网络**：验证者需支持 PQ 预编译合约，且网络已激活 Hooke 升级。参见 [BEP-736](https://github.com/bnb-chain/BEPs/pull/743)、[Geth-BSC](https://github.com/bnb-chain/bsc/pull/3927)、[Reth-BSC](https://github.com/bnb-chain/reth-bsc/pull/687)。

> 钱包通过预编译合约 `0x71`（ML-DSA-65）和 `0x72`（SLH-DSA-SHA2-128s）验证签名。Hooke 激活之前这两个地址没有代码，所有 UserOperation 的验证都会失败，因此本 Demo 只能运行在已激活 Hooke 的网络上。

## 测试网环境

| 项 | 值 |
| --- | --- |
| 网络 | BSC Chapel Testnet（chain ID `97`），需已激活 Hooke |
| 代币 U | [`0xcE24439F2D9C6a2289F741120FE202248B666666`](https://testnet.bscscan.com/address/0xcE24439F2D9C6a2289F741120FE202248B666666)（18 位小数） |
| EntryPoint v0.8 | [`0x4337084D9E255Ff0702461CF8895CE9E3b5Ff108`](https://testnet.bscscan.com/address/0x4337084D9E255Ff0702461CF8895CE9E3b5Ff108)（已部署，直接使用） |
| Bundler | `https://bsc-megafuel-testnet.nodereal.io/4337/bundler` |
| PQAccountFactory | 需自行部署（见下文） |

## 准备工作

- Node.js 20.19 或更高版本。
- 一个 BSC Testnet 的 HTTPS RPC（如 Alchemy、NodeReal）和一个 HTTPS Bundler 地址。URL 中不能包含 `user:pass@`。
- 一个测试网专用的一次性账户，持有：
  - 足够的 tBNB：用于部署工厂，以及每次 Demo 约 0.02 tBNB 的 gas 预留；
  - 至少 1 个 `U`：每次 Demo 会转 1 U 给新钱包，再由新钱包转给一个随机地址。
- 脚本使用私钥在本地签名，并通过 `eth_sendRawTransaction` 发送，不需要自建节点。私钥只通过环境变量传入，不要写入文件或提交到仓库，也不要使用持有真实资产的账户。
- RPC 背后的节点必须已升级到 Hooke，否则 `eth_estimateGas` 和 `eth_call` 无法识别预编译合约。公共 RPC 是否已升级，需要实际测试确认。

## 快速开始

以下命令均在仓库根目录执行。

### 1. 安装依赖并编译合约

```sh
npm ci --prefix contract
npm run compile --prefix contract
npm ci --prefix wallet
```

编译结果输出到 `contract/build/`，包含 `PQAccountFactory` 和 `PQAccount` 的 `.abi` 与 `.bin` 文件。`wallet/demo.mjs` 会读取这些 ABI，**修改合约后必须重新编译**。

### 2. 部署 PQAccountFactory

EntryPoint 已在测试网上部署，无需重复部署。

```sh
export BSC_RPC_URL=https://<你的-bsc-testnet-rpc>
export DEPLOYER_PRIVATE_KEY=0x...
export ENTRY_POINT_ADDRESS=0x4337084D9E255Ff0702461CF8895CE9E3b5Ff108

export FACTORY_ADDRESS=$(node contract/deploy-factory.mjs)
printf '%s\n' "$FACTORY_ADDRESS"
```

合约地址输出到 stdout，交易哈希输出到 stderr。脚本会校验工厂绑定的 EntryPoint 和 SenderCreator，不一致时报错退出。

> 工厂合约内嵌了 `PQAccount` 的字节码。只要修改了 `PQAccount`，就必须重新编译并部署新的工厂，旧工厂只会创建旧版钱包。

### 3. 运行 Demo

```sh
export ENTRY_POINT_ADDRESS=0x4337084D9E255Ff0702461CF8895CE9E3b5Ff108
export FACTORY_ADDRESS=0x<上一步输出的工厂地址>
export BSC_RPC_URL=https://<你的-bsc-testnet-rpc>
export BUNDLER_RPC_URL=https://bsc-megafuel-testnet.nodereal.io/4337/bundler
export FUNDER_PRIVATE_KEY=0x...
# export TOKEN_ADDRESS=0x...   # 可选，默认为上表中的 U

npm run demo --prefix wallet -- ml-dsa-65
npm run demo --prefix wallet -- slh-dsa-sha2-128s
```

## Demo 流程

1. **生成 PQ 密钥对**：生成新的密钥对并计算公钥哈希，私钥只保存在内存中。
2. **预测钱包地址**：调用 `PQAccountFactory.getAddress` 得到 CREATE2 地址。
3. **向预测地址充值**：转入 0.02 tBNB（gas）和 1 U。此时钱包尚未部署（`code = 0x`）。
4. **创建钱包**：发送带 `factory` 和 `factoryData` 的 UserOperation，EntryPoint 通过 SenderCreator 部署钱包，并校验 `AccountDeployed` 事件、合约代码和 nonce。
5. **转账 U**：发送 UserOperation，调用 `PQAccount.execute(U, 0, transfer(recipient, 1 U))`。
6. **校验结果**：接收地址的 U 余额恰好增加 1，钱包 nonce 为 2。

两笔 UserOperation 都会先估算 gas 并签名，再提交到 Bundler 并等待回执。签名字段由 PQ 公钥和对 `userOpHash` 的 PQ 签名拼接而成。

预期输出：

```
Scheme ml-dsa-65
Predicted wallet 0x...
Funded undeployed wallet 0x... with 0.02 BNB for gas in 0x... (code = 0x)
Funded undeployed wallet 0x... with 1 U in 0x...
Created 0x... in 0x... (UserOperation 0x..., N bytes)
Sent 1 U to 0x... in 0x... (UserOperation 0x..., N bytes)
```

可在 [BscScan 测试网](https://testnet.bscscan.com) 查看交易，并在 Token Transfers 中看到 `U` 从钱包转出。

## Gas 与 U 转账

- 外层交易由 Bundler 支付，EntryPoint 从钱包的 deposit 中扣费。
- 钱包在验证阶段用自己的 BNB 补足 deposit，多余的预付款会留在 deposit 里。因此钱包必须持有 BNB，0.02 tBNB 用完后需要再次充值。
- `execute(target, value, data)` 只允许 EntryPoint 调用，且需通过 PQ 签名验证。它可以调用任意合约，因此除了转 `U`，也能用于 `approve`、批量调用等。
- 需要修改转账金额时，调整 `wallet/demo.mjs` 中的 `TRANSFER_AMOUNT`（默认 `parseUnits("1", 18)`）。

## 常见问题

| 报错 | 原因与处理 |
| --- | --- |
| `must be an HTTPS URL` | RPC 或 Bundler 必须是 HTTPS，且不能带用户名和密码。 |
| `Funder ... holds X U; 1 required` | 账户里的 U 不足，先充值。 |
| `Expected U to use 18 decimals` | `TOKEN_ADDRESS` 指向了其他代币，或地址有误。 |
| `The factory uses a different EntryPoint` | `FACTORY_ADDRESS` 绑定的 EntryPoint 与 `ENTRY_POINT_ADDRESS` 不一致，需重新部署工厂。 |
| `Funding U was not confirmed` | 转入后的余额变化不等于 1 U，U 合约可能有转账税或黑名单逻辑。 |
| `UserOperation failed` | 钱包里的 U 不足，或 U 合约拒绝了转账。`PQAccount.execute` 会原样抛出目标合约的 revert 原因，可在 Bundler 返回的信息中查看。 |
| SLH-DSA 的 UserOperation 被 Bundler 拒绝 | UserOperation 超出 Bundler 的大小限制（默认 8192 字节），需要调大。 |
| 创建钱包时 `verificationGasLimit` 不足 | 自建 Bundler 时可能需要允许 500,000 或更高。参见 [ERC-7562 限制](https://eips.ethereum.org/EIPS/eip-7562#limitations)。 |

## 免责声明

本项目是演示代码，未经审计，请勿用于主网或真实资产。
