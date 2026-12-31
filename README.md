# ForgeStride（暂定代号：铁步）

面向国内「**力量 + 跑步/有氧**」双修人群（Hybrid Training，天然兼容 HYROX 备赛者）的科学训练记录、双轨负荷复盘与高颜值战报精品 App。

> **当前阶段**：V1.0 研发落地已完成 M1–M7（共享契约与 150 动作库、科学算法核与 FIT/GPX 解析器、Hono+Prisma+PG16 服务端、移动端全模块及合规/埋点/部署配置），待 macOS Xcode 真机/TestFlight 验证及国内 ICP/APP 备案。

## 核心亮点（V1.0 全模块）
- **打破数据孤岛**：统一解剖学 18 肌群模型与双轨综合负荷（Hybrid Load），同时计入力量有效组数与跑步/骑行/划船的冲击和心肺负荷。
- **结论一眼懂 + 科学可溯源**：首页以热力图、ACWR 状态灯与人话建议呈现直觉结论；点击即可查看透明公式（Epley e1RM、Banister TRIMP、EWMA ACWR、Jack Daniels VDOT）与本次代入数值。
- **极速记录与无感同步**：约 150 个中英双语动作库、单手极速录组 + 弱网离线队列，iOS 原生增量同步 Apple HealthKit 并支持 `.fit` / `.gpx` 导入去重。
- **小红书爆款战报工坊**：内置暗黑机能卡、极简杂志白瓷卡、**透明 PNG 数据贴纸**三套模板，断网也能本地高清导出 `3:4` / `9:16` / `1:1`。

## 技术栈概览
- **移动端**：React Native + Expo（`expo-dev-client`）、TypeScript、Skia / ViewShot、`expo-sqlite` 离线 Outbox 队列、Apple HealthKit
- **共享核心**：`packages/science-engine`（纯 TS 算法核 + FIT/GPX 解析 + Vitest 单测）
- **服务端**：Node.js 22 + Hono + Prisma + PostgreSQL 16（Cloud-First，部署于阿里云/腾讯云国内区）

## 快速开始（W1 已就绪）

```bash
# 安装全部 Monorepo 依赖（使用 .npmrc node-linker=hoisted）
pnpm install

# 运行共享类型校验与科学算法单测（含黄金算例 A/B）
pnpm test
pnpm typecheck

# 在配备 Xcode 的 Mac + iPhone 真机上启动 Expo dev-client
cd apps/mobile
npx expo prebuild --platform ios
npx expo run:ios --device
```

## 文档索引
- 📄 [PRD.md](./docs/PRD.md) — V1.0 产品需求文档（定位、品牌候选、4-Tab 架构、M1–M6 规格、视觉 Tokens 与 Free/Pro 预留）
- 🧮 [SCIENCE_ALGORITHMS.md](./docs/SCIENCE_ALGORITHMS.md) — 运动科学算法数学规范（18 肌群权重、e1RM、衰减模型、双轨负荷/ACWR、干扰规则、六边形段位与两组已验算黄金算例）
- 🏗️ [ARCHITECTURE_AND_SCHEMA.md](./docs/ARCHITECTURE_AND_SCHEMA.md) — Monorepo 工程结构、PostgreSQL 11 张表设计、弱网离线队列状态机、HealthKit/FIT 管道、API 契约与国内合规清单
- 🗓️ [ROADMAP_V1.md](./docs/ROADMAP_V1.md) — 8 周全职 V1.0 研发排期、备案与小红书 Build in Public 并行线、风险矩阵与 TestFlight 上线 DoD
