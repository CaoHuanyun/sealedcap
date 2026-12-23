# Judge sale (default hosted sale) · 2026-12-23

- Pages §8 复核：curl https://caohuanyun.github.io/sealedcap/frontend/ 200，
  index escrow 命中 4、app.mjs escrow 命中 15——§8 Escrow/claim 面板已上线
  （盲审抓取时 CDN 未传播，现已传播）。
- 合约修复：constructor `minBidders_ >= 3` 链上强制（原 >=1 靠部署自觉），
  npm test 16 passing。
- Judge sale 部署：`0x46366c0bc3bdf28d3b3f7a2ac5ddb195c61f31df`
  (auditorContext `0x49E10CD4247e784BEa089c78bbf7903992217d8D`)，
  deploy tx `0x02d294d820719af2a17f651221b8c55c7385668ce04df43b44764d5725de3f9f`，
  gasUsed 5,694,779，cap100/tiers10-5/minBidders3，
  depositAmount 0.001 tBNB，deadline 2027-01-19T12:00:00Z。
- Seed 3 加密出价 (12,80)(7,80)(3,50) 各托管 0.001 tBNB：
  bid tx `0x4299d00525b69c1b19b1bcb938ed126b093cd62f789bb27add3200b9869f87ba` (761,464) /
  `0x85805510a16ab854589cc4a60b63ca845d37a6fc82d5be5e49fe3b23b626273f` (748,292) /
  `0x73d32db29c173ad82cb885ae5fdd1964c4b5b9eed5ea0bab72649b65c3dc7a4b` (744,352)；
  bidderCount=3、sale 余额 0.003 tBNB，read-state 回读一致。
  截止后任何人可 close/reveal/allocate，seed bidders 可 claim。
- 前端默认 sale 已切 judge sale（index/read-state/README/frontend README
  同步，旧 0x4863c410…/2027-01-22 口径 grep 残留 0），frontend README
  浏览器 SDK 口径改为真浏览器已跑通（tx 0x44956ace…a97c）。
- 视频重录：evidence/sealedcap-demo-20261223.mp4 180s/6幕，escrow live
  口径+judge sale+hosted 实机截图，sha256
  49242ebca156d789e0b13c85d3cbc6fa334bd0ca3d65c1b933b878304ce0a0ae。
  新版已上传 https://youtu.be/baID6svhgC4（180s，escrow/judge-sale 口径）。
