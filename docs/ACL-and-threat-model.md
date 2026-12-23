# SealedCap ACL 矩阵与威胁模型（与 `contracts/SealedCap.sol` 实物对齐，2026-12-23）

> EN summary: total public, individual sealed — with one voluntary
> exception: a claimer may reveal **only their own allocation** to claim
> (`requestClaimReveal` → `claim` with KMS `checkSignatures`). Price,
> desired, raw and non-claimers' allocations are never made publicly
> decryptable. Auditor decryption is post-close, time-boxed (≤30 days),
> revocable delegation via a per-sale context contract; `minBidders >= 3`
> is enforced in the constructor. Live evidence:
> `evidence/fhevm-live-20261223.md`, `evidence/delegation-live-20261223.md`,
> `evidence/escrow-claim-live-20261223.md`.
>
> 对应评审 Confidentiality design。原则（用户 2026-12-23 已批）：
> **总量公开+个人密封**——关窗后聚合 totalRaw 公开解密（mulDiv 明文
> 除数缩放，密文除法不存在），个人价格/额度/分配加密，公开地址/时序/
> 交易存在；不宣称元数据隐私；出价前 UI 明示总量公开。唯一自愿例外：
> claim 者为领取可公开**仅自己的分配**（见矩阵与下文），其余个人
> handle 永不公开解密。本表逐格对合约 ACL 调用核过（`FHE.allow` /
> `makePubliclyDecryptable` / delegation 守卫），非设计稿口径。

## ACL 矩阵（谁能解密什么）

| 数据 | 投标者本人 | 其他投标者 | 项目方（issuer） | 审计员（delegation 授权期内） | 公众/链上观察者 |
|---|---|---|---|---|---|
| 我的出价 price | ✅ | ❌ | ❌ | ⚠️ 关窗后授权期内 | ❌（仅见密文句柄） |
| 我的期望额度 desired（已密文钳制 ≤ cap） | ✅ | ❌ | ❌ | ⚠️ 同上 | ❌ |
| 我的 raw（定档后全/半/零） | ❌（无 allow 给本人） | ❌ | ❌ | ⚠️ 同上 | ❌ |
| 我的分配结果（未 claim） | ✅ | ❌ | ❌ | ⚠️ 同上 | ❌ |
| 我的分配结果（本人已 `requestClaimReveal`） | ✅ | ✅ 公开 | ✅ 公开 | ✅ | ✅ 公开（自愿、不可逆，仅 claimer 自己一份） |
| 聚合总需求 totalRaw（reveal 全部批次完成后） | ✅ 公开 | ✅ 公开 | ✅ 公开 | ✅ | ✅ 公开（已批披露，含超募倍数；部分聚合永不 reveal） |
| 分配总额 aggregate（allocate 全部批次完成后） | ❌ | ❌ | ✅ 仅聚合 | ⚠️ 同上 | ❌ |
| 档位阈值/供应上限/窗口/参与人数 | ✅ 公开参数 | ✅ | ✅ | ✅ | ✅ |
| 地址/时序/交易存在/deposit 金额 | ✅ 公开 | ✅ | ✅ | ✅ | ✅（诚实边界） |

公开解密对象只有两个，且都有前置条件：① totalRaw——`revealTotal`
分批（10/tx）全部完成才 `makePubliclyDecryptable`，不足 minBidders
（构造器链上强制 `minBidders >= 3`）直接 Cancelled、不 reveal；
② claimer 自己的 allocation——本人主动 `requestClaimReveal` 后才公开，
`claim(allocationPlain, signatures)` 以 `FHE.checkSignatures` 验该
handle 的 KMS 签名后才铸造。price/desired/raw 与未 claim 者的
allocation 永不 `makePubliclyDecryptable`，也不 `FHE.allow` 给 issuer
或审计员本人。

审计员授权语义（已实装并 live 验证，sale
`0x91709a70a8971a9fe1b4ba8102a120c8fbfd8295`：授权前拒→授权后解
66/33/0→revoke 后拒）：可审计 handle（price/desired/raw/allocation/
aggregate）持久 allow 给无私钥的 per-sale `SealedCapAuditorContext`，
审计员本人仍须持有有效 delegation 元组（delegator=context、
contractAddress=sale）才能解密；`delegateAuditor` 仅 issuer 可调，
且**投标期（phase=Bidding）禁止授权**（防审计员/马甲读活标），
auditor 不得为 issuer/sale/context/零地址，expiry 须在未来且
≤ now+30 天；`revokeAuditor` 即时撤销，过期自动失效；授权/撤销
事件链上公开（谁被授权可见，被授权内容不可见）。expiry 过期与伪造
total 对抗格为本地 mock 证据（`test/SealedCapDelegation.ts`），
live 只验 grant/decrypt/revoke 三段，如实标注不冒充。

规模守卫（与保密相关部分）：`MAX_BIDDERS=200` 硬上限、desired 密文
钳制 ≤ cap、构造器要求 `cap <= uint64.max/200`，totalRaw 聚合不溢出；
reveal 10/tx、allocate 5/tx 分批，50 人 mock 基准见
`evidence/scale-benchmark-20261223.md`（无 50 人 live，不冒充）。

## 威胁模型

| 威胁 | 缓解（实物） | 残余风险/诚实边界 |
|---|---|---|
| 抢跑/跟单（看别人出价再出价） | 出价全程密文，投标期 delegation 禁授权，窗口内无人可解密他人出价 | 地址与出价时序公开，大户参与本身可见 |
| 项目方偷看/定向抬价 | 个人 handle 不 allow issuer；issuer 仅得 allocate 完成后的 aggregate；issuer 本人禁出价、不得自任 auditor | 项目方可用马甲地址参与（女巫）或关窗后授权马甲 auditor 解全场，本件不解，文案明示；「issuer 只见总额」在 issuer 守规矩时成立 |
| 审计员越权/授权滥用 | 关窗后才可授权、限时（≤30 天）限域（一 sale 一 context）只读、可撤销、事件公开 | 授权期内审计员可见该 sale 全部可审计 handle，靠授权范围最小化与选人 |
| 分配结果推断（由 totalRaw 反推单人） | 只公布聚合 totalRaw，不公布逐人档位分布；minBidders≥3 链上强制、不足取消不 reveal；出价前 UI 明示总量公开 | 参与人数少时聚合仍可部分反推（知他人 raw 者可减法推断），小 n 是已披露的设计代价，不宣称消除 |
| claim 暴露分配 | claim 自愿；不 claim 则分配永密封（deposit 留托管，无 claim 死线） | 要领取必须公开自己分配（合约验签所需），保密在领取步让渡——已在 UI/README 明示 |
| 合约逻辑错误超发 | desired 钳制、mulDiv 缩放、totalPlain 与 allocationPlain 均 `checkSignatures` 验签、CEI+nonReentrant、一次性 claim/refund；18 个 mock 测试（含 delegation/escrow 对抗与 50 人规模）+ 三条 BSC testnet live 纵切对账 | 无第三方安全审计；mock gas/HCU 与主网可能不同；非生产级结算（flat deposit、无 partial fills、内部 ledger 非完整 ERC20） |
| 元数据关联 | 不宣称解决 | 地址复用/时序关联不在本件范围 |

## 验证状态（原探活清单已执行完毕，留证如下）

1. 官方模板 BSC testnet 部署与全流程 live：sale
   `0x79a57748efa1d49246f861815da52026f2a7f1a7`，3 笔加密出价→仅
   totalRaw=120 公开解密→验签 allocate→各自解密 66/33/0 对账
   （`evidence/fhevm-live-20261223.md`）。
2. delegation live 三段（拒→授→撤）：sale
   `0x91709a70a8971a9fe1b4ba8102a120c8fbfd8295`
   （`evidence/delegation-live-20261223.md`）；expiry/伪造 total 为
   本地 mock 对抗测。
3. escrow/claim 最小闭环 live：sale
   `0xcd303291c70ab3f8a0db783a6f369a427eeb900e`，claim 铸 66、
   zero 分配退款、issuer 提现、未 claim 者 deposit 仍托管
   （`evidence/escrow-claim-live-20261223.md`）；cancel 退款路径仅
   mock 验，未 live 跑。
4. hosted 前端真浏览器加密出价：tx
   `0x44956ace638432101deae226b15d6ee5b4bf966160bd564ed724daff8076a97c`
   （`evidence/browser-hosted-bid-20261223.md`）。
5. 未做（不冒充）：主网部署、安全审计、生产级结算、50 人 live。
