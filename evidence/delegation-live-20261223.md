# SealedCap delegation LIVE 证据 · 2026-12-23

BSC testnet（chain 97）真跑，未花真钱（$0.00 USD，仅 testnet tBNB gas）。
含 delegation 的新合约部署 + 3 bidder 加密出价 → close → reveal total →
allocate → delegateAuditor → auditor 解密个人 = 预期 → revoke 后失败，
全程对账 reconciled=true。盲审 62<70、gate 未 exit0、无放行令牌，未提交；
本文件只登记 delegation live 证据。

原始证据：`evidence/delegation-live-20261223.log`（全程日志）、
`evidence/delegation-live-20261223.json`（机读对账，reconciled=true）。
脚本：`fhevm-template/scripts/delegation-live.mjs` +
`delegation-resume.mjs`（local-only，含本地绝对路径/signer 接线，不入公开仓；
公开仓 export allowlist 不含 scripts/）。临时密钥状态文件
`scripts/.delegation-live-state.json`（0600）跑完已删，敏感扫描 0 命中。

## 1. 合约与部署

- Sale（新，含 delegation）: `0x91709a70a8971a9fe1b4ba8102a120c8fbfd8295`
  - deploy tx `0x2f2ea81d3d272bed6bfd5cf736a8a8beab5129e80f5e55d5167162d09e8e5d56`，
    区块 150083197，gasUsed 3,996,075，链上 code 15,366 bytes
  - 参数 cap 100 / full≥10 / half≥5 / minBidders 3，deadline 1797998676
    （2026-12-23T04:04:36Z，部署 +720s）
  - issuer = Privy signer testnet 钱包 `0x222222eAec0b98479516FD67d2C3868251FD9eE0`
- AuditorContext（构造时部署的 per-sale delegator）:
  `0x0108A120843C866A21E1BF741Ffc62ecD98BBE39`
- Auditor（临时地址，未注资，解密走链下 permit）:
  `0x5bE4B83334BE6dB0eD41A1cdBC48fe7AEAc21DcC`

## 2. 全流程 tx 表（BSC testnet）

| 步骤 | tx | gasUsed |
|---|---|---|
| deploy | `0x2f2ea81d…e8e5d56` | 3,996,075 |
| fund 3 bidder | 3 × 0.015 tBNB | — |
| bid0 (12,80) | `0x1cf2ffa67579e2e6884293842706607986cb41db553ea41cdbd7bf4393eed8cd` | 765,084 |
| bid1 (7,80) | `0x42e4c5aeb1023cc2ec53473edbde820ac06e80060a202e0b69217b2cb770a631` | 747,972 |
| bid2 (3,50) | `0xadbc9bfd614af2c13640e1fe1a9c8d659ef35b50eb8a98d3661fdf69e93bcac8` | 745,972 |
| closeBidding | `0x5ec9093e9370d0132dc6190371e1fc9acb042090dbe4d6fd935d5c47332ac2ce` | 43,751 |
| revealTotal | `0x7828d8b20393f32d1d9e0962beb478566c0addd55f914c301c4e3fa3344aa399` | 756,350 |
| allocate(120, KMS proof) | `0xf41cb6837940b95c8137deef56c7dd61e29c121a1ec4218b527a0abe772117c1` | 940,760 |
| delegateAuditor（expiry 1798002299，+1h） | `0x4a9cc55dc3524d48e0f8661ba67da67b71360892eedd03a5fc5e0f0689007a41` | 91,825 |
| revokeAuditor | `0x782998089c1a1d71cd9d66369e8ae21fce3cbf122c1b34e140b6b69bad78edc4` | 48,909 |

出价经 SDK relayer 加密（keyVerification 走 Sepolia KMSGeneration，同
上一轮 live）；public-decrypt totalRaw = 120（首试成功）；allocate 后
phase = Allocated(2)。

## 3. Delegation 对账（全部首试命中，无重试）

| 格 | 结果 |
|---|---|
| 授权前 auditor delegated-permit 解 allocation0 | ✅ 失败 `Delegate 0x5bE4… is not delegated by 0x0108… to user decrypt handle …` |
| 授权前 auditor plain-permit 解 allocation0 | ✅ 失败 `User 0x5bE4… is not authorized to decrypt handle …` |
| `isAuditorDelegated(auditor, alloc0)` 授权前 | ✅ false |
| delegate 后 expiry 回读 | ✅ 镜像 `auditorExpiry` = ACL `auditorDelegationExpiry` = 1798002299；`isAuditorDelegated` = true |
| auditor delegated-decrypt 个人 allocation | ✅ **66 / 33 / 0** = 预期（合计 99） |
| auditor delegated-decrypt price0 / aggregate | ✅ 12 / 99 = 预期 |
| 授权期间 auditor plain-permit 解 allocation0 | ✅ 仍失败（未被直接 allow，delegation 是唯一通道） |
| revoke 后回读 | ✅ 镜像 = 0、ACL = 0、`isAuditorDelegated` = false |
| revoke 后 auditor delegated-decrypt allocation0 | ✅ 失败（同授权前 not-delegated 错误，首试即失败，relayer 无缓存滞后） |

SDK 表达：`signLegacyDecryptionPermit({..., delegatorAddress: auditorContext})`
（auditor 签名，contractAddresses=[sale]），与本地 mock 的
`options.delegatorAddress` 同语义。

## 4. 独立回读（跑后另起进程只读 RPC 核）

phase = 2（Allocated）、bidderCount = 3、totalRevealed = true、
auditorContext = `0x0108A120843C866A21E1BF741Ffc62ecD98BBE39`、
auditorExpiry = 0、ACL expiry = 0、isAuditorDelegated(alloc0) = false、
issuer 余额 0.1360659504 tBNB、sale code 15,366 bytes。

## 5. 钱与中止登记（如实）

- issuer 余额：开跑 0.1368985202 → 终 0.1360659504 tBNB（差 0.00083，
  本轮部署+delegate/revoke gas 与 bidder gas 损耗；bidder 余款已扫回）。
  全程 testnet 币，$0.00 USD。
- 中止 sale 一件：首跑部署 `0xa54579c7f3411f1d9de7eb094a7d08cc950235b3`
  （context `0x2ce518E789DE4545f9aed087C2C3ecBd566b281D`）后第 3 笔注资
  撞 RPC 节点 nonce 滞后（nonce too low）中止；2 名已注资 bidder 的
  0.03 tBNB 已扫回（tx `0x0a793ce6…cff6b3b`、`0x5d8fcbb7…a90b538f`），
  状态文件已删。修复：issuerSend 本地 nonce 计数 + pending refetch 重试。
- 主跑进程在等 deadline 时被 SIGTERM（出价已上链），由
  `delegation-resume.mjs` 读状态文件续跑 close→revoke 全程，未重复部署/
  出价；日志两段拼接、JSON 标 `resumed: true`。

## 6. 未做 / 边界

- expiry 过期后解密失败、伪造 total、重复出价、issuer 解个人等对抗格
  只在本地 mock 测过（evidence/delegation-adversarial-20261223.md），
  live 未重复跑，不冒充。
- 本证据（.md/.json）已入公开仓 export allowlist，tx/handle 公开 id
  已加进 `public-repo/export-public-repo.sh` 的 ALLOW 名单；
  delegation 脚本与状态文件仍 local-only 不入仓。
- README/提交包/演示文案 delegation 口径已回填 live（2026-12-23
  文案路），视频第 5 幕已重渲染；换人重盲见
  `盲审-换人-20261223-delegation-live.md`。
