# HaoLi — 前端页面（GitHub Pages）

- 线上前端：https://orlando-lingmou.github.io/haoli-web/
- Render 后端健康检查：https://lizhi-gift-assistant-api.onrender.com/api/health

本仓库仅托管纯静态前端页面，不包含任何 API Key 或服务端源码。采用浅色毛玻璃与柔软新拟态界面，桌面使用手风琴选礼卡，手机使用文件夹堆叠卡，保留原有“礼”字图标。

GitHub Pages 从 `main` 分支根目录发布。公开的 `app-config.js` 指定 Render API 地址，资源使用相对路径以支持 `/haoli-web/`，脚本和样式带有内容版本号。

前端源码和构建脚本位于 `Orlando-LingMou/multi-ai-codex` 的 `HaoLi` 分支。顶部“接入”入口提供 Codex MCP 和 HTTP API 配置说明。更新时在 `lizhi-gift-assistant` 中运行下列命令，将生成的文件与 `fonts/` 目录同步到本仓库并提交到 `main`。

```bash
FRONTEND_API_BASE_URL=https://lizhi-gift-assistant-api.onrender.com npm run build
```

发布文件为 `dist/index.html`、`dist/agent.js`、`dist/agent.css`、`dist/app-config.js`、`dist/.nojekyll` 和 `dist/fonts/`。思源黑体衍生字体随站点自托管，许可见 `fonts/LICENSE.txt`；手机优先调用系统苹方，没有苹方的设备自动回退思源黑体。模型与 Firecrawl 密钥在 Render 服务环境变量中配置。后端跨域配置使用 `https://orlando-lingmou.github.io` 这个 Origin。

网站支持参考图入口和已筛选礼物的相关度排序，并可展示本轮联网搜索来源。真实能力取决于后端模型权限与配置；公开商品链接提取、方舟搜索和可选 Firecrawl 分别处理不同来源。后台 Key 不放在本仓库。所有者接入教程见主仓库 `lizhi-gift-assistant/ARK_SETUP.md`。
