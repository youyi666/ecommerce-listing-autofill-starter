# 电商商品资料打包与自动上架预填脚手架（AI Agent 友好版）

一套**开源、透明、零黑盒**的电商商品搬运与上架辅助脚手架，基于 Node.js + Playwright，专门设计给**电商运营人员 + AI 编程助手（如 Trae 国内版 / 通义灵码 / Cursor / Codex / Claude Code）**配合使用。

> **核心原则**：复用本机已登录浏览器会话，完成「① 指定链接采图/视频打包 → ② 素材规格预检与防重复上传 → ③ 发布页表单自动预填」，**并刻意停在「最终提交」之前由人工复核点击发布**，既节省 80% 重复搬砖，又避免误发违规。

---

## 为什么提供「开源代码 + AI Agent」，而不是直接发一个打包好的 `.exe` 软件？

很多刚开始接触自动化的运营朋友都会想：「能不能直接给我一个点一下就能用的现成软件？」

电商网页自动化有一个绕不开的客观规律：**淘宝/天猫、拼多多、京东、抖音的网页结构、表单字段名、防爬策略每隔几周就会微调**。
- 如果别人给你打包一个黑盒 `.exe` 软件：只要某天平台改了一个按钮或弹了新校验，软件立刻报错罢工，你只能干等原作者有空帮你修，修一次换一版，很快就会用不下去；
- 如果你手里有这份**开源代码 + 一个 AI 编程助手（哪怕你一行代码也不会写）**：
  1. **自主运行**：把整个文件夹丢进 Trae 国内版（免代理、免费、全中文），告诉它你要干什么，它自动帮你装环境、跑脚本；
  2. **随时自修**：哪天拼多多或天猫改版报错了，把报错截图或文字贴给 AI 助手，3 分钟自己就能修好继续用；
  3. **无限扩展**：先跑通第一个平台，后面直接让 AI 照着模板把其余平台（淘宝/拼多多/京东/抖音）一个个接进来，完全掌握在自己手里。

---

## 整体架构（两层解耦，5 大平台通用）

```text
指定商品链接 (京东 / 淘宝 / 1688 / 拼多多 / 抖音)
        │
        ▼  [第 1 层：资料采集与打包]  src/collect_product_bundle.cjs
本地标准商品资料包 (./output/<时间>_<商品>/)
  ├── product_draft.json     # 标准化商品草稿（标题、价格、规格、参数、素材清单）
  ├── media/main/            # 主图
  ├── media/detail/          # 详情图
  └── media/video/           # 主图/详情视频
        │
        ▼  [第 2 层：预检与发布页自动预填]  src/media_preflight.cjs + src/autofill_publish_page.cjs
目标平台发布页（天猫 / 淘宝 / 拼多多 / 京东 / 抖音）
  ├── 自动填标题、价格、编码、类目属性、销售属性（读回校验）
  ├── 素材 ≤500KB 预检 + SHA-256 防重复上传保护
  └── 填完截图停在「提交」前，保持浏览器打开供人工核对后手动提交
```

---

## 零基础 Windows 三步上手（全程无需海外网络代理）

1. **装一个免代理的中文 AI 编程助手**：
   - 首选：**Trae 国内版**（[https://www.trae.cn](https://www.trae.cn)，免费、国内直连、中文界面）；
   - 备选：VS Code + 通义灵码 / CodeBuddy，或 Cline 插件接 DeepSeek / 智谱 API；
   - 有海外网络代理的用户也可以直接用 **Codex / Claude Code / Cursor**。
2. **下载本项目到本地文件夹**（例如 `D:\ecommerce-autofill`），用 Trae 打开这个文件夹。
3. **打开项目里的 [`AGENT_PROMPT.md`](AGENT_PROMPT.md)**，把里面的中文指令直接复制发给 AI 助手，按提示一步步跑通即可。

---

## 命令行快速预览（给有经验的开发者 / AI Agent 参考）

```bash
# 1. 安装依赖（国内建议先切 npmmirror）
npm install
npx playwright install chromium

# 2. 运行自带单元测试（零浏览器依赖，验证环境正常）
npm test

# 3. 演练预填计划（不启动浏览器，仅校验草稿 + 类目映射规则）
node src/autofill_publish_page.cjs \
  --plan-only=1 \
  --draft=examples/sample_product_draft.json \
  --category-map=examples/category_map_template.json \
  --title="家用台式即热净饮机 4L免安装" \
  --color="奶白色"

# 4. 从指定商品链接采集图片与视频打包成标准资料包（复用本机持久化浏览器）
node src/collect_product_bundle.cjs --url="https://你的商品链接"

# 5. 在目标发布页自动预填（始终停在最终提交前，人工复核提交）
node src/autofill_publish_page.cjs \
  --publish-url="https://你的目标平台发布页链接" \
  --draft=output/<你的资料包>/product_draft.json \
  --category-map=examples/category_map_template.json \
  --title="人工核对过的最终标题" \
  --color="奶白色"
```

---

## 目录说明

| 文件 | 作用 |
| --- | --- |
| [`AGENT_PROMPT.md`](AGENT_PROMPT.md) | 零代码小白直接复制发给 AI 编程助手的 4 套分步提示词 |
| [`docs/PITFALLS_CHECKLIST.md`](docs/PITFALLS_CHECKLIST.md) | 真实跑通天猫/京东上架后总结的 6 大核心踩坑清单 |
| [`src/collect_product_bundle.cjs`](src/collect_product_bundle.cjs) | 持久化浏览器商品图片/视频/参数采集与资料包打包器 |
| [`src/autofill_publish_page.cjs`](src/autofill_publish_page.cjs) | 通用表单自动预填引擎（含字段映射、整数保护、回读校验与人工接管） |
| [`src/media_preflight.cjs`](src/media_preflight.cjs) | 主图/详情图/视频清点与 500KB 体积预检 |
| [`src/upload_guard.cjs`](src/upload_guard.cjs) | 基于 SHA-256 指纹的同商品防重复上传保护 |
| [`examples/`](examples/) | 脱敏示例草稿 `sample_product_draft.json` 与类目映射模板 |
| [`test/starter.test.cjs`](test/starter.test.cjs) | 核心纯函数单元测试（`npm test` 一键运行） |

## 合规与安全边界
- 本项目**不内置任何绕过登录、验证码、滑块或风控的代码**；遇登录或验证页自动暂停等待人工操作。
- 请仅采集您拥有合法授权或自有经销权の商品资料，并严格遵守各电商平台商家规则。
- 预填脚本默认不点击最终「发布/提交」，请务必人工复核类目、资质与价格后再上架。
