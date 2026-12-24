# 源码与发布包说明

本仓库是 BioLit 论文库（DSH 插件 `dsh-bio-library`）的公开源码。npm 发布包在源码之外还随附三组体积较大的二进制运行时，因仓库体积原因不纳入 git 追踪（见 `.gitignore`）：

| 目录 | 内容 | 体积 |
|---|---|---|
| `runtime/python/` | Windows x64 便携 Python 3.14 运行时，预装 PyMuPDF(1.28.2)、pypdf(6.21.4)、PyYAML | 约 99 MB |
| `vendor/runtime-1.31.1/` | 本地 Embedding 使用的 ONNX Runtime 运行时（onnxruntime-node / sharp 等） | 约 35 MB |
| `vendor/models/Xenova/multilingual-e5-small/` | 本地 Embedding 模型（`Xenova/multilingual-e5-small` 量化版） | 约 134 MB |

小体积前端依赖直接入库：`vendor/pdf.min.js`、`vendor/pdf.worker.min.js`。

## 从源码构建发布包

1. 克隆仓库，把上述三个目录放回各自位置（`runtime/python/`、`vendor/runtime-1.31.1/`、`vendor/models/Xenova/multilingual-e5-small/`）。
2. 可选自检：

   ```bash
   node --check index.js
   node --check client.js
   node --test tests/reading_store_test.mjs
   python tests/run_smoke.py
   ```

3. 打包（`package.json` 的 `files` 白名单决定入包内容；`LICENSE`、`README.md`、`package.json` 始终包含）：

   ```bash
   npm pack
   ```

   产出的 `dsh-bio-library-<version>.tgz` 与 DSH「添加插件」支持的内测包格式一致，可：
   - 作为 `npm publish` 的发布物进入 npm 公共注册表；
   - 或在 DSH 侧栏 **插件 → 添加插件** 里直接粘贴 `.tgz` 绝对路径离线安装。

## 运行环境

- DSH `>= 0.3.0-rc.2`（见 `package.json` 的 `engines.dsh`）。
- 插件路由 `/_dsh/dsh-bio-library` 以 `webServer.register({ auth: 'required' })` 注册，只允许已认证的本机用户访问。
- 论文、笔记与设置默认写入 `%DSH_HOME%\bio-library-data`，不写入安装包目录；卸载插件后数据保留，手动删该目录即可彻底清除。
