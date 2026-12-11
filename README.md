# 成交雷达 · 大额成交动态

[打开 GitHub Pages 预览](https://jennychiu68.github.io/whale-tracking/)

查看黄金、白银、WTI 和 Brent 的链上永续行情，以及近期大额成交、成交明细和成交地址的当前持仓。页面通过 Hyperliquid 的公开接口和 WebSocket 获取数据，支持 Web 与 App 展示模式。

GitHub Pages 从 `main` 分支的 `docs/` 目录发布。站点源码位于该目录。

本地运行需要 Node.js 22 或以上版本。

```sh
npm run dev
npm run check
npm test
```

启动后打开 `http://127.0.0.1:4173/`。
