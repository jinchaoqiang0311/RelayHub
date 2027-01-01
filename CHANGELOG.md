# Changelog

本文件记录用户可感知的变更。格式参考 Keep a Changelog。

## [0.18.7] - 2027-01-01

### 新增

- **中转站页「刷新全部站点」按钮**：逐个刷新各站点余额、Key 列表与会话状态；通用模式站点自动跳过；
  部分站点失败时汇总提示（会话失效的站点可单独重新登录），刷新期间按钮禁用防连点。

## [0.18.6] - 2026-12-16

本轮集中还「安全欠账」：加密域、指纹校验、事务日志、存储容错与 IPC 暴露面。

### 安全

- **Key 与令牌不再明文落盘**：加密只认 password/token/apiKey/accessToken/cookie 这几个字段名，
  且遇到数组直接跳过，导致站点 `keys[].key`、手动入口的 `rawKey`、会话 `refreshToken` 都是明文。
  改为按路径白名单加密（`stations[i].password|accessToken|…`、`stations[i].session.*`、
  `stations[i].keys[j].key`、`agents.*.entries[j].rawKey`）；分组名等同名非敏感字段不受影响，
  历史明文文件读取时不报错、下次保存自动升级为密文。**注意**：0.18.6 写出的 store.json 不能被
  0.18.5 及更早版本正确读取，降级前请先备份数据目录。
- **站点会话不再下发渲染层**：`stations:list` 原先把整个站点对象（含 `session.cookie` /
  `session.accessToken`）交给页面脚本，等于把可直接接管账号的凭据暴露给渲染进程。改为白名单投影，
  只给展示字段与 `hasPassword` / `hasSession` 能力标志，Key 统一打码。
- **写入前指纹二次校验**：部署时把 `readLive` 读到的指纹带进写入层，用户在写入窗口内用 CLI 改了
  配置会明确报 `E_CONCURRENT_MODIFY` 而不是被静默覆盖；新建文件时也会检测「已被抢先创建」。

### 修复

- **撤销不再丢历史**：撤销原先用最近 200 条日志整文件重写，205 条会被截成 200 条。改为追加墓碑
  `{type:'undo', of:<id>}`，历史一条不丢；撤销本身也做指纹校验，文件被外部改过时宁可失败也不覆盖。
- **坏 store.json 不再白屏**：保存时轮转 `store.json.bak`（坏文件不会覆盖上一个好快照），读取失败
  自动回退备份；主文件与备份都坏时进入只读模式并显示「数据文件损坏」提示页（可打开数据目录、
  处理后一键重新加载）。损坏文件原样保留，并复制 `store.corrupt-<时间戳>.json` 留证。
- **删除入口会识别解析失败**：配置文件解析失败时 `stripOps` 返回空数组，原实现会「删了入口但没剥
  路由」，留下指向空 Key 的悬挂配置；现在与部署一样明确报错并保留入口。
- **删除站点改为级联**：仍被 Agent 入口引用时要求二次确认（`E_STATION_IN_USE` 并回传受影响入口），
  确认后逐个剥离 Agent 配置里的路由、删入口，并清理本地价格库中的该站点数据（单条失败会汇总提示）。
- **设置页两个「保存」按钮点了没反应**：充值比例、备份保留两个分区共用同一个元素 id，事件只绑到
  第一个；改为各自独立 id 并分别绑定。
- 设置页版本号改为读取 `app.getVersion()`，不再硬编码。

### 测试 / CI

- 新增 `test/secure-store.mjs`、`test/deploy-safety.mjs`、`test/store-recovery.mjs`、`test/ipc-surface.mjs`
- `test/smoke.mjs` 增加 grok / openclaw / hermes 的写入与剥离往返；`test/ui-check.mjs` 增加重复 id 守卫
- CI 与 Release 工作流补 `node --check` 检查 CJS 入口，并执行全部新测试；新增 `pnpm test` 聚合脚本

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
