# beta.10 → beta.11 更新说明

面向几千篇规模的文献库。本次全部改动围绕三件事：**大库性能、数据安全、修 bug**。

## 性能（几千篇文献库）

1. **整库状态不再按树复制论文**：原来每篇论文会挂到它的每一个祖先分类节点上，`get_state` 载荷是 O(论文数 × 平均深度)，几千篇时每次刷新传输几十 MB。现在分类树只带 `count`（来自一次 SQL GROUP BY），论文列表改为单独一次扁平拉取、前端本地过滤。每次操作后的整库刷新开销降低一个数量级。
2. **相关论文去掉 N+1 查询**：精读台每次打开都要对每篇论文单独查一次标签（几千篇 = 几千次 SQLite 往返）。现在一次查询载入全部标签再打分。
3. **搜索命中页码改 SQL 过滤**：不再把命中论文的全部页面文本拉到 Python 里逐页匹配，改用 `lower(text) LIKE` 让 SQLite 直接返回命中页。
4. **双 Python worker**：前台交互 worker + 后台长任务 worker（收件箱扫描、后台全文补抽）。批量扫描期间 UI 的刷新、精读台打开不再排队等待。
5. **极速模型路由解析加缓存**：批量归类不再每篇论文都重新拉模型列表、逐个查推理元数据（reasoning 元数据缓存 5 分钟、模型列表缓存 1 分钟，改设置时失效）。
6. **上传分块**：前端按 ≤48MB 一批分块上传，不再把几百 MB 的 base64 塞进单个请求（原来 Node 侧峰值内存可达 1GB）。

## 数据安全

7. **全部配置/数据文件改为原子写**（临时文件 + rename）：`taxonomy.yaml`、`settings.json`、笔记 md、术语表、reading 状态。断电或崩溃不再留下半截文件（原来 taxonomy.yaml 损坏会导致整个库打不开）。
8. **reading.json 按论文拆分**：`_data/reading/<uid>.json`，每篇带异步锁。速读卡生成、结构化笔记、手动编辑并发时不再互相覆盖（修复 beta.10 的丢失更新）。旧 reading.json 首次启动自动拆分并备份为 `.bak`。
9. **速读卡索引加 10 秒 TTL 缓存**：几千篇时面板刷新不再重复扫描几千个小文件。

## 修复的 bug

10. **新增顶级分类会拆坏上一个分类**（beta.10 遗留）：第二次新增顶级分类时，插入点锚定在上一个分类的 `- code:` 行，导致新分类插到它的 code 和 name 之间。beta.11 改为锚定整个 domains 块末尾，并且 name/description 改 JSON 转义（原来含引号会破坏 YAML）。
11. worker 的数据库连接补上 `PRAGMA foreign_keys`（与 service 层行为一致）。
12. `get_state` 原来的 5000 篇上限会静默截断统计，现在树统计直接来自 SQL，不再受该限制；inbox 列表单独有 5000 上限并在 stats 里标注 `inbox_loaded`。
13. 删除死代码：worker 的 `run_cli`、旧的 `build_tree` 树载荷逻辑。

## 其它

- 版本号 1.0.0-beta.11（主菜单反馈弹窗同步显示）。
- 新增 `tests/run_smoke.py` 离线冒烟测试（35 项断言）：用包内 Python 直接运行，覆盖「建库 → 分类树增改与回滚 → PDF 入库 → 归类移动 → 计数聚合 → FTS 搜索与页码 → 相关论文 → 笔记与重建索引 → 向量/AI 缓存 → 项目 → 引用导出」全链路。
  运行方式：`runtime\python\python.exe tests\run_smoke.py`
- 新增 `tests/reading_store_test.mjs`（13 项断言，纯 Node 运行）：reading 分文件存储的锁语义回归测试。
  运行方式：`node tests/reading_store_test.mjs`
- 包体大小不变（约 270MB）：内置 Python 运行时与本地 Embedding 模型按原方案保留，安装仍是零网络。
- 兼容性：分类树格式、数据库 schema、RPC 协议、精读台 reader.html 均未变；beta.10 的数据无需任何迁移，直接升级。

## beta.11 首发热修复（同日）

14. **修复精读台保存报错** `Cannot read properties of undefined (reading 'structured')`：reading 锁链在首次保存（或上一次保存失败后）会把 `undefined` 传给合并函数，导致首次保存即失败、且之后同篇论文的每次保存都连环失败。现在锁链每次都先重新读取磁盘上的最新状态再合并；该锁逻辑已抽到 `reading-store.js` 并用 13 项 Node 单元测试锁定，防止回归。
