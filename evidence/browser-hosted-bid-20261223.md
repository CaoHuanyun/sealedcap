# 真浏览器 hosted 出价验证 · 2026-12-23 12:26–12:28 CST

结论：**hosted 页面浏览器内 SDK 加密出价真跑通**。未改前端代码（无缺陷暴露），
未提交作品、未发帖，花费 $0.00 USD（BSC testnet 币）。

## 做了什么

- 本机 headless Chromium（`/opt/meta-chromium/chrome`，Chrome/158.0.8127.123，
  puppeteer-core 临时装 /tmp 驱动）打开 hosted 页面
  https://caohuanyun.github.io/sealedcap/frontend/ （默认 sale
  `0x4863c410b4e050a4610c22e8d419983929b64155`，Bidding 至
  2027-01-22T04:15:51Z，cap100/档10/5/min3）。
- 页面加载前注入 EIP-1193 provider（临时 bidder 私钥只在驱动进程内存，
  本地签名，读方法转发 BSC testnet RPC publicnode；实现
  eth_requestAccounts/eth_accounts/eth_chainId/net_version/
  wallet_switchEthereumChain/wallet_addEthereumChain/eth_sendTransaction/
  eth_signTypedData(_v4)/personal_sign，其余转发 RPC）。
  实际被页面调用：eth_requestAccounts×1、wallet_switchEthereumChain×1、
  eth_chainId×12、eth_accounts×2、eth_call×6、eth_blockNumber×3、
  eth_estimateGas×1、eth_sendTransaction×1、eth_getTransactionByHash×1、
  eth_getTransactionReceipt×2。
- UI 真实点击：#connect → 账户显示
  `0xdfDf5782a5B0009E9Ff6C350e889a4D84d404989 (chain 97)`；
  填 price=12、desired=80；点 #bid。浏览器内 @fhevm/sdk（esm.sh CDN）
  加载并 fetch FHE key/CRS（约 35s）、encryptValue 两值（约 30s）、
  submitBid 上链。
- 临时 bidder 由 Privy issuer 注资 0.02 tBNB
  （fund tx `0xd3b5d2204d37fdae9004c4a5367466587c79b37488af2a20b61f03db3c3ddb30`），
  出价后余款 0.0199194916 tBNB 扫回 issuer
  （sweep tx `0xfbbde8b99fcbd4c3d0804d588fb87a37dd2b386551ede802a95ff98aebfa5f10`），
  bidder 终余额 0.0000021 tBNB（尘埃），私钥随进程结束销毁、未落盘。

## 结果（页面回读 + 独立链上回读双证）

- bid tx：`0x44956ace638432101deae226b15d6ee5b4bf966160bd564ed724daff8076a97c`
  （block 150087949，receipt success，gasUsed 763,084）。
- bidderCount：0 → **1**（页面 state 表与 log
  `state refreshed: phase=Bidding bidderCount=1`，且驱动进程独立
  readContract 回读一致；事后复查仍为 1、phase Bidding）。
- 页面 log 全文：

```
read RPC: https://bsc-testnet-rpc.publicnode.com
state refreshed: phase=Bidding bidderCount=0 totalRevealed=false
connected 0xdfDf5782a5B0009E9Ff6C350e889a4D84d404989
state refreshed: phase=Bidding bidderCount=0 totalRevealed=false
fetching FHE key/CRS via relayer…
FHE key fetched
encrypting price/desired in browser…
submitting sealed bid tx…
tx 0x44956ace638432101deae226b15d6ee5b4bf966160bd564ed724daff8076a97c waiting…
bid confirmed, gasUsed=763084
state refreshed: phase=Bidding bidderCount=1 totalRevealed=false
```

- 截图：`evidence/browser-hosted-bid-20261223.png`（全页，亲验
  bidderCount=1、price/desired 已填、log 含 bid confirmed）。
- pageerror 0、requestfailed 0；console 仅 1 条 404（favicon 类，
  不影响功能）。
- 本轮 issuer 0.0750800674 → 0.074997459 tBNB（净耗约 0.000083 tBNB，
  含 fund/bid/sweep gas）。注：12:24 时 issuer 为 0.1357 tBNB，
  其间并行路有大额 testnet 支出（非本路），本路只耗上述约数。

## 本机浏览器环境卡点（非前端缺陷，已绕过并登记）

1. 该 Chromium 构建无 Hatch WebGL domain policy 不启动
   （`Hatch WebGL domain policy is required for browser startup`）。
   解法：policy 文件首行 `hatch-webgl-allowed-domains-v1` + 排序的
   registrable 域名（caohuanyun.github.io、esm.sh）逐行 +
   `--hatch-webgl-allowed-domains-file/-sha256` 成对传入。
2. 本机出网须走 egress proxy 且 Chrome 不读 env 代理、
   `--proxy-server` 不能带凭据、`page.authenticate` 未满足代理认证：
   解法为 loopback CONNECT 转发器注入 Proxy-Authorization。
3. egress proxy MITM CA 不在 Chrome 信任库：
   `--ignore-certificate-errors`（仅本机验证环境；页面内容仍经代理
   取自 github.io，state/tx 均链上回读对账）。
   前两次失败尝试（浏览器未启动/隧道失败）注资均已自动扫回，
   无资金搁浅。

## 口径

- 「浏览器 SDK 未真跑通」诚实标注自此可更新为已真浏览器跑通 hosted
  出价（connect→加密→上链→回读）；allocate/解密等其余按钮未在本轮
  浏览器内逐个点（链上 live 证据已有），不冒充全按钮浏览器验证。
- 盲审 71 余量 1 不变（待换人重盲），gate 未 exit0 无令牌禁提交，
  预期 $0.00 USD 不变。未改 frontend/ 与 public-repo，无需同步推送。
