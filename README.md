# BioLit 论文库 · 科研人专用（DSH 插件 `dsh-bio-library`）

在 DSH 安装（推荐，桌面应用）：打开侧栏 **插件** 页 → 点 **添加插件** → 在「包名或地址」输入 `dsh-bio-library`（或精确版本 `dsh-bio-library@1.1.0`）→ 安装 → 立即启用 → 重启 DSH。离线场景在同一个输入框粘贴 `dsh-bio-library-<版本>.tgz` 的绝对路径即可。

首次启用后，打开插件顶栏「设置 → 运行时组件」点「下载并安装运行时」（约 49 MB，含便携 Python + ONNX 运行时，解压到 `%DSH_HOME%\bio-library-data\_data\runtime\`），即可使用 PDF 解析、全文检索与 AI 归类；语义预筛的本地 Embedding 模型（约 134 MB）另为可选下载。主包不含模型与运行时二进制。

> 命令行安装只适用于命令行启动的 DSH（web profile）：`dsh plugin --profile web add dsh-bio-library`。**不要在 DSH 桌面应用运行时执行 `dsh plugin --profile desktop add ...`**：desktop profile 由 Electron 桌面应用独占（profile 的 `package.json` 文件锁），命令会等锁约 120 秒后失败；桌面应用请用上面的「添加插件」面板。

> beta.11（几千篇规模优化）：分类树不再按节点复制论文（整库刷新开销降一个数量级）；相关论文去掉 N+1 查询；搜索命中页码改 SQL 过滤；后台扫描/全文补抽走独立 Python worker，不再阻塞界面；上传分块（≤48MB/批）；settings / taxonomy / 笔记 / reading 全部原子写；reading 状态按论文拆文件并加锁（修复并发覆盖）；修复「新增顶级分类拆坏上一个分类」的 bug。详见 [docs/BETA10_TO_BETA11.md](docs/BETA10_TO_BETA11.md)。

- 运行时按需下载：首次安装后在设置里一键下载便携 Python（含 PyMuPDF 与 pypdf 回退）与 ONNX 运行时到数据目录，不需要自己安装 Python 或配置环境变量；另带 262 节点科研分类树（以生命科学为基础，支持任意学科扩展）。
- 上传扫描只抽取前 2 页用于元数据与 AI 归类，其余页面在后台空闲时逐篇补抽（打开精读台时也会按需补全）；扫描版 PDF（无文本层）会被快速标记并跳过，不做 OCR。
- 批量 AI 归类使用常驻 Python worker + 4 路并发模型调用 + 逐篇进度/取消；归类期间不重复刷新整库状态，整批结束后统一刷新一次。常驻 worker 空闲 5 分钟后自动退出，方便升级/替换插件。
- 插件设置（顶栏「设置」）提供两档模型：**极速模型**（归类 / 翻译 / 术语讲解，优先自动选非推理快模型；若所选模型支持则自动以 `reasoningEffort: off` 关闭思考，避免继承主会话的慢思考模式）与**精读模型**（速读卡 / 结构化笔记 / 全文问答 / 分类建议，留空跟随 DSH 当前默认模型）；旧版「快速归类模型」设置自动迁移到极速模型。另可开启三档「语义预筛（Embedding）」：关闭（默认）、自定义 OpenAI 兼容 Embedding API（BYOK，含硅基流动 BAAI/bge-m3 与本地 Ollama 预设）、本地轻量 ONNX 模型（`Xenova/multilingual-e5-small` 量化版，约 120MB，可按配置的镜像源（默认 hf-mirror.com）一键下载/卸载）。
- 精读台的全息问答、术语讲解、翻译走 SSE 真流式逐字输出，支持取消；速读卡/结构化笔记/单篇归类/分类建议显示真实等待秒数并可取消；划词改选会立即中止上一次翻译。翻译片段与术语讲解按 `(文本哈希, 模式, 模型)` 缓存在 SQLite `ai_cache`（每 scope 上限 2000 条），命中 0ms 返回。
- 模式 1（关闭）：完整分类树放在 System Prompt 头部（内容固定，利于前缀缓存）。模式 2/3（候选）：System Prompt 只放规则，User Prompt 放论文信息、首页 1500 字与 Top 15 候选；模型返回 `NONE` 或非法 code 时才带完整分类树重试一次。
- Embedding 失败或本地模型不可用时自动静默回退为全分类树归类。
- 论文与笔记默认保存在 `%DSH_HOME%\bio-library-data`；插件设置保存在该目录的 `_data/settings.json`（API Key 不会回显到前端或日志）；本地 Embedding 模型缓存在 `_data/models/`。
- 顶栏「📝 内测反馈」点击「打开反馈表」可自动复制脱敏环境信息（版本、系统与匿名统计，不含论文内容）并直达在线反馈表单，支持上传截图，无需再复制发群。
- 插件页「BioLit 论文库」可查看功能说明；卸载插件即可回退，不改动 DSH 其它配置。

> 本地 Embedding 运行时（Windows x64 的 ONNX Runtime + transformers.js）随运行时组件按需下载，无需 npm 依赖、无需安装构建脚本；模型文件按需从镜像源下载。运行时不可用或加载失败时，模式 1/2 不受影响，模式 3 会提示并自动回退为全分类树。
>
> 任务结果中会记录每次归类实际发送的字符数、接口返回的 token usage（含缓存命中字段）与全树回退重试次数，便于对比模式 1 与模式 3 的实际消耗。

## 许可证与更新

- 许可证：[MIT](./LICENSE)。
- 更新：DSH 不会自动升级第三方插件。请在 DSH **插件** 页对本插件点「检查更新/更新」后重启 DSH；或打开插件面板顶栏「获取最新版 ↓」、设置 →「版本与更新」→「检测最新版本」，下载新版 `.tgz` 后在插件页重新安装。

