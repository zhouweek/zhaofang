# 京居 · 北京租房信息看板

正式统一入口：**https://jingju-beijing.onrender.com**。首页提供房东录入与租客查询两个入口，Render 免费实例已上线，正式数据保存到维格云。

信息提取默认采用免费代码规则，无需 AI 密钥、外部模型或调用费用。支持带标签的小区字段、社区/公寓等常见名称、整租与单间户型、中文或数字户型、明确月租（含千元和千分位）、面积、付款方式、地铁号线、宠物要求、配套及明确入住日期。价格区间、多套不同租金、模糊入住日期会留空；地域缺失时不根据“人大附近”等地标推测。提交前仍需人工核对。

房源新增两个选填字段：`楼层`（文本，如5层、12层/共18层、地下1层）和 `是否有电梯`（有/无/未知，允许不填）。“步梯5楼”可预填为5层、无电梯。房东录入和管理员审核均可修改，租客看板与详情展示。已有维格表可运行 `node --env-file=.env scripts/provision-vika.mjs --add-floor-fields` 添加这两列，保留原有字段。

分享输入框支持整段小红书分享文字，自动识别标题和 `xiaohongshu.com`、`xhslink.com`、`xhslink.cn` 的 HTTPS 链接。提交后，“来源链接”保存识别到的URL，“分享原文（管理员可见）”保存分享文字，“房源原文（管理员可见）”保存手工补充的完整正文（未提供则留空）。原文字段不进入公开看板；手机号和微信号仍被拒绝。代码不打开短链接、不抓取笔记，省略号后的正文不会被自动补出。只提供分享文字也可入库待审核，补齐区域、小区、户型和月租后才能发布。

现有维格表可运行 `node --env-file=.env scripts/provision-vika.mjs --add-source-fields` 添加两个私有原文字段；当前房源表共25列。历史未保存的正文不会自动恢复。

已实现：公开直租筛选、房源提交与结构化预填、管理员审核、租客需求、匹配、举报复核、专属状态管理、消息队列、会员台账、UGC赠送、付费置顶到期排序、维格云持久化及 n8n 工作流。无小红书爬虫，无手机号/微信号字段。

## 本地运行

需要 Node.js 22.13+（使用内置 `node:sqlite`，Node 22会提示实验性API）。无需安装 npm 依赖。

```sh
npm run demo
```

访问 http://localhost:3210 。演示模式有6条明确标注的虚构房源，没有原帖，不能联系、举报或购买置顶。演示管理员密钥为 `demo-admin-local-only`，只允许绑定本机。演示与正式数据库分离。

正式运行：

```sh
cp .env.example .env
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
# 将输出填入 ADMIN_TOKEN；再独立生成一次填入 AUTOMATION_TOKEN。
# 按需填写 AI、Vika、企业微信群 Webhook。
npm start
```

也可以执行 `npm run setup`，自动在私有 `.env` 中生成独立管理员、自动化和n8n加密密钥，保留已有非空配置；脚本不回显密钥。

Docker Hub不能访问时，可运行同一版本官方npm包：

```sh
npm install --prefix data/n8n-runtime --no-audit --no-fund n8n@2.0.0
npm run n8n
```

n8n界面为 http://localhost:5678 ，只监听本机。其业务配置保存在 `data/n8n`，运行包保存在 `data/n8n-runtime`。`N8N_APP_BASE_URL` 指定工作流HTTP目标；当前已设置为公网 `https://jingju-beijing.onrender.com`。修改目标后重新导入、发布并重启n8n。

`npm run n8n:import` 可直接导入四个工作流并绑定私有自动化凭据；默认停用，重复运行不覆盖已导入修改。`npm run vika:provision` 在私有 `.env` 配置真实Vika Token后，自动定位“北京直租信息看板”空间、创建/复用四表并核验字段。当前实际部署状态见 `deliverables/部署进度.md`。

`npm run n8n:publish` 保存导入版本并发布四个工作流，随后重启n8n加载调度。当前工作区的四张Vika表已创建、字段已核验、同步已实测成功，四个每分钟工作流已激活。私有凭据与运行数据库不会放入交付包。

批量种子导入：`npm run seeds:import -- <真实房源JSON文件> --dry-run` 先检查格式，去掉 `--dry-run` 才会入库待审核。同目录交付说明在 `deliverables/批量录入说明.md`。脚本只处理用户手工提供的原帖链接与文案，不抓取小红书、不生成虚构房源。

正式库为空，不会把示例当种子数据。真实30条种子需人工授权采集、提交和审核。

本地演示默认使用 `data/{demo|production}` 中的 SQLite。免费线上部署设置 `DATA_BACKEND=vika`：四张维格云业务表保存正式数据，私有“系统状态（勿公开）”表保存管理链接哈希、通知、权益关联和写入恢复状态。服务器只使用内存中的 SQLite 查询索引，不写数据库文件、不需要付费磁盘，重启后从维格云恢复。

## 目录

- `server.mjs`：持久化、鉴权、表单、审核、匹配、权益、消息队列与集成接口。
- `lib/schema.mjs`：四表固定字段（与原方案一致）。
- `lib/domain.mjs`：输入校验、解析提示词、规则后备、匹配规则。
- `lib/vika.mjs`：官方 Vika Fusion API 适配器。
- `public/`：移动端适配界面，无第三方前端依赖。
- `deliverables/搭建与运营手册.md`：从配置到冷启动的操作手册。
- `deliverables/vika-schema.json`：四表字段和三表单配置参考，不是Vika一键导入格式。
- `deliverables/n8n/`：四个可导入的工作流，默认停用。

重新生成配置：`npm run generate`。

## Docker

在 `.env` 另加独立的 `N8N_ENCRYPTION_KEY`。运行 `docker compose up -d --build`，本机看板端口3210，n8n端口5678。创建n8n管理员账户，导入4个JSON工作流，配置Header Auth凭据后启用。Docker中的工作流URL默认 `http://app:3210`。

Docker配置目前供本机联调。对公网服务需配置域名、TLS反向代理、`PUBLIC_BASE_URL`，再开启访问；不可把本机演示模式公开。n8n管理界面只向本机暴露，远程管理用SSH隧道。生产镜像版本需按部署环境验证后固定；此处未实际运行Docker。

## 当前外部接入边界

本地链路可独立运行。未配置实际Vika、AI、n8n、企业微信账号时，不会假装同步或通知已完成。

线上 Vika 是唯一持久化存储。每次业务提交先写私有恢复日志，再写业务表，确认成功后返回；接口串行执行，避免公开未保存的状态。启动和每分钟访问刷新都会回读四张表字段。审核及举报复核建议使用应用管理界面，以同时生成下架通知；维格云直接改房源状态会在下次刷新时产生通知。维格表提交者没有自动生成的专属管理链接；需要专属链接时使用应用表单。

Render 免费部署使用 `render.yaml`，实例选择 Free（$0），不添加磁盘。运行 `node --env-file=.env scripts/provision-system.mjs` 核验私有状态表，再用 `npm run render:env` 生成私有环境变量包。仅上传到本人 Render 服务环境变量，禁止提交 `.env` 和 `data/` 到 Git。可运行 `npm run check:cloud` 验证重启及写入中断恢复，测试使用隔离的模拟维格云，不污染真实房源表。

免费实例闲置后会休眠，首次访问需等待启动；免费时长和流量受 Render 工作空间额度限制。当前方案只支持单个服务实例，禁止同时启动第二个指向相同维格表的写入实例。n8n 暂时运行在本机，本机关机后定时推送停止；房源提交、查询与手工审核由云端独立处理。

只有官方企业微信群机器人Webhook可以自动通知。公开房源群用 `WECOM_WEBHOOK_URL`，内部管理员群用独立的 `WECOM_ADMIN_WEBHOOK_URL`，避免向公开群发送内部提醒。个人微信群提供复制文案、关键词链接和手工发送确认，未实现个人微信机器人、自动踢人、关键词监听。通知投递采用可重试队列；外部Webhook超时可能重复送达，需按消息内容核对。

会员优先对接当前由管理员执行，会员需求页每分钟刷新匹配结果。未接入微信个人自动上新提醒。线上支付、房源真假自动鉴定、合同交付和导流分成未实现；台账依据管理员确认的线下收款或赠送开通。

## 验证

```sh
npm run check
```

交付验证结果见 `deliverables/验收记录.md`。Vika实际接入与n8n运行已验证；真实AI调用、企业微信发送与Docker运行仍需实际凭据/部署环境验证。
