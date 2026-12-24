# beta.10 设计系统与回退说明

## 一、设计层级规范（主菜单与精读台共用同一套刻度）

| 层级 | 字号 | 字重 | 用途 |
| --- | --- | --- | --- |
| H1 | 16px | 600 | 页面标题、主菜单标题、精读台品牌 |
| H2 | 14px | 600 | 分区标题、论文卡片标题、工作台组标题 |
| Body | 13px | 400 | 正文、输入框内容、按钮文字（按钮 500） |
| Sub | 12px | 400 / 500 | 字段名、提示语、元信息、胶囊 |
| Meta | 11px | 400 | 计数、页码、编号、等宽标注 |

间距刻度：`4 / 8 / 12 / 16 / 24 / 32px`；圆角：`6px（控件）/ 9px（卡片）`。
节奏原则：字段内紧凑、字段间适中、分区间宽松；正文行高 1.65–1.75。

## 二、纸感配色（精读台 reader.html + 主菜单 client.js 共用）

| 角色 | 浅色 | 深色 | 用途 |
| --- | --- | --- | --- |
| 纸底 `--bg` | `#f6f4ef` | `#16191e` | 阅读区背景（约 60%） |
| 卡面 `--panel` | `#fffefb` | `#1e232b` | 面板、卡片、输入框（约 30%） |
| 分层 `--panel-2` | `#f1eee7` | `#262c36` | 提示条、输入框分组 |
| 墨色 `--text` | `#232a35` | `#e8e9ec` | 标题与正文 |
| 灰墨 `--muted` | `#6e7480` | `#9aa2b0` | 提示与元信息 |
| 靛蓝 `--accent` | `#3b5b80` | `#8db2d9` | 主操作、品牌签名、强调（约 10%） |
| 暖陶 `--warm` | `#b4653a` | `#d69a70` | 人的痕迹：摘录、划选、待补充 |
| 松绿 `--ok` | `#3d7057` | `#7cc4a0` | 已完成、保存成功 |

主菜单 `client.js` 位于 DSH 宿主内，采用**作用域内变量重映射**：在 `.bib-root` 与 `.bib-mask` 上把 `--dsw-alias-*` 映射到与上表完全一致的纸感色板，因此插件全部界面（含弹窗）自动获得纸质感，而 DSH 宿主自身顶栏与侧栏不受影响。另加极淡暖纸纤维底纹（纯 CSS `repeating-linear-gradient`，零图片）与柔和纸页投影替代硬边框感。

### 主题切换（设置 → 界面主题）

上表为默认「素宣」配色；`themes.js` 定义 6 套命名色板与「随系统」自动模式，作为单一数据源：

- **随系统**（昼素宣 / 夜乌金）、**素宣**（澄纸 · 靛蓝暖陶）、**松烟**（冷笺 · 松墨朱砂）、**影青**（青瓷 · 天青赭石）、**绛檀**（绢本 · 绛紫鎏金）、**黛册**（雾蓝 · 黛青铜锈）、**乌金**（夜卷 · 乌墨淡金）
- 设置弹窗点选即时预览，保存后写入 `settings.json` 的 `theme` 字段；主菜单通过 `<html data-biolit-theme>` 作用域切换，精读台通过 `/read` 路由注入 `data-theme` 与 `<style id="biolit-theme">` 同步换色
- 修改 `themes.js` 后执行 `node themes.js` 可同步 `client.js` 的 `/* BIOLIT_THEMES_START */ … /* BIOLIT_THEMES_END */` 样式块；精读台样式由后端实时生成，无需重建

## 三、品牌签名（两处共享）

1. 折角论文徽章（同一组内联 SVG path）
2. 顶栏 3px 品牌细线
3. 卡片左侧 3px 语义色条
4. 9px 圆角卡片 + 1px 抬升 + 0.14–0.16s 轻过渡
5. 摘要/区域标题前的 3px 竖条引导

## 四、精读台阅读工作台化

结构化笔记由「六条竖向表单」改为两组、宽屏双栏：

- **01 论文要点**：研究问题 + 方法设计（并排）、关键数据与图表（整行）
- **02 我的梳理**：主要结论（整行）、局限与疑问 + 对我的用处（并排）

窄于 900px 自动堆叠为单栏。所有 `<textarea data-struct>`、`.field` / `<label>` 结构、自动保存与划选填入逻辑均保持原样。

## 五、回退后手

改造前已做**整目录 + 单文件双重备份**：

- 设计改造前完整目录：`D:\DSH\Documents\deepseek-harness\default-workspace\paper-library\_backup_dsh-bio-library_beta10_before_design_20261224_011440`
- 单文件副本（同目录内）：`client.js.bak-before-design-20261224_011440`、`reader.html.bak-before-design-20261224_011440`、`client.js.bak-before-paper-20261224_012946`（仅回退主菜单纸感配色）
- 5 项科研功能改造前完整目录：`paper-library\_backup_dsh-bio-library_beta10_before_features_20261224_013929`（只回退功能改动时用此目录覆盖 `dsh-bio-library`）
- 主题切换前单文件副本（同目录内）：`client.js.bak-before-theme-20261224_014851`、`reader.html.bak-before-theme-20261224_014851`（只回退主题切换时用这两份覆盖；或把 `settings.json` 中 `theme` 改回 `xuanzhi`）

只回退本次设计改造（保留 beta.10 十个页签装饰与版本号）：

```bash
cp -a "_backup_dsh-bio-library_beta10_before_design_20261224_011440/client.js.bak-before-design-20261224_011440" \
  "D:/DSH/Documents/deepseek-harness/default-workspace/paper-library/dsh-bio-library/client.js"
cp -a "_backup_dsh-bio-library_beta10_before_design_20261224_011440/reader.html.bak-before-design-20261224_011440" \
  "D:/DSH/Documents/deepseek-harness/default-workspace/paper-library/dsh-bio-library/reader.html"
```

完全回退到 beta.9：桌面 `BioLit版本包\beta9.tgz` 解包后覆盖安装目录即可；数据目录独立存放，不受影响。
