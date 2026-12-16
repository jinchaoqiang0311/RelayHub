# Changelog

本文件记录用户可感知的变更。格式参考 Keep a Changelog。

## [0.18.5] - 2026-12-15

### 修复

- **会话失效自动重登真正生效**：`refresh` 里重建客户端时用的是 `const` 变量，401 后重新赋值抛
  `Assignment to constant variable` 又被 `catch` 静默吞掉，自动重登从未执行。改为可变引用后，
  已保存密码的站点在会话过期时可静默续期，无需再手动点「重新登录」

## [0.18.4] - 2026-11-27

### 新增

- **AI 排行榜页**：侧栏内嵌 aipaihangbang.cn，可后退/刷新/浏览器打开
- **密码自动保存 + 一键登录**：会话失效后点一下即恢复，无需重输密码（DPAPI 加密存储）
- **会话失效自动重登**：后台同步遇 401 且已存密码时静默续期，用户无感
- **自动更新**：electron-updater 走 GitHub Releases，启动/每 6 小时检查

### 修复

- 主窗口 webviewTag 未开启导致内嵌网页空白
- webview shadow DOM iframe 默认 150px 高度裁切（guest 视口穿透修复）
- 内嵌页布局溢出（webview 占满可视区）
- 主进程 app 事件注册对 ELECTRON_RUN_AS_NODE 环境的防御

## [0.18.3] - 2026-11-18

### 首个公开版本

- 多站点账号管理：协议自动探测（new-api/one-api 系 / Sub2API / Anthropic 直连 / 通用）
- 登录：账号密码 + Turnstile 浏览器代登（含新版 new-api Bearer/refresh 轮换、15 分钟 token 自动续期）
- 一键下发：6 个 Agent 适配器（claude/codex/gemini/grok/openclaw/hermes），先备份→指纹校验→原子写→事务日志→可撤销
- 打码 Key 自动补拉（429 退避+缓存）
- 站点级充值比例 + 定价抓取（billing_expr 表达式解析：多档/缓存价/按次，LiteLLM 价格表）
- 模型验真四模式：真实调用/列表校验/身份探测/注入检测（token 消耗提示）
- 比价页：本地价格库覆盖式更新 + 站点/公司/模型/分组四级级联筛选 + 最低价标记
- 数据看板：站点健康度/余额/今日消费/Key 总量/Agent 矩阵
- 自动同步：启动/30 分钟/窗口聚焦；Key 轮换只重写受影响入口
- CLI 与 GUI 共用数据
- CI（Windows/Ubuntu × Node 22/24 测试矩阵）+ Release 工作流（打 tag 自动出安装包）
- 品牌资源：logo 多形态 + 多尺寸位图 + 托盘图标
- 稳定性：代理环境变量归一化、网络服务入进程、GPU 软渲染回退、崩溃留痕
