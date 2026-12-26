/* BioLit library panel — Client half.
 * Registers a left-sidebar launcher and a main panel backed by the Host RPC
 * routes under /_dsh/dsh-bio-library/.
 */
window.__ModuleLoader__.load({
  id: 'dsh-bio-library',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useState, useEffect, useCallback, useMemo, useRef } = React

    // 防止单个页面渲染异常被 DSH 槽位机制降级成「一片空白」
    class PanelErrorBoundary extends React.Component {
      constructor(props) { super(props); this.state = { error: null } }
      static getDerivedStateFromError(error) { return { error } }
      componentDidCatch(error) { console.error('[BioLit] panel render error', error) }
      render() {
        if (this.state.error) {
          return h('div', { className: 'bib-empty', style: { padding: 24, alignItems: 'flex-start', textAlign: 'left' } },
            h('strong', null, 'BioLit 页面渲染出错'),
            h('pre', { style: { whiteSpace: 'pre-wrap', fontSize: 12, color: '#b91c1c', maxWidth: 720 } },
              String(this.state.error && (this.state.error.stack || this.state.error.message || this.state.error))),
            h('button', { className: 'bib-btn small', onClick: () => this.setState({ error: null }) }, '重试')
          )
        }
        return this.props.children
      }
    }

const VERSION = '1.1.4'
const RPC_BASE = '/_dsh/dsh-bio-library'
    const PANEL_ID = 'biolit'
    const READER_PANEL_ID = 'biolit-reader'
    const NS = 'bioLibrary'
    const TITLE_KEY = 'biolit.libraryTitle'
    const DEFAULT_SYNC_SERVER = 'https://biolit-sync-server.app.workbuddy.host/?sharecode=XCKQRIORLH'
    const UPDATE_DISMISS_KEY = 'biolit.update.dismissed'

    function versionParts(v) {
      const m = String(v || '').match(/^(\d+)\.(\d+)\.(\d+)(?:-beta\.(\d+))?/i)
      return m ? [Number(m[1]), Number(m[2]), Number(m[3]), m[4] ? Number(m[4]) : 9999] : [0, 0, 0, 0]
    }
    function isNewerVersion(remote, local) {
      const a = versionParts(remote), b = versionParts(local)
      for (let i = 0; i < 4; i++) { if (a[i] !== b[i]) return a[i] > b[i] }
      return false
    }
    function withShareCode(base, path) {
      const [root, query = ''] = String(base || '').split('?')
      const share = query.split('&').find((p) => p.startsWith('sharecode=')) || ''
      return String(root || '').replace(/\/+$/, '') + path + (share ? '?' + share : '')
    }
    async function fetchLatestRelease(serverUrl) {
      const url = withShareCode(serverUrl || DEFAULT_SYNC_SERVER, '/api/release/latest')
      const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null
      const timer = ctrl ? setTimeout(() => ctrl.abort(), 10000) : null
      try {
        const res = await fetch(url, { signal: ctrl ? ctrl.signal : undefined, cache: 'no-store' })
        if (!res.ok) return null
        const rel = await res.json()
        return rel && rel.available ? rel : null
      } catch { return null } finally { if (timer) clearTimeout(timer) }
    }

    const messages = {
      en: {
        panel: 'BioLit',
        title: 'BioLit · Paper Library',
        refresh: 'Refresh',
        addPdfs: 'Add PDFs',
        addCategory: 'Add category',
        inbox: 'Inbox (unclassified)',
        papers: 'papers',
        noPapers: 'No papers here yet.',
        noPapersHint: 'Use "Add PDFs" to upload papers, then classify them into a leaf category.',
        uploadTitle: 'Add PDF papers',
        uploadHint: 'Select one or more local PDF files. They are scanned into 00_inbox with SHA-256 deduplication.',
        uploadStart: 'Upload & scan',
        uploading: 'Uploading and scanning…',
        autoClassify: 'Auto AI-classify into category folders',
      autoClassifyHint: 'Each new PDF is classified by AI and moved into its matching category folder automatically. The first automatic classification also downloads the local ONNX embedding model (~129 MB) automatically and reuses it afterwards.',
        mainFolder: 'Main folder',
        changeFolder: 'Change location',
        openFolder: 'Open folder',
        folderTitle: 'Set main library folder',
        folderHint: 'Choose a folder on your computer. DSH will create 10_library/ (category subfolders matching the taxonomy), 00_inbox/ (pending) and _data/ (database) inside it. AI-classified PDFs are moved into the matching category folder.',
        folderPathLabel: 'Full path (copy from Explorer address bar)',
        folderUseDefault: 'Use default location',
        folderApply: 'Create & switch',
        folderApplying: 'Creating category folders…',
        folderCreated: 'Main folder switched to {path}; {n} category folders ready.',
        autoDone: 'Uploaded {n}, AI-classified {ok}, failed {fail}.',
        cancel: 'Cancel',
        close: 'Close',
        categoryTitle: 'Add category',
        parentLabel: 'Parent category',
        rootParent: '(Top-level domain)',
        nameLabel: 'Category name',
        namePlaceholder: 'e.g. Single-cell multi-omics',
        descLabel: 'Description (optional)',
        create: 'Create',
        creating: 'Creating…',
        newCode: 'New code',
        classifyTitle: 'Classify paper',
        targetLabel: 'Primary category (leaf)',
        searchLeaf: 'Filter categories…',
        optionalMeta: 'Prefilled with current values; edit as needed, or leave blank to keep existing values.',
        titleLabel: 'Title',
        authorsLabel: 'Authors',
        yearLabel: 'Year',
        doiLabel: 'DOI',
        tagsLabel: 'Tags (comma separated; prefixes: topic, method, model, disease, technique, keyword, project, custom)',
        save: 'Save & move',
        openPdf: 'Open PDF',
        note: 'Note',
        saveNote: 'Save note',
        classify: 'Classify',
        aiClassify: 'AI classify',
        aiClassifying: 'AI analyzing…',
        aiTitle: 'AI classification suggestion',
        aiThinking: 'Reading the paper and matching it against 201 leaf categories…',
        aiReason: 'Reason',
        aiModel: 'Model',
        aiConfirm: 'Apply & classify',
        aiError: 'AI classification failed',
        pdfTitle: 'PDF preview',
        pdfOpenExternal: 'Open in system app',
        pdfDownload: 'Download PDF',
        pdfOpenInTab: 'Open in new tab',
        pdfHint: 'If the preview is blank, use "Open in system app" or "Open in new tab".',
        total: 'Total',
        library: 'Library',
        pending: 'Inbox',
        categories: 'Categories',
        emptyName: 'Please enter a category name.',
        uploadDone: 'Uploaded {n} file(s); scan finished.',
        categoryDone: 'Created category {code} {name}.',
        classifyDone: 'Classified {uid} into {code}.',
        noteDone: 'Note saved and index refreshed.',
        scanErrors: 'Scan warnings: {text}',
        locateInTree: 'Click to center this category in the left tree',
        aiAddCategory: 'AI add category',
        aiCatTitle: 'AI-guided category setup',
        aiCatIntro: 'Describe any topic or field you want to collect — not limited to biology (e.g. computing, economics, humanities). AI proposes a placement and subcategories first; nothing is created until you confirm.',
        aiCatPlaceholder: 'e.g. I want to collect papers on "reinforcement learning for drug discovery"…',
        aiCatExamples: 'Examples:',
        aiCatScope: 'Placement',
        aiCatScopeAuto: 'Let AI decide (recommended)',
        aiCatScopeTop: 'Create a new top-level domain',
        aiCatScopeUnder: 'Under an existing category',
        aiCatNeedDesc: 'Please describe the topic or field first.',
        aiCatGenerate: 'Generate category plan',
        aiCatGenerating: 'Designing a category plan…',
        aiCatReason: 'Why this plan',
        aiCatPlan: 'Review and adjust the plan before creating',
        aiCatChildren: 'Also create subcategories (editable)',
        aiCatAddChild: 'Add subcategory',
        aiCatPreview: 'Structure to be created',
        aiCatConfirm: 'Confirm & add category',
        aiCatConfirming: 'Creating categories and folders…',
        aiCatBack: '← Rewrite description',
        aiCatDone: 'Created {n} category/categories as confirmed.',
        aiCatSkipFailed: 'Some subcategories were skipped: {text}',
        viewAll: 'All papers',
        viewLibrary: 'Library (classified)',
        viewNodes: 'Category overview',
        jumpHint: 'Click a counter to open that view',
        subcategories: '{n} subcategories',
        domainPapers: '{n} papers',
        viewAllHint: 'All papers in the library, including the inbox.',
        viewLibraryHint: 'Papers classified into the category tree.',
        viewNodesHint: 'Click a top-level domain to browse its categories.',
        viewReading: 'Currently reading',
        viewReadingHint: 'Papers marked as skimming or close reading. Click "Read desk" to continue.',
        readingAdd: 'Reading',
        readingAdded: 'In reading',
        readingAddTitle: 'Add to currently reading (skimming)',
        readingRemoveTitle: 'Remove from currently reading',
        readingAddedMsg: 'Added to currently reading.',
        readingRemovedMsg: 'Removed from currently reading.',
        readingSkim: 'Skimming',
        readingClose: 'Close reading',
        viewProjects: 'My projects',
        viewProjectsHint: 'Group papers across categories by reference only; original classification is untouched. Read or cite the whole project.',
        projectSection: 'My projects',
        projectAdd: 'Project',
        projectRemove: 'Remove from project',
        newProject: 'New project',
        projectCreateTitle: 'New project',
        projectEditTitle: 'Edit project',
        projectName: 'Project name',
        projectDesc: 'Description (optional)',
        projectCreate: 'Create',
        projectSave: 'Save',
        projectDelete: 'Delete project',
        projectDeleteConfirm: 'Delete project "{name}"? Papers stay in their original categories.',
        paperDelete: 'Delete paper',
        paperDeleteTitle: 'Delete this paper?',
        paperDeleteConfirm: 'Remove "{title}" from the library?',
        paperDeleteDetail: 'The PDF, sidecar notes and reading state are moved to 90_archive/trash for recovery. The paper record, full-text index, tags, project links and AI text cache will be removed. Other papers are unaffected.',
        paperDeleteTrashHint: 'Trash files must be recovered manually; the UI does not yet provide one-click restore.',
        paperDeleteBusy: 'Deleting…',
        paperDeletedMsg: 'Moved "{title}" to the trash folder: {path}',
        projectPickTitle: 'Add paper to projects',
        projectPickHint: 'Select one or more projects, or create a new one. A paper may belong to multiple projects.',
        projectNewInline: 'Create new project and add',
        projectNewPlaceholder: 'New project name',
        projectApply: 'Apply',
        projectAddPapers: 'Add papers from library',
        projectAddPapersTitle: 'Add library papers to project',
        projectFilterPlaceholder: 'Filter by title, author, DOI or category…',
        projectSelectAll: 'Select filtered',
        projectSelected: '{n} selected',
        projectAlreadyIn: 'In project',
        projectEmpty: 'No papers in this project yet',
        projectEmptyHint: 'Use "Add papers from library", or click "Project" on any paper card.',
        projectCreatedMsg: 'Created project "{name}".',
        projectUpdatedMsg: 'Updated project "{name}".',
        projectDeletedMsg: 'Deleted project "{name}"; papers remain in their categories.',
        projectUpdatedPapers: 'Updated project "{name}".',
        projectOpen: 'Open',
        readDesk: 'Read desk',
        renameTitle: 'Click to rename this library (Enter to save, Esc to cancel, clear to reset)',
        titlePlaceholder: 'Library name',
        titleSaved: 'Library renamed.',
        titleReset: 'Library name reset to default.',
        titleFailed: 'Could not save the name: {text}',
        searchPlaceholder: 'Search title, authors, DOI or full text…',
        searchScopeAll: 'Full text + metadata',
        searchScopeMeta: 'Title / authors / DOI',
        searchClear: 'Clear search',
        searchResults: 'Search results',
        searchEmpty: 'No match. Try another keyword or switch scope to full text.',
        searchHint: 'Searches extracted PDF text, notes, abstract, authors and tags. Click p.N to jump to that page.',
        cite: 'Cite',
        citeTitle: 'Export citations',
        citeBibtex: 'BibTeX',
        citeRis: 'RIS',
        citeCopy: 'Copy',
        citeDownload: 'Download',
        citeCopied: 'Citation copied to clipboard.',
        exportAll: 'Export list citations',
        glossary: 'Glossary',
        glossaryTitle: 'Glossary & abbreviations',
        glossarySearch: 'Filter abbreviation or full form…',
        glossaryAdd: 'Add custom term',
        glossaryAbbr: 'Abbreviation / term',
        glossaryFull: 'Full form / explanation',
        glossaryNote: 'Note (optional)',
        glossarySave: 'Save term',
        glossaryRemove: 'Delete',
        glossaryOpen: 'Open in read desk',
        glossaryAuto: 'Auto-extracted from PDFs',
        glossaryCustom: 'My terms',
        glossaryExplain: 'Short explanation',
        glossaryEdit: 'Edit note',
        glossarySaveNote: 'Save note',
        glossaryCancel: 'Cancel',
        glossaryNoExplain: 'No explanation yet',
        glossaryHint: 'Click a term to expand; explanations are saved once and reused.',
      },
      zh: {
        panel: 'BioLit',
        title: 'BioLit · 个人论文库',
        refresh: '刷新',
        addPdfs: '添加论文 PDF',
        addCategory: '添加分类',
        inbox: '待归类（收件箱）',
        papers: '篇论文',
        noPapers: '这里还没有论文。',
        noPapersHint: '点击「添加论文 PDF」上传，再归入合适的叶子分类。',
        uploadTitle: '添加论文 PDF',
        uploadHint: '可一次选择多个本地 PDF。上传后进入 00_inbox，自动扫描并按 SHA-256 去重、抽取元数据与全文。',
        uploadStart: '上传并扫描',
        uploading: '正在上传与扫描…',
        autoClassify: '上传后自动 AI 归类到对应文件夹',
        autoClassifyHint: '每篇新 PDF 自动由 AI 选定主分区并移动到对应分类子文件夹，无需手动确认。首次自动归类会自动下载本地 ONNX 向量模型（约 129 MB），之后复用。',
        mainFolder: '主文件夹',
        changeFolder: '更改位置',
        openFolder: '打开文件夹',
        folderTitle: '设置论文库主文件夹',
        folderHint: '选择一个电脑上的文件夹作为论文库主文件夹。DSH 会在其中自动生成 10_library/（与分类树一致的子文件夹）、00_inbox/（待归类）与 _data/（数据库）。上传的 PDF 经 AI 归类后会自动移动到对应分类文件夹。',
        folderPathLabel: '主文件夹完整路径（可从资源管理器地址栏复制粘贴）',
        folderUseDefault: '恢复默认位置',
        folderApply: '创建并切换',
        folderApplying: '正在生成分类文件夹…',
        folderCreated: '主文件夹已切换到 {path}，已生成 {n} 个分类文件夹。',
        autoDone: '已上传 {n} 篇，AI 自动归类 {ok} 篇，失败 {fail} 篇。',
        cancel: '取消',
        close: '关闭',
        categoryTitle: '添加分类',
        parentLabel: '父分类',
        rootParent: '（新增顶级领域）',
        nameLabel: '分类名称',
        namePlaceholder: '如：单细胞多组学',
        descLabel: '说明（可选）',
        create: '创建分类',
        creating: '创建中…',
        newCode: '新分类代码',
        classifyTitle: '归类论文',
        targetLabel: '主分区（必须是叶子分类）',
        searchLeaf: '筛选分类…',
        optionalMeta: '已自动带出论文现有信息，可直接修改；留空则保留原值',
        titleLabel: '标题',
        authorsLabel: '作者',
        yearLabel: '年份',
        doiLabel: 'DOI',
        tagsLabel: '标签（逗号分隔；可用前缀：topic, method, model, disease, technique, keyword, project, custom）',
        save: '保存并移动',
        openPdf: '打开 PDF',
        note: '笔记',
        saveNote: '保存笔记',
        classify: '归类',
        aiClassify: 'AI 归类',
        aiClassifying: 'AI 分析中…',
        aiTitle: 'AI 归类建议',
        aiThinking: '正在阅读论文并匹配 201 个叶子分类…',
        aiReason: '归类理由',
        aiModel: '模型',
        aiConfirm: '确认并归类',
        aiError: 'AI 归类失败',
        pdfTitle: 'PDF 预览',
        pdfOpenExternal: '在系统应用中打开',
        pdfDownload: '下载 PDF',
        pdfOpenInTab: '在新标签页打开',
        pdfHint: '若预览空白，请点「在系统应用中打开」或「在新标签页打开」。',
        total: '总数',
        library: '正式库',
        pending: '待归类',
        categories: '分类节点',
        emptyName: '请填写分类名称。',
        uploadDone: '已上传 {n} 个文件，扫描完成。',
        categoryDone: '已创建分类 {code} {name}。',
        classifyDone: '已将 {uid} 归入 {code}。',
        noteDone: '笔记已保存并重建索引。',
        scanErrors: '扫描提示：{text}',
        locateInTree: '点击在左侧分类树中居中定位当前分类',
        aiAddCategory: 'AI 添加分类',
        aiCatTitle: 'AI 引导添加分类',
        aiCatIntro: '描述你想收录的研究主题或学科方向即可（覆盖生命科学、理工、人文社科等任意领域）。AI 会先给出分类位置与子分类方案，由你确认后才会真正创建。',
        aiCatPlaceholder: '例如：我想收集「强化学习在药物研发中的应用」相关论文……',
        aiCatExamples: '试试示例：',
        aiCatScope: '放置方式',
        aiCatScopeAuto: '由 AI 自动判断（推荐）',
        aiCatScopeTop: '作为新的顶级领域',
        aiCatScopeUnder: '挂到已有分类下',
        aiCatNeedDesc: '请先描述你想添加的主题或领域。',
        aiCatGenerate: '生成分类方案',
        aiCatGenerating: '正在设计分类方案…',
        aiCatReason: '方案理由',
        aiCatPlan: '请确认并调整以下方案（确认后才会创建）',
        aiCatChildren: '同时创建子分类（可增删）',
        aiCatAddChild: '添加子分类',
        aiCatPreview: '将创建的结构',
        aiCatConfirm: '确认添加分类',
        aiCatConfirming: '正在创建分类与文件夹…',
        aiCatBack: '← 重新描述',
        aiCatDone: '已按确认方案创建 {n} 个分类。',
        aiCatSkipFailed: '部分子分类未创建：{text}',
        viewAll: '全部论文',
        viewLibrary: '正式库（已归类）',
        viewNodes: '分类总览',
        jumpHint: '点击统计数字可切换对应视图',
        subcategories: '{n} 个子分类',
        domainPapers: '{n} 篇论文',
        viewAllHint: '论文库中的全部论文，包含待归类收件箱。',
        viewLibraryHint: '已归入分类树的论文。',
        viewNodesHint: '点击顶级领域可展开浏览其分类。',
        viewReading: '在读清单',
        viewReadingHint: '略读 / 精读中的论文；在任意论文卡片点「在读」即可加入，点「精读台」继续阅读。',
        readingAdd: '在读',
        readingAdded: '✓ 已在读',
        readingAddTitle: '加入在读清单（设为略读）',
        readingRemoveTitle: '移出在读清单',
        readingAddedMsg: '已加入在读清单',
        readingRemovedMsg: '已移出在读清单',
        readingSkim: '略读',
        readingClose: '精读',
        viewProjects: '我的项目',
        viewProjectsHint: '跨分类组织论文：只是引用已有论文，不会移动原分类；可在项目里直接精读或导出全部引用。',
        projectSection: '我的项目',
        projectAdd: '加入项目',
        projectRemove: '移出项目',
        newProject: '新建项目',
        projectCreateTitle: '新建项目',
        projectEditTitle: '编辑项目',
        projectName: '项目名称',
        projectDesc: '项目说明（可选）',
        projectCreate: '创建项目',
        projectSave: '保存',
        projectDelete: '删除项目',
        projectDeleteConfirm: '删除项目「{name}」？论文不会被删除，只解除与这个项目的关联。',
        paperDelete: '删除论文',
        paperDeleteTitle: '删除这篇论文？',
        paperDeleteConfirm: '要从论文库移除「{title}」吗？',
        paperDeleteDetail: 'PDF、同名笔记和阅读记录会移到图书文件夹的 90_archive/trash（可手动找回）；数据库记录、全文索引、标签、项目关联和 AI 文本缓存将一并清除。不影响其它论文。',
        paperDeleteTrashHint: '回收站文件需手动找回，界面暂不提供一键恢复。',
        paperDeleteBusy: '正在删除…',
        paperDeletedMsg: '已将「{title}」移入回收站：{path}',
        projectPickTitle: '将论文加入项目',
        projectPickHint: '勾选要加入的项目，或新建项目；同一篇论文可同时属于多个项目。',
        projectNewInline: '新建项目并加入',
        projectNewPlaceholder: '输入新项目名称',
        projectApply: '应用',
        projectAddPapers: '从论文库添加',
        projectAddPapersTitle: '从论文库添加论文到项目',
        projectFilterPlaceholder: '按标题 / 作者 / DOI / 分类筛选…',
        projectSelectAll: '全选筛选结果',
        projectSelected: '已选 {n} 篇',
        projectAlreadyIn: '已在项目中',
        projectEmpty: '这个项目还没有论文',
        projectEmptyHint: '点「从论文库添加」挑选论文，或在任意论文卡片点「加入项目」。',
        projectCreatedMsg: '已创建项目「{name}」',
        projectUpdatedMsg: '已更新项目「{name}」',
        projectDeletedMsg: '已删除项目「{name}」，论文仍在原分类中',
        projectUpdatedPapers: '已更新项目「{name}」的论文',
        projectOpen: '打开项目',
        readDesk: '精读台',
        renameTitle: '点击重命名论文库（Enter 保存，Esc 取消，清空则恢复默认）',
        titlePlaceholder: '输入论文库名称',
        titleSaved: '论文库名称已更新。',
        titleReset: '已恢复默认名称。',
        titleFailed: '名称保存失败：{text}',
        searchPlaceholder: '检索标题、作者、DOI 或论文全文关键词…',
        searchScopeAll: '全文 + 元数据',
        searchScopeMeta: '仅标题 / 作者 / DOI',
        searchClear: '清除检索',
        searchResults: '检索结果',
        searchEmpty: '没有找到匹配论文。换个关键词，或把范围切到「全文 + 元数据」。',
        searchHint: '可检索 PDF 正文、笔记、摘要、作者与标签；点「p.页码」直接打开精读台对应页。',
        cite: '引用',
        citeTitle: '导出引用',
        citeBibtex: 'BibTeX',
        citeRis: 'RIS',
        citeCopy: '复制',
        citeDownload: '下载文件',
        citeCopied: '引用已复制到剪贴板。',
        exportAll: '导出当前列表引用',
        glossary: '术语表',
        glossaryTitle: '术语表与缩写速查',
        glossarySearch: '搜索缩写或全称…',
        glossaryAdd: '添加自定义术语',
        glossaryAbbr: '缩写 / 术语',
        glossaryFull: '全称 / 解释',
        glossaryNote: '备注（可选）',
        glossarySave: '保存术语',
        glossaryRemove: '删除',
        glossaryOpen: '在精读台打开',
        glossaryAuto: '自动从论文中提取',
        glossaryCustom: '我添加的术语',
        glossaryExplain: '简短解释',
        glossaryEdit: '编辑注释',
        glossarySaveNote: '保存注释',
        glossaryCancel: '取消',
        glossaryNoExplain: '暂无解释',
        glossaryHint: '点击条目可折叠展开；注释生成后自动保存，不会重复生成。',
      },
    }

    Object.assign(messages.en, {
      uploadingFiles: 'Uploading files…',
      scanningPdfs: 'Scanning PDFs…',
      classifyingProgress: 'Classifying {done}/{total}…',
      finalizing: 'Refreshing library state…',
      cancelClassification: 'Cancel classification',
      canceling: 'Canceling…',
      jobCanceled: 'Classification canceled.',
      jobFailed: 'Classification failed: {error}',
      jobDone: 'Classified {ok}/{total}, failed {fail}.',
      jobDoneUnmatched: 'Classified {ok}/{total}, unmatched {unmatched}, failed {fail}.',
      jobUnmatchedHint: 'No suitable existing category matched; left in the Inbox (classify manually or add a category).',
      aiNoMatch: 'AI found no suitable existing category. The paper stays in the Inbox. Pick one below manually, or close this dialog and add a category first.',
      chooseCategory: 'Choose a category',
      jobPending: 'Pending',
      jobClassifying: 'Classifying',
      jobSkipped: 'Skipped',
      jobScanned: 'Scanned',
      betaWarning: 'Note: {text}',
      settings: 'Settings',
      settingsTitle: 'BioLit settings',
      classifyModelLabel: 'Fast classification model',
      classifyModelHint: 'Used for AI classification. "Follow DSH default" uses the model currently configured in DSH.',
      followCurrent: 'Follow DSH current default model',
      embeddingSection: 'Semantic prefilter (embedding)',
      embeddingHint: 'Built-in local ONNX semantic prefilter (default): preselects up to 15 likely leaf categories before the LLM makes the final choice. The ~129 MB Xenova/multilingual-e5-small model is downloaded automatically on the first automatic classification after the runtime is installed, then reused. Failures fall back to the full taxonomy.',
      embedModeOff: 'Off',
      embedModeByok: 'Custom OpenAI-compatible Embedding API (BYOK)',
      embedModeLocal: 'Local lightweight ONNX model (download ~129 MB)',
      baseUrlLabel: 'Base URL',
      apiKeyLabel: 'API Key',
      apiKeyHint: 'Leave blank to keep the saved key',
      apiKeyClear: 'Clear saved API key',
      modelNameLabel: 'Model name',
      presetsLabel: 'Presets',
      presetSiliconFlow: 'SiliconFlow · BAAI/bge-m3 (free)',
      presetOllama: 'Local Ollama · bge-m3',
      testConnection: 'Test connection',
      testing: 'Testing…',
      saveSettings: 'Save settings',
      settingsSaved: 'Settings saved.',
      localModelLabel: 'Local model',
      mirrorLabel: 'Download mirror',
      localInstalled: 'Installed ({size} MB)',
      localNotInstalled: 'Not downloaded',
      downloadModel: 'Download & install',
      downloadingModel: 'Downloading… {progress}%',
      removeModel: 'Remove local model',
      downloadDone: 'Local model ready.',
      localUnavailable: 'The local embedding dependency is not available; this mode automatically falls back to full-taxonomy classification.',
      embeddingTestOk: 'Connected · dimension {dim} · {ms} ms',
      embeddingTestFail: 'Connection failed: {error}',
      runtimeTitle: 'Runtime components',
      runtimeReady: 'Installed ({size} MB)',
      runtimeMissing: 'Not installed — PDF parsing, full-text search and AI classification need this one-time download (~50 MB; about 130 MB after extraction)',
      downloadRuntime: 'Download & install runtime',
      downloadingRuntime: 'Downloading runtime… please wait',
      runtimeStarting: 'Connecting to runtime download source…',
      runtimeConnecting: 'Connecting to source {index}/{count}: {source}…',
      runtimeProgress: 'Downloading {received} / {total} MB ({percent}%) · source {index}/{count}: {source}',
      runtimeVerifying: 'Download complete — verifying sha256…',
      runtimeExtracting: 'Checksum verified — extracting runtime (~130 MB)…',
      runtimeRetrying: 'Source {index}/{count} failed: {error}',
      runtimeFailureCount: '{count} source(s) failed; trying the next mirror automatically. Last error: {error}',
      runtimeDone: 'Runtime installed. Close this dialog and click Refresh in the main toolbar to activate it; restart DSH only if it is still reported missing.',
      runtimeBanner: 'BioLit runtime components are not installed yet. PDF parsing and AI classification are unavailable.',
      runtimeSourceLabel: 'Custom download source (optional)',
      runtimeSourceHint: 'Leave blank to use the default GitHub Release. Mirrors are tried in order if the primary source fails; every file is checked against sha256.',
      runtimeSourceUrl: 'Primary URL',
      runtimeMirrors: 'Mirror URLs (one per line)',
      runtimeSaveSource: 'Save source',
      runtimeSourceSaved: 'Download source saved. {count} mirror(s) configured.',
      runtimeSourceFail: 'Failed to save source: {error}',
      runtimeOpenSettings: 'Open runtime settings',
    })

    Object.assign(messages.zh, {
      uploadingFiles: '正在上传文件…',
      scanningPdfs: '正在扫描 PDF…',
      classifyingProgress: '正在归类 {done}/{total}…',
      finalizing: '正在刷新文献库状态…',
      cancelClassification: '取消归类',
      canceling: '正在取消…',
      jobCanceled: '已取消归类。',
      jobFailed: '归类失败：{error}',
      jobDone: '已归类 {ok}/{total}，失败 {fail}。',
      jobDoneUnmatched: '已归类 {ok}/{total}，未匹配 {unmatched}，失败 {fail}。',
      jobUnmatchedHint: '未匹配现有分类，已留在待归类（可手动归类或添加分类）',
      aiNoMatch: 'AI 没有找到合适的现有分类，已保留在待归类。请在下方手动选择分类，或先关闭并通过「添加分类 / AI 添加分类」新增。',
      chooseCategory: '请选择分类',
      jobPending: '等待中',
      jobClassifying: '归类中',
      jobSkipped: '已跳过',
      jobScanned: '已扫描',
      betaWarning: '提示：{text}',
      settings: '设置',
      settingsTitle: 'BioLit 设置',
      classifyModelLabel: '快速归类模型',
      classifyModelHint: '用于 AI 归类；留空/选择「跟随 DSH 当前默认模型」则使用 DSH 当前配置的模型。',
      followCurrent: '跟随 DSH 当前默认模型',
      embeddingSection: '语义预筛（Embedding）',
      embeddingHint: '默认内置本地 ONNX 语义预筛：先用向量检索从全部分类中筛出最可能的 15 个叶子分类，再交给大模型判断。装好运行时后，首次自动归类会自动从 hf-mirror 下载约 129 MB 的 Xenova/multilingual-e5-small 模型，之后复用；预筛失败会静默回退为全分类树。',
      embedModeOff: '关闭',
      embedModeByok: '自定义 OpenAI 兼容 Embedding API（BYOK）',
      embedModeLocal: '本地轻量 ONNX 模型（约 129 MB，首次自动归类时自动下载）',
      baseUrlLabel: 'Base URL',
      apiKeyLabel: 'API Key',
      apiKeyHint: '留空表示保持已保存的 Key 不变',
      apiKeyClear: '清除已保存的 API Key',
      modelNameLabel: '模型名',
      presetsLabel: '常用预设',
      presetSiliconFlow: '硅基流动 · BAAI/bge-m3（免费）',
      presetOllama: '本地 Ollama · bge-m3',
      testConnection: '测试连接',
      testing: '测试中…',
      saveSettings: '保存设置',
      settingsSaved: '设置已保存。',
      localModelLabel: '本地模型',
      mirrorLabel: '模型下载源',
      localInstalled: '已安装（{size} MB）',
      localNotInstalled: '未下载',
      downloadModel: '下载并安装',
      downloadingModel: '下载中… {progress}%',
      removeModel: '卸载本地模型',
      downloadDone: '本地模型已就绪。',
      localUnavailable: '本地 Embedding 依赖不可用，此模式会自动回退为全分类树归类。',
      embeddingTestOk: '连接成功 · 维度 {dim} · {ms} ms',
      embeddingTestFail: '连接失败：{error}',
      runtimeTitle: '运行时组件',
      runtimeReady: '已安装（{size} MB）',
      runtimeMissing: '未安装 — PDF 解析、全文检索与 AI 归类需要一次性下载（约 50 MB；解压后约 130 MB）',
      downloadRuntime: '下载并安装运行时',
      downloadingRuntime: '正在下载运行时，请稍候…',
      runtimeStarting: '正在连接运行时下载源…',
      runtimeConnecting: '正在连接下载源 {index}/{count}：{source}…',
      runtimeProgress: '正在下载 {received} / {total} MB（{percent}%） · 下载源 {index}/{count}：{source}',
      runtimeVerifying: '下载完成，正在校验 sha256…',
      runtimeExtracting: '校验通过，正在解压运行时（约 130 MB）…',
      runtimeRetrying: '下载源 {index}/{count} 失败：{error}',
      runtimeFailureCount: '已有 {count} 个下载源失败，正在自动尝试下一个镜像。上一源：{error}',
      runtimeDone: '运行时组件已安装。关闭本窗口后点主界面「刷新」即可生效；若仍提示缺失再重启 DSH。',
      runtimeBanner: 'BioLit 运行时组件尚未安装，暂无法解析 PDF 和进行 AI 归类。',
      runtimeSourceLabel: '自定义下载源（可选）',
      runtimeSourceHint: '留空使用默认 GitHub Release；主源失败时按顺序尝试镜像；每个源都会校验 sha256。',
      runtimeSourceUrl: '主下载地址',
      runtimeMirrors: '镜像地址（每行一个）',
      runtimeSaveSource: '保存下载源',
      runtimeSourceSaved: '下载源已保存，已配置 {count} 个镜像。',
      runtimeSourceFail: '保存下载源失败：{error}',
      runtimeOpenSettings: '打开运行时设置',
    })

    Object.assign(messages.en, {
      fastModelLabel: 'Fast model (classification / translation / term explanations)',
      fastModelHint: 'Prefers a non-reasoning fast model, and turns thinking off when the selected model supports it.',
      fastAutoLabel: 'Auto: pick a non-reasoning fast model (thinking off when possible)',
      readingModelLabel: 'Reading model (summary / notes / Q&A / category suggestions)',
      readingModelHint: 'Leave empty to follow the DSH current default model.',
      reasoningBadge: ' (reasoning model)',
      reasoningOffBadge: ' (thinking can be turned off)',
      workingSeconds: 'Waiting {s}s…',
      cancelRequest: 'Cancel',
      canceledMsg: 'Canceled.',
    })

    Object.assign(messages.zh, {
      fastModelLabel: '极速模型（归类 / 翻译 / 术语讲解）',
      fastModelHint: '优先选用非推理快模型；若所选模型支持，会自动关闭思考，避免跟着主会话切到慢思考模式。',
      fastAutoLabel: '自动：优先选用非推理快模型（支持时关闭思考）',
      readingModelLabel: '精读模型（速读卡 / 结构化笔记 / 全文问答 / 分类建议）',
      readingModelHint: '留空则跟随 DSH 当前默认模型。',
      reasoningBadge: '（推理模型）',
      reasoningOffBadge: '（可关闭思考）',
      workingSeconds: '已等待 {s}s…',
      cancelRequest: '取消',
      canceledMsg: '已取消。',
    })

    function makeT(tFn) {
      return (key, vars) => {
        let s = (tFn && tFn(key)) || messages.zh[key] || key
        if (vars) {
          Object.keys(vars).forEach((k) => { s = s.split('{' + k + '}').join(String(vars[k])) })
        }
        return s
      }
    }

    function durationText(seconds, t) {
      const s = Math.max(0, Math.floor(Number(seconds) || 0))
      if (typeof t === 'function') return t('workingSeconds', { s })
      return s ? ('已等待 ' + s + 's…') : ''
    }

    function rpc(method, args, timeoutMs, externalSignal) {
      const controller = new AbortController()
      let timedOut = false
      const timer = setTimeout(() => { timedOut = true; controller.abort() }, timeoutMs || 120000)
      const onExternalAbort = () => controller.abort()
      if (externalSignal) {
        if (externalSignal.aborted) controller.abort()
        else externalSignal.addEventListener('abort', onExternalAbort, { once: true })
      }
      return fetch(RPC_BASE + '/' + method, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(args || {}),
        signal: controller.signal,
      }).then((res) => res.json().then((body) => {
        if (!res.ok || (body && body.error)) {
          const err = new Error((body && body.error) || ('HTTP ' + res.status))
          if (body && body.code) err.code = body.code
          throw err
        }
        return body
      })).catch((e) => {
        if (externalSignal && externalSignal.aborted) {
          const err = new Error('已取消')
          err.cancelled = true
          throw err
        }
        if (timedOut) throw new Error('请求超时')
        throw e
      }).finally(() => {
        clearTimeout(timer)
        if (externalSignal) externalSignal.removeEventListener('abort', onExternalAbort)
      })
    }

    const TAG_TYPES = new Set(['topic', 'method', 'model', 'disease', 'technique', 'keyword', 'project', 'custom'])
    function normalizeTags(list) {
      return (list || []).map((raw) => {
        const s = String(raw || '').trim()
        if (!s) return ''
        const m = /^([A-Za-z_]+)\s*[:：]\s*(.+)$/.exec(s)
        if (!m) return s
        const type = m[1].toLowerCase()
        const value = m[2].trim()
        return value ? (TAG_TYPES.has(type) ? type : 'keyword') + ':' + value : ''
      }).filter(Boolean).slice(0, 8)
    }

    function flattenTree(nodes) {
      const out = []
      const walk = (items) => (items || []).forEach((n) => {
        out.push({ code: n.code, name: n.name, description: n.description || '', level: n.level, parent: n.parent })
        walk(n.children || [])
      })
      walk(nodes)
      return out
    }

    function countDescendants(node) {
      return (node.children || []).reduce((sum, c) => sum + 1 + countDescendants(c), 0)
    }

    function readFileBase64(file) {
      return new Promise((resolve, reject) => {
        const fr = new FileReader()
        fr.onload = () => resolve(String(fr.result || '').split(',')[1] || '')
        fr.onerror = () => reject(new Error('读取文件失败：' + file.name))
        fr.readAsDataURL(file)
      })
    }

    const CSS = `
.bib-root { display:flex; flex-direction:column; height:100%; min-height:0; background:var(--dsw-alias-bg-base); color:var(--dsw-alias-label-primary); font-size:13px; }
.bib-head { display:flex; align-items:center; gap:10px; padding:14px 20px; border-bottom:1px solid var(--dsw-alias-border-l2); flex-wrap:wrap; position:relative; }
.bib-head::before { content:''; position:absolute; left:0; right:0; top:0; height:3px; background:linear-gradient(90deg,var(--dsw-alias-state-business-primary) 0%,var(--dsw-alias-state-business-primary) 32%,transparent 100%); opacity:.9; pointer-events:none; }
.bib-folder-bar { display:flex; align-items:center; gap:8px; padding:7px 20px; border-bottom:1px solid var(--dsw-alias-border-l1); background:var(--dsw-alias-bg-layer-1); font-size:12px; }
.bib-folder-label { color:var(--dsw-alias-label-secondary); flex:none; }
.bib-folder-path { font-family:ui-monospace,Consolas,monospace; font-size:11px; color:var(--dsw-alias-label-secondary); overflow:hidden; text-overflow:ellipsis; white-space:nowrap; background:var(--dsw-alias-bg-layer-2); border:1px solid var(--dsw-alias-border-l1); border-radius:999px; padding:2px 10px; max-width:52vw; }
.bib-folder-path::before { content:''; display:inline-block; width:5px; height:5px; border-radius:50%; background:var(--dsw-alias-state-success-primary); margin-right:7px; vertical-align:1px; }
.bib-check { display:flex; align-items:flex-start; gap:7px; font-size:12px; line-height:1.5; color:var(--dsw-alias-label-primary); cursor:pointer; margin-bottom:12px; }
.bib-check input { margin-top:2px; }
.bib-result { font-size:11px; line-height:1.7; padding:8px 10px; border-radius:7px; background:var(--dsw-alias-bg-layer-2); margin-top:10px; max-height:170px; overflow:auto; word-break:break-all; }
.bib-title { font-size:16px; font-weight:600; margin-right:6px; }
.bib-title-btn { display:inline-flex; align-items:center; gap:6px; font:inherit; font-size:16px; font-weight:600; color:var(--dsw-alias-label-primary); background:transparent; border:1px solid transparent; border-radius:6px; padding:2px 6px; margin-right:4px; cursor:pointer; transition:background .16s ease,border-color .16s ease,transform .16s ease; }
.bib-title-btn:hover { background:var(--dsw-alias-interactive-bg-hover); border-color:var(--dsw-alias-border-l1); transform:translateY(-1px); }
.bib-title-pen { font-size:11px; font-weight:400; opacity:0; color:var(--dsw-alias-label-secondary); }
.bib-title-btn:hover .bib-title-pen { opacity:1; }
.bib-brand { display:inline-flex; align-items:center; gap:8px; }
.bib-brand-badge { display:inline-flex; align-items:center; justify-content:center; width:28px; height:28px; border-radius:8px; color:var(--dsw-alias-state-business-primary); background:var(--dsw-alias-bg-layer-2); border:1px solid var(--dsw-alias-border-l1); flex:none; transition:transform .18s ease,border-color .18s ease; }
.bib-brand:hover .bib-brand-badge { transform:rotate(-4deg) scale(1.04); border-color:var(--dsw-alias-state-business-primary); }
.bib-title-input { font:inherit; font-size:16px; font-weight:600; color:var(--dsw-alias-label-primary); background:var(--dsw-alias-bg-layer-1); border:1px solid var(--dsw-alias-state-business-primary); border-radius:6px; padding:2px 6px; margin-right:4px; min-width:180px; max-width:320px; outline:none; }
.bib-chip { display:inline-flex; align-items:center; gap:6px; font-size:11px; padding:2px 9px; border-radius:999px; background:var(--dsw-alias-bg-layer-2); color:var(--dsw-alias-label-secondary); border:1px solid var(--dsw-alias-border-l1); font-family:inherit; transition:border-color .16s ease,color .16s ease,transform .16s ease; }
.bib-chip-dot { width:6px; height:6px; border-radius:50%; flex:none; background:var(--dsw-alias-label-tertiary); }
.bib-chip-dot.total { background:var(--dsw-alias-state-business-primary); }
.bib-chip-dot.library { background:var(--dsw-alias-state-success-primary); }
.bib-chip-dot.inbox { background:var(--dsw-alias-state-warning-primary); }
.bib-chip-dot.reading { background:var(--dsw-alias-state-business-primary); opacity:.65; }
.bib-chip-dot.nodes { background:var(--dsw-alias-label-secondary); }
.bib-chip-dot.projects { background:var(--dsw-alias-state-error-primary); opacity:.75; }
button.bib-chip { cursor:pointer; }
button.bib-chip:hover { color:var(--dsw-alias-state-business-primary); border-color:var(--dsw-alias-state-business-primary); transform:translateY(-1px); }
button.bib-chip.active { background:var(--dsw-alias-interactive-bg-active); color:var(--dsw-alias-state-business-primary); border-color:var(--dsw-alias-state-business-primary); font-weight:600; }
.bib-domain-card { border:1px solid var(--dsw-alias-border-l2); background:var(--dsw-alias-bg-layer-1); border-radius:9px; padding:12px 14px; margin-bottom:10px; cursor:pointer; position:relative; overflow:hidden; transition:border-color .16s ease,transform .16s ease,box-shadow .16s ease; }
.bib-domain-card::before { content:''; position:absolute; left:0; top:0; bottom:0; width:3px; background:var(--dsw-alias-state-business-primary); opacity:.35; }
.bib-domain-card:hover { border-color:var(--dsw-alias-state-business-primary); background:var(--dsw-alias-interactive-bg-hover); transform:translateY(-1px); box-shadow:0 4px 14px rgba(0,0,0,.06); }
.bib-domain-card:hover::before { opacity:1; }
.bib-domain-title { font-size:14px; font-weight:600; margin-bottom:4px; }
.bib-domain-meta { font-size:12px; color:var(--dsw-alias-label-secondary); }
.bib-spacer { flex:1; }
.bib-btn { border:1px solid var(--dsw-alias-border-l2); background:var(--dsw-alias-button-elevated-fill); color:var(--dsw-alias-label-primary); border-radius:7px; padding:6px 12px; font-size:12px; cursor:pointer; font-family:inherit; }
.bib-btn:hover { background:var(--dsw-alias-interactive-bg-hover); }
.bib-btn.primary { background:var(--dsw-alias-button-primary-fill); color:var(--dsw-alias-label-primary-inverted); border-color:transparent; }
.bib-btn.primary:hover { background:var(--dsw-alias-button-primary-hover); }
.bib-btn:disabled { opacity:.55; cursor:default; }
.bib-msg { padding:8px 20px; font-size:12px; border-bottom:1px solid var(--dsw-alias-border-l1); }
.bib-msg.error { color:var(--dsw-alias-state-error-primary); background:var(--dsw-alias-bg-layer-1); }
.bib-msg.ok { color:var(--dsw-alias-state-success-primary); background:var(--dsw-alias-bg-layer-1); }
.bib-update-bar { display:flex; align-items:center; gap:10px; flex-wrap:wrap; padding:9px 20px; font-size:12px; border-bottom:1px solid var(--dsw-alias-border-l1); background:var(--dsw-alias-bg-layer-1); }
.bib-update-bar .bib-update-title { font-weight:600; color:var(--dsw-alias-brand-primary); }
.bib-update-bar .bib-update-notes { color:var(--dsw-alias-text-secondary); flex:1 1 220px; }
.bib-update-bar a { color:var(--dsw-alias-brand-primary); text-decoration:underline; }
.bib-body { display:flex; flex:1; min-height:0; }
.bib-tree { width:330px; min-width:240px; max-width:460px; overflow:auto; border-right:1px solid var(--dsw-alias-border-l2); padding:10px 8px; background:var(--dsw-alias-bg-layer-1); position:relative; }
.bib-row { display:flex; align-items:center; gap:6px; padding:5px 8px; border-radius:6px; cursor:pointer; white-space:nowrap; position:relative; transition:background .14s ease; }
.bib-row:hover { background:var(--dsw-alias-interactive-bg-hover); }
.bib-row.active { background:var(--dsw-alias-interactive-bg-active); color:var(--dsw-alias-label-primary); font-weight:600; }
.bib-row.tree-node::before { content:''; position:absolute; top:0; bottom:0; left:calc(9px + var(--bib-depth, 0) * 12px); width:1px; background:var(--dsw-alias-border-l1); pointer-events:none; }
.bib-row.tree-node.depth-0::before { display:none; }
.bib-row.tree-node.active::before { width:2px; background:var(--dsw-alias-state-business-primary); }
.bib-row.flash { animation:bib-locate 1.3s ease-out; }
.bib-row.peek { background:var(--dsw-alias-interactive-bg-hover); box-shadow:inset 2px 0 0 var(--dsw-alias-state-business-primary); }
@keyframes bib-locate { 0%,100% { box-shadow:0 0 0 0 transparent; } 15%,55% { box-shadow:0 0 0 2px var(--dsw-alias-state-business-primary); } }
.bib-arrow { width:14px; text-align:center; color:var(--dsw-alias-label-tertiary); font-size:10px; flex:none; }
.bib-code { font-size:11px; color:var(--dsw-alias-label-tertiary); font-variant-numeric:tabular-nums; flex:none; }
.bib-name { overflow:hidden; text-overflow:ellipsis; flex:1; }
.bib-count { font-size:11px; color:var(--dsw-alias-label-secondary); background:var(--dsw-alias-bg-layer-2); border-radius:999px; padding:0 6px; flex:none; }
.bib-main { flex:1; min-width:0; overflow:auto; padding:18px 22px; }
.bib-main-head { display:flex; align-items:baseline; gap:10px; margin-bottom:14px; }
.bib-main-title { font-size:16px; font-weight:600; cursor:pointer; padding:2px 6px; margin-left:-6px; border-radius:6px; user-select:none; }
.bib-main-title:hover { background:var(--dsw-alias-interactive-bg-hover); color:var(--dsw-alias-state-business-primary); }
.bib-main-sub { color:var(--dsw-alias-label-secondary); font-size:12px; }
.bib-card { border:1px solid var(--dsw-alias-border-l2); background:var(--dsw-alias-bg-layer-1); border-radius:9px; padding:12px 14px; margin-bottom:10px; position:relative; overflow:hidden; transition:border-color .16s ease,transform .16s ease,box-shadow .16s ease; }
.bib-card::before { content:''; position:absolute; left:0; top:0; bottom:0; width:3px; background:var(--dsw-alias-border-l2); }
.bib-card.state-inbox::before { background:var(--dsw-alias-state-warning-primary); }
.bib-card.state-reading::before { background:var(--dsw-alias-state-business-primary); }
.bib-card.state-done::before { background:var(--dsw-alias-state-success-primary); }
.bib-card.locatable { cursor:pointer; }
.bib-card.locatable:hover { border-color:var(--dsw-alias-state-business-primary); transform:translateY(-1px); box-shadow:0 4px 14px rgba(0,0,0,.06); }
.bib-card-title { font-size:14px; font-weight:600; line-height:1.45; margin-bottom:5px; }
.bib-worth-line { display:flex; align-items:center; gap:8px; margin:0 0 5px; min-width:0; }
.bib-worth-wrap { display:inline-flex; align-items:center; gap:6px; flex:none; max-width:100%; }
.bib-worth-badge { font-family:inherit; font-size:10px; font-weight:600; line-height:1.5; padding:1px 7px; border-radius:999px; border:1px solid var(--bib-paper-terracotta, var(--dsw-alias-state-warning-primary)); color:var(--bib-paper-terracotta, var(--dsw-alias-state-warning-primary)); background:var(--bib-paper-warm-bg, var(--dsw-alias-bg-layer-2)); flex:none; cursor:pointer; transition:box-shadow .14s ease,filter .14s ease; }
.bib-worth-badge:hover { filter:brightness(.96); box-shadow:0 0 0 2px rgba(128,128,128,.16); }
.bib-worth-badge.medium { border-color:var(--bib-paper-accent, var(--dsw-alias-state-business-primary)); color:var(--bib-paper-accent, var(--dsw-alias-state-business-primary)); background:var(--bib-paper-accent-bg, var(--dsw-alias-bg-layer-2)); }
.bib-worth-badge.low { border-color:var(--dsw-alias-border-l2); color:var(--dsw-alias-label-tertiary); background:var(--dsw-alias-bg-layer-2); }
.bib-worth-picker { display:inline-flex; align-items:center; gap:4px; flex-wrap:wrap; }
.bib-worth-opt { font-family:inherit; font-size:10px; line-height:1.5; padding:1px 7px; border-radius:999px; border:1px solid var(--dsw-alias-border-l2); background:var(--dsw-alias-bg-layer-2); color:var(--dsw-alias-label-secondary); cursor:pointer; }
.bib-worth-opt:hover,.bib-worth-opt.on { border-color:var(--bib-paper-accent, var(--dsw-alias-state-business-primary)); color:var(--bib-paper-accent, var(--dsw-alias-state-business-primary)); background:var(--bib-paper-accent-bg, var(--dsw-alias-bg-layer-2)); }
.bib-worth-reset { font-family:inherit; font-size:10px; padding:1px 5px; border:none; background:transparent; color:var(--dsw-alias-label-tertiary); cursor:pointer; text-decoration:underline; }
.bib-worth-reset:hover { color:var(--dsw-alias-state-business-primary); }
.bib-worth-verdict { font-size:11px; color:var(--dsw-alias-label-secondary); overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.bib-card-meta { color:var(--dsw-alias-label-secondary); font-size:12px; line-height:1.6; }
.bib-cat-link { color:var(--dsw-alias-state-business-primary); background:var(--dsw-alias-bg-layer-2); border:1px solid var(--dsw-alias-border-l1); border-radius:5px; padding:0 6px; font-family:ui-monospace,Consolas,monospace; font-size:11px; }
.bib-cat-link:hover { border-color:var(--dsw-alias-state-business-primary); }
.bib-card-tags { margin-top:6px; display:flex; gap:6px; flex-wrap:wrap; }
.bib-tag { font-size:11px; padding:1px 7px; border-radius:5px; background:var(--dsw-alias-bg-layer-2); color:var(--dsw-alias-label-secondary); }
.bib-actions { display:flex; gap:8px; margin-top:10px; flex-wrap:wrap; align-items:center; }
.bib-actions-sep { width:1px; height:16px; background:var(--dsw-alias-border-l2); margin:0 2px; flex:none; }
.bib-btn.small { padding:3px 9px; font-size:11px; }
.bib-read-btn { border-color:var(--dsw-alias-state-business-primary); color:var(--dsw-alias-state-business-primary); font-weight:600; }
.bib-read-btn:hover { background:var(--dsw-alias-interactive-bg-active); }
.bib-empty { padding:40px 20px; text-align:center; color:var(--dsw-alias-label-secondary); }
.bib-empty strong { display:block; color:var(--dsw-alias-label-primary); font-size:14px; margin-bottom:6px; }
.bib-empty-art { display:block; margin:0 auto 12px; width:64px; height:64px; opacity:.55; color:var(--dsw-alias-label-tertiary); }
.bib-mask { position:fixed; inset:0; background:var(--dsw-alias-bg-mask-1); display:flex; align-items:center; justify-content:center; z-index:9999; }
.bib-dialog { width:min(560px, 90vw); max-height:85vh; overflow:auto; background:var(--dsw-alias-bg-layer-1); border:1px solid var(--dsw-alias-border-l3); border-radius:12px; padding:20px 22px; box-shadow:0 16px 48px rgba(0,0,0,.25); }
.bib-dialog h3 { margin:0 0 12px; font-size:16px; font-weight:600; }
.bib-field { margin-bottom:12px; }
.bib-field label { display:block; font-size:12px; color:var(--dsw-alias-label-secondary); margin-bottom:5px; }
.bib-input, .bib-select, .bib-textarea { width:100%; box-sizing:border-box; background:var(--dsw-alias-bg-base); color:var(--dsw-alias-label-primary); border:1px solid var(--dsw-alias-border-l2); border-radius:7px; padding:7px 10px; font-size:13px; font-family:inherit; }
.bib-textarea { min-height:160px; resize:vertical; line-height:1.5; }
.bib-dialog-foot { display:flex; justify-content:flex-end; gap:8px; margin-top:16px; }
.bib-hint { font-size:12px; color:var(--dsw-alias-label-secondary); line-height:1.6; margin-bottom:12px; }
.bib-drop { border:1.5px dashed var(--dsw-alias-border-l3); border-radius:9px; padding:20px; text-align:center; cursor:pointer; color:var(--dsw-alias-label-secondary); }
.bib-drop:hover { background:var(--dsw-alias-interactive-bg-hover); }
.bib-filelist { margin:10px 0 0; padding-left:18px; font-size:12px; color:var(--dsw-alias-label-secondary); max-height:160px; overflow:auto; }
.bib-code-preview { font-size:12px; color:var(--dsw-alias-state-business-primary); margin-top:4px; }
.bib-dialog.wide { width:min(1080px, 94vw); height:88vh; display:flex; flex-direction:column; padding:14px 16px; }
.bib-pdf-frame { flex:1; min-height:0; width:100%; border:1px solid var(--dsw-alias-border-l2); border-radius:8px; background:var(--dsw-alias-bg-base); }
.bib-ai-box { padding:10px 12px; border-radius:8px; background:var(--dsw-alias-bg-layer-2); border:1px solid var(--dsw-alias-border-l1); font-size:12px; line-height:1.6; margin-bottom:12px; }
.bib-ai-label { color:var(--dsw-alias-label-secondary); font-weight:600; margin-right:6px; }
.bib-spin { display:inline-block; width:12px; height:12px; border:2px solid var(--dsw-alias-border-l3); border-top-color:var(--dsw-alias-state-business-primary); border-radius:50%; animation:bib-spin .8s linear infinite; vertical-align:-2px; margin-right:6px; }
@keyframes bib-spin { to { transform:rotate(360deg); } }
.bib-chip-row { display:flex; gap:6px; flex-wrap:wrap; align-items:center; margin-bottom:10px; }
.bib-chip-btn { border:1px solid var(--dsw-alias-border-l2); background:var(--dsw-alias-bg-layer-2); color:var(--dsw-alias-label-secondary); border-radius:999px; padding:3px 10px; font-size:11px; cursor:pointer; font-family:inherit; }
.bib-chip-btn:hover { color:var(--dsw-alias-state-business-primary); border-color:var(--dsw-alias-state-business-primary); }
.bib-child-row { display:flex; gap:6px; margin-bottom:6px; align-items:center; }
.bib-preview { font-size:12px; line-height:1.8; padding:8px 12px; border-radius:7px; background:var(--dsw-alias-bg-layer-2); border:1px solid var(--dsw-alias-border-l1); }
.bib-preview .indent { padding-left:18px; color:var(--dsw-alias-label-secondary); }
.bib-reader-page { flex:1; width:100%; height:100%; min-width:0; min-height:0; display:flex; flex-direction:column; background:var(--dsw-alias-bg-base); overflow:hidden; }
.bib-reader-mask { position:fixed; inset:0; background:rgba(15,23,42,.52); z-index:10000; display:flex; align-items:center; justify-content:center; padding:26px; }
.bib-reader-window { width:calc(100vw - 52px); height:calc(100vh - 52px); display:flex; flex-direction:column; background:var(--dsw-alias-bg-base); border:1px solid var(--dsw-alias-border-l2); border-radius:10px; box-shadow:0 24px 70px rgba(0,0,0,.32); overflow:hidden; }
.bib-reader-close { border:1px solid var(--dsw-alias-state-business-primary) !important; color:var(--dsw-alias-state-business-primary) !important; font-weight:600; }
.bib-reader-bar { display:flex; align-items:center; gap:8px; padding:8px 14px; border-bottom:1px solid var(--dsw-alias-border-l2); background:var(--dsw-alias-bg-layer-1); font-size:12px; flex:none; }
.bib-reader-dragbar { height:10px; padding:0; }
.bib-reader-title { font-weight:600; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; flex:1; }
.bib-reader-tools { display:flex; align-items:center; gap:5px; }
.bib-reader-tool { border:1px solid var(--dsw-alias-border-l2); background:var(--dsw-alias-bg-layer-2); color:var(--dsw-alias-label-secondary); border-radius:6px; padding:4px 9px; font-size:12px; cursor:pointer; font-family:inherit; line-height:1.2; }
.bib-reader-tool:hover { color:var(--dsw-alias-state-business-primary); border-color:var(--dsw-alias-state-business-primary); }
.bib-reader-frame { flex:1; min-height:0; width:100%; border:0; background:var(--dsw-alias-bg-base); }
.bib-resize-handle { position:absolute; z-index:20; }
.bib-resize-n { top:0; left:16px; right:16px; height:8px; cursor:ns-resize; }
.bib-resize-s { bottom:0; left:16px; right:16px; height:8px; cursor:ns-resize; }
.bib-resize-e { right:0; top:16px; bottom:16px; width:8px; cursor:ew-resize; }
.bib-resize-w { left:0; top:16px; bottom:16px; width:8px; cursor:ew-resize; }
.bib-resize-nw { top:0; left:0; width:16px; height:16px; cursor:nwse-resize; }
.bib-resize-ne { top:0; right:0; width:16px; height:16px; cursor:nesw-resize; }
.bib-resize-sw { bottom:0; left:0; width:16px; height:16px; cursor:nesw-resize; }
.bib-resize-se { bottom:0; right:0; width:16px; height:16px; cursor:nwse-resize; }
.bib-search-bar { display:flex; align-items:center; gap:8px; padding:9px 20px; border-bottom:1px solid var(--dsw-alias-border-l1); background:var(--dsw-alias-bg-layer-1); flex-wrap:wrap; }
.bib-search-field { flex:1; min-width:220px; position:relative; display:flex; align-items:center; }
.bib-search-icon { position:absolute; left:9px; display:inline-flex; color:var(--dsw-alias-label-tertiary); pointer-events:none; }
.bib-search-input { width:100%; box-sizing:border-box; background:var(--dsw-alias-bg-base); color:var(--dsw-alias-label-primary); border:1px solid var(--dsw-alias-border-l2); border-radius:7px; padding:6px 10px 6px 30px; font-size:12px; font-family:inherit; outline:none; transition:border-color .16s ease,box-shadow .16s ease; }
.bib-search-input:focus { border-color:var(--dsw-alias-state-business-primary); box-shadow:0 0 0 2px var(--dsw-alias-interactive-bg-active); }
.bib-search-input:focus + .bib-search-icon { color:var(--dsw-alias-state-business-primary); }
.bib-search-select { background:var(--dsw-alias-bg-base); color:var(--dsw-alias-label-primary); border:1px solid var(--dsw-alias-border-l2); border-radius:7px; padding:6px 8px; font-size:11px; font-family:inherit; }
.bib-snippet { margin-top:5px; font-size:12px; line-height:1.6; color:var(--dsw-alias-label-secondary); }
.bib-snippet mark { background:var(--dsw-alias-state-warning-surface); color:var(--dsw-alias-state-warning-primary); border-radius:3px; padding:0 2px; }
.bib-hit-pages { display:flex; gap:5px; flex-wrap:wrap; margin-top:6px; align-items:center; }
.bib-page-chip { border:1px solid var(--dsw-alias-border-l2); background:var(--dsw-alias-bg-layer-2); color:var(--dsw-alias-state-business-primary); border-radius:999px; padding:1px 8px; font-size:11px; cursor:pointer; font-family:inherit; }
.bib-page-chip:hover { border-color:var(--dsw-alias-state-business-primary); }
.bib-cite-pre { white-space:pre-wrap; word-break:break-word; font-family:ui-monospace,Consolas,monospace; font-size:11px; line-height:1.6; background:var(--dsw-alias-bg-layer-2); border:1px solid var(--dsw-alias-border-l1); border-radius:7px; padding:10px 12px; max-height:320px; overflow:auto; color:var(--dsw-alias-label-primary); }
.bib-gloss-row { display:flex; flex-direction:column; padding:0; border-bottom:1px solid var(--dsw-alias-border-l1); font-size:12px; }
.bib-gloss-head { display:flex; align-items:flex-start; gap:10px; padding:8px 10px; cursor:pointer; }
.bib-gloss-head:hover { background:var(--dsw-alias-bg-layer-2); }
.bib-gloss-abbr { font-weight:600; min-width:74px; color:var(--dsw-alias-state-business-primary); font-family:ui-monospace,Consolas,monospace; }
.bib-gloss-full { flex:1; line-height:1.5; }
.bib-gloss-explain { color:var(--dsw-alias-label-secondary); font-size:11px; margin-top:2px; }
.bib-gloss-body { padding:0 10px 10px 94px; }
.bib-gloss-edit { display:flex; flex-direction:column; gap:6px; }
.bib-gloss-actions { display:flex; gap:6px; align-items:center; margin-top:6px; }
.bib-gloss-caret { color:var(--dsw-alias-label-tertiary); font-size:11px; min-width:12px; }
.bib-gloss-meta { font-size:11px; color:var(--dsw-alias-label-tertiary); }
.bib-gloss-list { max-height:46vh; overflow:auto; border:1px solid var(--dsw-alias-border-l1); border-radius:8px; margin-bottom:12px; }
.bib-btn.small.bib-on { border-color:var(--dsw-alias-state-business-primary); color:var(--dsw-alias-state-business-primary); background:var(--dsw-alias-interactive-bg-active); }
    .bib-btn.bib-danger { border-color:#ef4444; color:#dc2626; }
.bib-mini-select { border:1px solid var(--dsw-alias-border-l2); background:var(--dsw-alias-bg-layer-2); color:var(--dsw-alias-label-primary); border-radius:6px; padding:3px 6px; font-size:11px; font-family:inherit; }
.bib-tree-sep { font-size:11px; font-weight:600; letter-spacing:.04em; color:var(--dsw-alias-label-tertiary); padding:12px 8px 4px; border-top:1px solid var(--dsw-alias-border-l1); margin-top:8px; }
.bib-tree-sep.simple { border-top:0; margin-top:0; padding-top:8px; }
.bib-project-card { border:1px solid var(--dsw-alias-border-l2); background:var(--dsw-alias-bg-layer-1); border-radius:9px; padding:12px 14px; margin-bottom:10px; position:relative; overflow:hidden; transition:border-color .16s ease,transform .16s ease,box-shadow .16s ease; }
.bib-project-card::before { content:''; position:absolute; left:0; top:0; bottom:0; width:3px; background:var(--dsw-alias-state-error-primary); opacity:.45; }
.bib-project-card:hover { border-color:var(--dsw-alias-state-business-primary); transform:translateY(-1px); box-shadow:0 4px 14px rgba(0,0,0,.06); }
.bib-project-card:hover::before { opacity:1; }
.bib-project-title { font-size:14px; font-weight:600; margin-bottom:4px; }
.bib-project-meta { font-size:12px; color:var(--dsw-alias-label-secondary); line-height:1.5; }
.bib-project-bar { display:flex; align-items:center; gap:8px; flex-wrap:wrap; margin-bottom:12px; }
/* beta.12: collaboration sync — redesigned layout */
.bib-sync-dialog {
  max-width:780px; width:min(780px,94vw); max-height:88vh; padding:0;
  display:flex; flex-direction:column; overflow:hidden;
  background:var(--bib-paper-card); box-shadow:0 24px 64px rgba(35,42,53,.22);
}
.bib-sync-head {
  display:flex; align-items:center; gap:14px; padding:20px 26px 18px;
  background:linear-gradient(180deg,var(--bib-paper-layer),var(--bib-paper-card));
  border-bottom:1px solid var(--bib-paper-line);
}
.bib-sync-logo {
  width:42px; height:42px; flex:none; border-radius:12px; display:flex;
  align-items:center; justify-content:center; font-size:20px;
  background:var(--bib-paper-accent-bg); border:1px solid var(--bib-paper-accent);
  box-shadow:var(--bib-paper-shadow);
}
.bib-sync-head-text { flex:1; min-width:0; }
.bib-sync-head h3 { margin:0; font-size:17px; font-weight:600; color:var(--bib-paper-text); letter-spacing:.01em; }
.bib-sync-head .bib-sync-hint { margin:3px 0 0; font-size:12px; }
.bib-sync-head-actions { display:flex; align-items:center; gap:6px; flex:none; }
.bib-sync-close {
  width:30px; height:30px; border:0; border-radius:7px; cursor:pointer; font-size:17px;
  background:transparent; color:var(--bib-paper-muted); line-height:1;
}
.bib-sync-close:hover { background:var(--bib-paper-layer); color:var(--bib-paper-text); }
.bib-sync-statusbar {
  display:flex; align-items:center; gap:12px; flex-wrap:wrap;
  padding:10px 26px; background:var(--bib-paper-card);
  border-bottom:1px solid var(--bib-paper-line);
}
.bib-sync-statusbar .bib-sync-spacer { flex:1; }
.bib-sync-badge {
  display:inline-flex; align-items:center; gap:6px; padding:4px 11px; border-radius:999px;
  font-size:12px; font-weight:500; background:var(--bib-paper-ok-bg);
  color:var(--bib-paper-ok); border:1px solid var(--bib-paper-ok);
}
.bib-sync-badge::before { content:''; width:6px; height:6px; border-radius:50%; background:currentColor; }
.bib-sync-server-note {
  flex-basis:100%; font-size:11px; color:var(--bib-paper-muted);
  background:var(--bib-paper-layer); border-radius:6px; padding:6px 10px;
  word-break:break-all;
}
.bib-sync-tabs { display:flex; gap:6px; padding:0 26px; border-bottom:1px solid var(--bib-paper-line); background:var(--bib-paper-card); }
.bib-sync-tab {
  border:0; background:transparent; cursor:pointer; padding:13px 18px;
  font-size:13px; color:var(--bib-paper-muted); border-bottom:2px solid transparent;
  margin-bottom:-1px; transition:color .14s ease,border-color .14s ease;
}
.bib-sync-tab:hover { color:var(--bib-paper-text); }
.bib-sync-tab.active { color:var(--bib-paper-accent); border-bottom-color:var(--bib-paper-accent); font-weight:600; }
.bib-sync-body { padding:22px 26px 24px; overflow-y:auto; flex:1; min-height:0; }
.bib-sync-foot {
  display:flex; align-items:center; gap:10px; padding:12px 26px;
  border-top:1px solid var(--bib-paper-line); background:var(--bib-paper-layer);
}
.bib-sync-foot .bib-msg { flex:1; padding:0; border:0; background:transparent; }
.bib-sync-section {
  border:1px solid var(--bib-paper-line); border-radius:10px; padding:14px 16px;
  margin-bottom:12px; background:var(--bib-paper-card); box-shadow:var(--bib-paper-shadow);
}
.bib-sync-section h4 { margin:0 0 8px; font-size:14px; font-weight:600; }
.bib-sync-hint { font-size:12px; color:var(--bib-paper-muted); line-height:1.6; margin:6px 0; }
.bib-sync-code {
  font-family:ui-monospace,SFMono-Regular,Consolas,monospace; font-size:20px; font-weight:600;
  letter-spacing:.1em; color:var(--bib-paper-accent); background:var(--bib-paper-card);
  padding:7px 14px; border-radius:7px; border:1px dashed var(--bib-paper-accent);
  display:inline-block;
}
.bib-sync-row { display:flex; align-items:center; gap:8px; flex-wrap:wrap; margin-top:8px; }
.bib-sync-list { max-height:260px; overflow-y:auto; border:1px solid var(--bib-paper-line); border-radius:8px; }
.bib-sync-item { padding:9px 12px; border-bottom:1px solid var(--bib-paper-line); font-size:12px; display:flex; justify-content:space-between; gap:8px; }
.bib-sync-item:last-child { border-bottom:0; }
.bib-sync-item-meta { color:var(--bib-paper-muted); font-size:11px; }
.bib-sync-inline { display:inline-flex; align-items:center; gap:6px; font-size:12px; color:var(--bib-paper-muted); }
.bib-sync-panel-title { display:flex; align-items:baseline; justify-content:space-between; gap:12px; margin-bottom:14px; }
.bib-sync-panel-title h4 { margin:0; font-size:15px; font-weight:600; color:var(--bib-paper-text); }
.bib-sync-link {
  border:1px solid var(--bib-paper-line); border-radius:11px; padding:16px 18px;
  margin-bottom:14px; background:var(--bib-paper-card); box-shadow:var(--bib-paper-shadow);
}
.bib-sync-link:last-child { margin-bottom:0; }
.bib-sync-card-head { display:flex; align-items:flex-start; justify-content:space-between; gap:14px; flex-wrap:wrap; }
.bib-sync-card-title { display:flex; align-items:center; gap:9px; flex-wrap:wrap; }
.bib-sync-card-title strong { font-size:15px; font-weight:600; color:var(--bib-paper-text); }
.bib-sync-card-stats { font-size:11px; color:var(--bib-paper-muted); background:var(--bib-paper-layer); padding:4px 10px; border-radius:999px; }
.bib-sync-card-actions { display:flex; align-items:center; gap:8px; flex-wrap:wrap; margin-top:12px; padding-top:12px; border-top:1px solid var(--bib-paper-line); }
.bib-sync-invite-panel {
  margin-top:12px; padding:14px 16px; border-radius:9px;
  background:var(--bib-paper-accent-bg); border:1px solid var(--bib-paper-line);
}
.bib-sync-invite-top { display:flex; align-items:center; justify-content:space-between; gap:14px; flex-wrap:wrap; }
.bib-sync-invite-code { display:flex; align-items:center; gap:10px; flex-wrap:wrap; margin-top:8px; }
.bib-sync-form-card {
  border:1px solid var(--bib-paper-line); border-radius:11px; padding:20px 22px;
  background:var(--bib-paper-card); box-shadow:var(--bib-paper-shadow);
}
.bib-sync-form-card h4 { margin:0; font-size:15px; font-weight:600; }
.bib-sync-form-card .bib-sync-hint { margin:4px 0 16px; }
.bib-sync-form-card .bib-field { margin-bottom:14px; }
.bib-sync-form-card .bib-field label { color:var(--bib-paper-text); font-weight:500; }
.bib-sync-form-foot { display:flex; justify-content:flex-end; margin-top:18px; padding-top:14px; border-top:1px solid var(--bib-paper-line); }
.bib-sync-login-grid { display:flex; gap:20px; flex-wrap:wrap; }
.bib-sync-login-col { flex:1 1 300px; min-width:0; }
.bib-sync-details { font-size:12px; }
.bib-sync-details summary { cursor:pointer; color:var(--bib-paper-muted); user-select:none; padding:2px 0; }
.bib-sync-details[open] summary { margin-bottom:6px; }
.bib-pw-wrap { position:relative; }
.bib-pw-wrap .bib-input { padding-right:38px; }
.bib-pw-eye { position:absolute; right:6px; top:50%; transform:translateY(-50%); border:0; background:transparent; cursor:pointer; padding:4px 6px; line-height:1; color:var(--bib-paper-muted); display:inline-flex; align-items:center; }
.bib-pw-eye:hover { color:var(--bib-paper-accent); }
@media (max-width:680px) {
  .bib-sync-head, .bib-sync-statusbar, .bib-sync-tabs, .bib-sync-body, .bib-sync-foot { padding-left:16px; padding-right:16px; }
}
/* beta.12: role badges, member management & paper comments */
.bib-role-badge { display:inline-flex; align-items:center; padding:1px 7px; border-radius:999px; font-size:11px; font-weight:500; background:var(--dsw-alias-bg-layer-2); border:1px solid var(--dsw-alias-border-l2); color:var(--dsw-alias-text-secondary); }
.bib-role-badge.owner { background:var(--bib-paper-warm-bg); color:var(--bib-paper-warm); border-color:var(--bib-paper-terracotta); }
.bib-role-badge.admin { background:var(--bib-paper-accent-bg); color:var(--bib-paper-accent); border-color:var(--bib-paper-accent); }
.bib-member-row { display:flex; align-items:center; gap:8px; flex-wrap:wrap; padding:7px 0; border-bottom:1px solid var(--dsw-alias-border-l1); font-size:12px; }
.bib-member-row:last-child { border-bottom:0; }
.bib-member-name { flex:1; min-width:110px; font-weight:500; }
.bib-comment-dialog { max-width:600px; width:min(600px,94vw); max-height:84vh; overflow-y:auto; }
.bib-comment-list { max-height:46vh; overflow-y:auto; border:1px solid var(--dsw-alias-border-l1); border-radius:8px; padding:4px 0; margin:10px 0; background:var(--dsw-alias-bg-layer-1); }
.bib-comment-item { padding:10px 12px; border-bottom:1px solid var(--dsw-alias-border-l1); font-size:12px; }
.bib-comment-item:last-child { border-bottom:0; }
.bib-comment-item.reply { margin-left:22px; border-left:2px solid var(--dsw-alias-border-l2); }
.bib-comment-head { display:flex; align-items:center; gap:7px; flex-wrap:wrap; margin-bottom:5px; }
.bib-comment-author { font-weight:600; }
.bib-comment-time { font-size:11px; color:var(--dsw-alias-text-secondary); }
.bib-comment-text { line-height:1.6; white-space:pre-wrap; word-break:break-word; }
.bib-comment-actions { display:flex; gap:6px; margin-top:5px; }
.bib-comment-box { display:flex; flex-direction:column; gap:6px; }
.bib-comment-box textarea { width:100%; min-height:70px; resize:vertical; padding:8px 10px; border:1px solid var(--dsw-alias-border-l2); border-radius:6px; font-size:12px; font-family:inherit; background:var(--dsw-alias-bg-layer-1); color:var(--dsw-alias-text-primary); }
.bib-pick-list { max-height:46vh; overflow:auto; border:1px solid var(--dsw-alias-border-l1); border-radius:8px; margin:10px 0; }
.bib-pick-row { display:flex; align-items:flex-start; gap:8px; padding:7px 10px; border-bottom:1px solid var(--dsw-alias-border-l1); font-size:12px; line-height:1.45; }
.bib-pick-row:last-child { border-bottom:0; }
.bib-pick-row label { display:flex; align-items:flex-start; gap:8px; flex:1; cursor:pointer; }
.bib-pick-row input { margin-top:2px; flex:none; }
.bib-pick-name { flex:1; min-width:0; }
.bib-pick-meta { font-size:11px; color:var(--dsw-alias-label-tertiary); }
.bib-btn { transition:background .14s ease,border-color .14s ease,transform .14s ease; }
.bib-btn:hover { transform:translateY(-1px); }
.bib-btn:active { transform:translateY(0); }
.bib-tree-sep { display:flex; align-items:center; gap:8px; }
.bib-tree-sep::after { content:''; flex:1; height:1px; background:var(--dsw-alias-border-l1); }
.bib-tree-sep.simple::after { display:none; }
.bib-main-head { padding-bottom:10px; border-bottom:1px solid var(--dsw-alias-border-l1); }
.bib-main-title::before { content:''; display:inline-block; width:3px; height:14px; border-radius:2px; background:var(--dsw-alias-state-business-primary); margin-right:8px; vertical-align:-2px; }
/* beta.10 设计系统：与精读台共享同一套字号/字重/间距/圆角刻度与纸感色板 */
.bib-root {
  --bib-t-h1:16px; --bib-t-h2:14px; --bib-t-body:13px; --bib-t-sub:12px; --bib-t-meta:11px;
  --bib-w-strong:600; --bib-w-medium:500; --bib-w-regular:400;
  --bib-s-1:4px; --bib-s-2:8px; --bib-s-3:12px; --bib-s-4:16px; --bib-s-5:24px; --bib-s-6:32px;
  --bib-r-sm:6px; --bib-r-md:9px;
}
.bib-head { padding:16px 24px; gap:var(--bib-s-3); }
.bib-title-btn, .bib-title-input { font-size:var(--bib-t-h1); font-weight:var(--bib-w-strong); }
.bib-chip { font-size:var(--bib-t-sub); padding:3px 10px; }
.bib-folder-bar { padding:8px 24px; }
.bib-search-bar { padding:10px 24px; }
.bib-tree { padding:12px 10px; }
.bib-main { padding:22px 26px 48px; }
.bib-main-title { font-size:var(--bib-t-h2); font-weight:var(--bib-w-strong); }
.bib-main-sub, .bib-hint, .bib-card-meta, .bib-domain-meta, .bib-project-meta, .bib-gloss-meta { font-size:var(--bib-t-sub); }
.bib-card, .bib-domain-card, .bib-project-card { padding:14px 16px; margin-bottom:var(--bib-s-3); border-radius:var(--bib-r-md); border-color:var(--dsw-alias-border-l1); }
.bib-card-title, .bib-domain-title, .bib-project-title { font-size:var(--bib-t-h2); font-weight:var(--bib-w-strong); }
.bib-btn { font-weight:var(--bib-w-medium); }
.bib-tree-sep { font-weight:var(--bib-w-strong); }
.bib-brand-badge { border-radius:var(--bib-r-sm); }
/* 主题色板：由 themes.js 生成（node themes.js 同步），仅重映射插件作用域内的语义变量，不影响 DSH 宿主界面 */
/* BIOLIT_THEMES_START */
.bib-root, .bib-mask {
  --bib-paper-bg:#f0f2f6; --bib-paper-card:#fafbfe; --bib-paper-layer:#e5e9f1; --bib-paper-line:#d3dae6;
  --bib-paper-text:#222b3b; --bib-paper-muted:#657186; --bib-paper-accent:#34547e; --bib-paper-accent-bg:#e5ecf7;
  --bib-paper-warm:#a05a36; --bib-paper-warm-bg:#f8ece5; --bib-paper-terracotta:#b96b42;
  --bib-paper-ok:#3c7065; --bib-paper-ok-bg:#e5f1ee;
  --bib-paper-fiber:rgba(70,90,130,.016); --bib-paper-shadow:0 1px 2px rgba(38,52,80,.045), 0 4px 12px rgba(38,52,80,.03); --bib-paper-shadow-hover:0 2px 4px rgba(38,52,80,.065), 0 8px 20px rgba(38,52,80,.055);
  --dsw-alias-bg-base:#f0f2f6;
  --dsw-alias-bg-layer-1:#fafbfe;
  --dsw-alias-bg-layer-2:#e5e9f1;
  --dsw-alias-bg-tertiary:#d3dae6;
  --dsw-alias-bg-mask-1:rgba(30,40,60,.42);
  --dsw-alias-border-l1:#d3dae6;
  --dsw-alias-border-l2:#bdc7d8;
  --dsw-alias-border-l3:#a5b2c8;
  --dsw-alias-label-primary:#222b3b;
  --dsw-alias-label-secondary:#657186;
  --dsw-alias-label-tertiary:#8a95a8;
  --dsw-alias-label-primary-inverted:#fafbfe;
  --dsw-alias-state-business-primary:#34547e;
  --dsw-alias-state-success-primary:#3c7065;
  --dsw-alias-state-warning-primary:#a05a36;
  --dsw-alias-state-warning-surface:#f8ece5;
  --dsw-alias-state-error-primary:#b04a54;
  --dsw-alias-interactive-bg-hover:#e9eef6;
  --dsw-alias-interactive-bg-active:#e5ecf7;
  --dsw-alias-button-elevated-fill:#fafbfe;
  --dsw-alias-button-primary-fill:#34547e;
  --dsw-alias-button-primary-hover:#294366;
  --dsw-alias-brand-primary:#34547e;
}
[data-biolit-theme="dailan"] .bib-root, [data-biolit-theme="dailan"] .bib-mask {
  --bib-paper-bg:#f0f2f6; --bib-paper-card:#fafbfe; --bib-paper-layer:#e5e9f1; --bib-paper-line:#d3dae6;
  --bib-paper-text:#222b3b; --bib-paper-muted:#657186; --bib-paper-accent:#34547e; --bib-paper-accent-bg:#e5ecf7;
  --bib-paper-warm:#a05a36; --bib-paper-warm-bg:#f8ece5; --bib-paper-terracotta:#b96b42;
  --bib-paper-ok:#3c7065; --bib-paper-ok-bg:#e5f1ee;
  --bib-paper-fiber:rgba(70,90,130,.016); --bib-paper-shadow:0 1px 2px rgba(38,52,80,.045), 0 4px 12px rgba(38,52,80,.03); --bib-paper-shadow-hover:0 2px 4px rgba(38,52,80,.065), 0 8px 20px rgba(38,52,80,.055);
  --dsw-alias-bg-base:#f0f2f6;
  --dsw-alias-bg-layer-1:#fafbfe;
  --dsw-alias-bg-layer-2:#e5e9f1;
  --dsw-alias-bg-tertiary:#d3dae6;
  --dsw-alias-bg-mask-1:rgba(30,40,60,.42);
  --dsw-alias-border-l1:#d3dae6;
  --dsw-alias-border-l2:#bdc7d8;
  --dsw-alias-border-l3:#a5b2c8;
  --dsw-alias-label-primary:#222b3b;
  --dsw-alias-label-secondary:#657186;
  --dsw-alias-label-tertiary:#8a95a8;
  --dsw-alias-label-primary-inverted:#fafbfe;
  --dsw-alias-state-business-primary:#34547e;
  --dsw-alias-state-success-primary:#3c7065;
  --dsw-alias-state-warning-primary:#a05a36;
  --dsw-alias-state-warning-surface:#f8ece5;
  --dsw-alias-state-error-primary:#b04a54;
  --dsw-alias-interactive-bg-hover:#e9eef6;
  --dsw-alias-interactive-bg-active:#e5ecf7;
  --dsw-alias-button-elevated-fill:#fafbfe;
  --dsw-alias-button-primary-fill:#34547e;
  --dsw-alias-button-primary-hover:#294366;
  --dsw-alias-brand-primary:#34547e;
}
[data-biolit-theme="xuanzhi"] .bib-root, [data-biolit-theme="xuanzhi"] .bib-mask {
  --bib-paper-bg:#f6f4ef; --bib-paper-card:#fffefb; --bib-paper-layer:#f1eee7; --bib-paper-line:#e4dfd5;
  --bib-paper-text:#232a35; --bib-paper-muted:#6e7480; --bib-paper-accent:#3b5b80; --bib-paper-accent-bg:#eaf0f6;
  --bib-paper-warm:#9a5b32; --bib-paper-warm-bg:#fbf1e8; --bib-paper-terracotta:#b4653a;
  --bib-paper-ok:#3d7057; --bib-paper-ok-bg:#e9f3ed;
  --bib-paper-fiber:rgba(116,96,68,.018); --bib-paper-shadow:0 1px 2px rgba(52,43,30,.045), 0 4px 12px rgba(52,43,30,.03); --bib-paper-shadow-hover:0 2px 4px rgba(52,43,30,.06), 0 8px 20px rgba(52,43,30,.055);
  --dsw-alias-bg-base:#f6f4ef;
  --dsw-alias-bg-layer-1:#fffefb;
  --dsw-alias-bg-layer-2:#f1eee7;
  --dsw-alias-bg-tertiary:#e4dfd5;
  --dsw-alias-bg-mask-1:rgba(35,42,53,.42);
  --dsw-alias-border-l1:#e4dfd5;
  --dsw-alias-border-l2:#d9d2c4;
  --dsw-alias-border-l3:#c8bfae;
  --dsw-alias-label-primary:#232a35;
  --dsw-alias-label-secondary:#6e7480;
  --dsw-alias-label-tertiary:#9196a0;
  --dsw-alias-label-primary-inverted:#fffefb;
  --dsw-alias-state-business-primary:#3b5b80;
  --dsw-alias-state-success-primary:#3d7057;
  --dsw-alias-state-warning-primary:#9a5b32;
  --dsw-alias-state-warning-surface:#fbf1e8;
  --dsw-alias-state-error-primary:#b34b4b;
  --dsw-alias-interactive-bg-hover:#f2ede3;
  --dsw-alias-interactive-bg-active:#eaf0f6;
  --dsw-alias-button-elevated-fill:#fffefb;
  --dsw-alias-button-primary-fill:#3b5b80;
  --dsw-alias-button-primary-hover:#314c6b;
  --dsw-alias-brand-primary:#3b5b80;
}
[data-biolit-theme="songyan"] .bib-root, [data-biolit-theme="songyan"] .bib-mask {
  --bib-paper-bg:#f1f2ee; --bib-paper-card:#fafbf8; --bib-paper-layer:#e7eae4; --bib-paper-line:#d8ddd5;
  --bib-paper-text:#202923; --bib-paper-muted:#66726a; --bib-paper-accent:#2f5d4e; --bib-paper-accent-bg:#e3efe9;
  --bib-paper-warm:#a24534; --bib-paper-warm-bg:#f8ebe7; --bib-paper-terracotta:#b54e3b;
  --bib-paper-ok:#3d7057; --bib-paper-ok-bg:#e5f0e9;
  --bib-paper-fiber:rgba(70,90,75,.016); --bib-paper-shadow:0 1px 2px rgba(38,50,40,.05), 0 4px 12px rgba(38,50,40,.03); --bib-paper-shadow-hover:0 2px 4px rgba(38,50,40,.07), 0 8px 20px rgba(38,50,40,.06);
  --dsw-alias-bg-base:#f1f2ee;
  --dsw-alias-bg-layer-1:#fafbf8;
  --dsw-alias-bg-layer-2:#e7eae4;
  --dsw-alias-bg-tertiary:#d8ddd5;
  --dsw-alias-bg-mask-1:rgba(28,38,32,.42);
  --dsw-alias-border-l1:#d8ddd5;
  --dsw-alias-border-l2:#c5ccc1;
  --dsw-alias-border-l3:#b0b9ac;
  --dsw-alias-label-primary:#202923;
  --dsw-alias-label-secondary:#66726a;
  --dsw-alias-label-tertiary:#8b978e;
  --dsw-alias-label-primary-inverted:#fafbf8;
  --dsw-alias-state-business-primary:#2f5d4e;
  --dsw-alias-state-success-primary:#3d7057;
  --dsw-alias-state-warning-primary:#a24534;
  --dsw-alias-state-warning-surface:#f8ebe7;
  --dsw-alias-state-error-primary:#b34b4b;
  --dsw-alias-interactive-bg-hover:#e9ede6;
  --dsw-alias-interactive-bg-active:#e3efe9;
  --dsw-alias-button-elevated-fill:#fafbf8;
  --dsw-alias-button-primary-fill:#2f5d4e;
  --dsw-alias-button-primary-hover:#244a3e;
  --dsw-alias-brand-primary:#2f5d4e;
}
[data-biolit-theme="qingci"] .bib-root, [data-biolit-theme="qingci"] .bib-mask {
  --bib-paper-bg:#f0f4f3; --bib-paper-card:#fbfdfc; --bib-paper-layer:#e5ecea; --bib-paper-line:#d3dfdc;
  --bib-paper-text:#1d2e2d; --bib-paper-muted:#607573; --bib-paper-accent:#2b6f78; --bib-paper-accent-bg:#e0f0f1;
  --bib-paper-warm:#a3652c; --bib-paper-warm-bg:#f9efe2; --bib-paper-terracotta:#bf7a35;
  --bib-paper-ok:#3a7a62; --bib-paper-ok-bg:#e4f2eb;
  --bib-paper-fiber:rgba(60,110,105,.016); --bib-paper-shadow:0 1px 2px rgba(30,60,58,.045), 0 4px 12px rgba(30,60,58,.03); --bib-paper-shadow-hover:0 2px 4px rgba(30,60,58,.065), 0 8px 20px rgba(30,60,58,.055);
  --dsw-alias-bg-base:#f0f4f3;
  --dsw-alias-bg-layer-1:#fbfdfc;
  --dsw-alias-bg-layer-2:#e5ecea;
  --dsw-alias-bg-tertiary:#d3dfdc;
  --dsw-alias-bg-mask-1:rgba(24,46,46,.42);
  --dsw-alias-border-l1:#d3dfdc;
  --dsw-alias-border-l2:#bed0cb;
  --dsw-alias-border-l3:#a7bfb9;
  --dsw-alias-label-primary:#1d2e2d;
  --dsw-alias-label-secondary:#607573;
  --dsw-alias-label-tertiary:#869c99;
  --dsw-alias-label-primary-inverted:#fbfdfc;
  --dsw-alias-state-business-primary:#2b6f78;
  --dsw-alias-state-success-primary:#3a7a62;
  --dsw-alias-state-warning-primary:#a3652c;
  --dsw-alias-state-warning-surface:#f9efe2;
  --dsw-alias-state-error-primary:#b4524c;
  --dsw-alias-interactive-bg-hover:#e6efed;
  --dsw-alias-interactive-bg-active:#e0f0f1;
  --dsw-alias-button-elevated-fill:#fbfdfc;
  --dsw-alias-button-primary-fill:#2b6f78;
  --dsw-alias-button-primary-hover:#21575f;
  --dsw-alias-brand-primary:#2b6f78;
}
[data-biolit-theme="jiangtan"] .bib-root, [data-biolit-theme="jiangtan"] .bib-mask {
  --bib-paper-bg:#f7f1ea; --bib-paper-card:#fffaf4; --bib-paper-layer:#f0e6da; --bib-paper-line:#e3d5c4;
  --bib-paper-text:#332723; --bib-paper-muted:#7b6a62; --bib-paper-accent:#7c3f52; --bib-paper-accent-bg:#f6e8ed;
  --bib-paper-warm:#9b6624; --bib-paper-warm-bg:#faf0df; --bib-paper-terracotta:#b9782f;
  --bib-paper-ok:#4e7254; --bib-paper-ok-bg:#e9f1e8;
  --bib-paper-fiber:rgba(130,92,60,.02); --bib-paper-shadow:0 1px 2px rgba(80,52,36,.05), 0 4px 12px rgba(80,52,36,.035); --bib-paper-shadow-hover:0 2px 4px rgba(80,52,36,.07), 0 8px 20px rgba(80,52,36,.06);
  --dsw-alias-bg-base:#f7f1ea;
  --dsw-alias-bg-layer-1:#fffaf4;
  --dsw-alias-bg-layer-2:#f0e6da;
  --dsw-alias-bg-tertiary:#e3d5c4;
  --dsw-alias-bg-mask-1:rgba(50,36,32,.42);
  --dsw-alias-border-l1:#e3d5c4;
  --dsw-alias-border-l2:#d3c0aa;
  --dsw-alias-border-l3:#bfa88f;
  --dsw-alias-label-primary:#332723;
  --dsw-alias-label-secondary:#7b6a62;
  --dsw-alias-label-tertiary:#9c8b82;
  --dsw-alias-label-primary-inverted:#fffaf4;
  --dsw-alias-state-business-primary:#7c3f52;
  --dsw-alias-state-success-primary:#4e7254;
  --dsw-alias-state-warning-primary:#9b6624;
  --dsw-alias-state-warning-surface:#faf0df;
  --dsw-alias-state-error-primary:#a83d46;
  --dsw-alias-interactive-bg-hover:#f2e7dc;
  --dsw-alias-interactive-bg-active:#f6e8ed;
  --dsw-alias-button-elevated-fill:#fffaf4;
  --dsw-alias-button-primary-fill:#7c3f52;
  --dsw-alias-button-primary-hover:#633044;
  --dsw-alias-brand-primary:#7c3f52;
}
[data-biolit-theme="wujin"] .bib-root, [data-biolit-theme="wujin"] .bib-mask {
  --bib-paper-bg:#15171c; --bib-paper-card:#1d2027; --bib-paper-layer:#252932; --bib-paper-line:#343a46;
  --bib-paper-text:#ece9e2; --bib-paper-muted:#a2a7b2; --bib-paper-accent:#c9a96b; --bib-paper-accent-bg:#2d2a20;
  --bib-paper-warm:#d4916a; --bib-paper-warm-bg:#33261e; --bib-paper-terracotta:#d99a72;
  --bib-paper-ok:#7fb99a; --bib-paper-ok-bg:#1c2f28;
  --bib-paper-fiber:rgba(255,255,255,.014); --bib-paper-shadow:0 1px 2px rgba(0,0,0,.22), 0 4px 12px rgba(0,0,0,.16); --bib-paper-shadow-hover:0 2px 4px rgba(0,0,0,.26), 0 8px 20px rgba(0,0,0,.22);
  --dsw-alias-bg-base:#15171c;
  --dsw-alias-bg-layer-1:#1d2027;
  --dsw-alias-bg-layer-2:#252932;
  --dsw-alias-bg-tertiary:#343a46;
  --dsw-alias-bg-mask-1:rgba(0,0,0,.55);
  --dsw-alias-border-l1:#343a46;
  --dsw-alias-border-l2:#424a59;
  --dsw-alias-border-l3:#535d6e;
  --dsw-alias-label-primary:#ece9e2;
  --dsw-alias-label-secondary:#a2a7b2;
  --dsw-alias-label-tertiary:#7d8593;
  --dsw-alias-label-primary-inverted:#15171c;
  --dsw-alias-state-business-primary:#c9a96b;
  --dsw-alias-state-success-primary:#7fb99a;
  --dsw-alias-state-warning-primary:#d4916a;
  --dsw-alias-state-warning-surface:#33261e;
  --dsw-alias-state-error-primary:#d98484;
  --dsw-alias-interactive-bg-hover:#272c36;
  --dsw-alias-interactive-bg-active:#2d2a20;
  --dsw-alias-button-elevated-fill:#1d2027;
  --dsw-alias-button-primary-fill:#c9a96b;
  --dsw-alias-button-primary-hover:#dcc086;
  --dsw-alias-brand-primary:#c9a96b;
}
@media (prefers-color-scheme: light) {
  [data-biolit-theme="auto"] .bib-root, [data-biolit-theme="auto"] .bib-mask {
  --bib-paper-bg:#f6f4ef; --bib-paper-card:#fffefb; --bib-paper-layer:#f1eee7; --bib-paper-line:#e4dfd5;
  --bib-paper-text:#232a35; --bib-paper-muted:#6e7480; --bib-paper-accent:#3b5b80; --bib-paper-accent-bg:#eaf0f6;
  --bib-paper-warm:#9a5b32; --bib-paper-warm-bg:#fbf1e8; --bib-paper-terracotta:#b4653a;
  --bib-paper-ok:#3d7057; --bib-paper-ok-bg:#e9f3ed;
  --bib-paper-fiber:rgba(116,96,68,.018); --bib-paper-shadow:0 1px 2px rgba(52,43,30,.045), 0 4px 12px rgba(52,43,30,.03); --bib-paper-shadow-hover:0 2px 4px rgba(52,43,30,.06), 0 8px 20px rgba(52,43,30,.055);
  --dsw-alias-bg-base:#f6f4ef;
  --dsw-alias-bg-layer-1:#fffefb;
  --dsw-alias-bg-layer-2:#f1eee7;
  --dsw-alias-bg-tertiary:#e4dfd5;
  --dsw-alias-bg-mask-1:rgba(35,42,53,.42);
  --dsw-alias-border-l1:#e4dfd5;
  --dsw-alias-border-l2:#d9d2c4;
  --dsw-alias-border-l3:#c8bfae;
  --dsw-alias-label-primary:#232a35;
  --dsw-alias-label-secondary:#6e7480;
  --dsw-alias-label-tertiary:#9196a0;
  --dsw-alias-label-primary-inverted:#fffefb;
  --dsw-alias-state-business-primary:#3b5b80;
  --dsw-alias-state-success-primary:#3d7057;
  --dsw-alias-state-warning-primary:#9a5b32;
  --dsw-alias-state-warning-surface:#fbf1e8;
  --dsw-alias-state-error-primary:#b34b4b;
  --dsw-alias-interactive-bg-hover:#f2ede3;
  --dsw-alias-interactive-bg-active:#eaf0f6;
  --dsw-alias-button-elevated-fill:#fffefb;
  --dsw-alias-button-primary-fill:#3b5b80;
  --dsw-alias-button-primary-hover:#314c6b;
  --dsw-alias-brand-primary:#3b5b80;
  }
}
@media (prefers-color-scheme: dark) {
  [data-biolit-theme="auto"] .bib-root, [data-biolit-theme="auto"] .bib-mask {
  --bib-paper-bg:#15171c; --bib-paper-card:#1d2027; --bib-paper-layer:#252932; --bib-paper-line:#343a46;
  --bib-paper-text:#ece9e2; --bib-paper-muted:#a2a7b2; --bib-paper-accent:#c9a96b; --bib-paper-accent-bg:#2d2a20;
  --bib-paper-warm:#d4916a; --bib-paper-warm-bg:#33261e; --bib-paper-terracotta:#d99a72;
  --bib-paper-ok:#7fb99a; --bib-paper-ok-bg:#1c2f28;
  --bib-paper-fiber:rgba(255,255,255,.014); --bib-paper-shadow:0 1px 2px rgba(0,0,0,.22), 0 4px 12px rgba(0,0,0,.16); --bib-paper-shadow-hover:0 2px 4px rgba(0,0,0,.26), 0 8px 20px rgba(0,0,0,.22);
  --dsw-alias-bg-base:#15171c;
  --dsw-alias-bg-layer-1:#1d2027;
  --dsw-alias-bg-layer-2:#252932;
  --dsw-alias-bg-tertiary:#343a46;
  --dsw-alias-bg-mask-1:rgba(0,0,0,.55);
  --dsw-alias-border-l1:#343a46;
  --dsw-alias-border-l2:#424a59;
  --dsw-alias-border-l3:#535d6e;
  --dsw-alias-label-primary:#ece9e2;
  --dsw-alias-label-secondary:#a2a7b2;
  --dsw-alias-label-tertiary:#7d8593;
  --dsw-alias-label-primary-inverted:#15171c;
  --dsw-alias-state-business-primary:#c9a96b;
  --dsw-alias-state-success-primary:#7fb99a;
  --dsw-alias-state-warning-primary:#d4916a;
  --dsw-alias-state-warning-surface:#33261e;
  --dsw-alias-state-error-primary:#d98484;
  --dsw-alias-interactive-bg-hover:#272c36;
  --dsw-alias-interactive-bg-active:#2d2a20;
  --dsw-alias-button-elevated-fill:#1d2027;
  --dsw-alias-button-primary-fill:#c9a96b;
  --dsw-alias-button-primary-hover:#dcc086;
  --dsw-alias-brand-primary:#c9a96b;
  }
}
/* BIOLIT_THEMES_END */
/* 纸面质感：极淡纤维底纹 + 柔和纸页投影，零外部图片 */
.bib-root {
  background-color:var(--bib-paper-bg);
  background-image:repeating-linear-gradient(0deg,var(--bib-paper-fiber) 0 1px,transparent 1px 4px);
}
.bib-head::before { background:linear-gradient(90deg,var(--bib-paper-accent) 0%,var(--bib-paper-accent) 28%,var(--bib-paper-terracotta) 62%,transparent 100%); }
.bib-head { background:var(--bib-paper-card); }
.bib-folder-bar, .bib-search-bar, .bib-tree { background:var(--bib-paper-layer); }
.bib-card, .bib-domain-card, .bib-project-card, .bib-dialog { box-shadow:var(--bib-paper-shadow); }
.bib-card:hover, .bib-domain-card:hover, .bib-project-card:hover { box-shadow:var(--bib-paper-shadow-hover); }
.bib-card::before { background:var(--bib-paper-terracotta); opacity:.55; }
.bib-card.state-inbox::before { background:var(--bib-paper-terracotta); }
.bib-card.state-done::before { background:var(--bib-paper-ok); }
.bib-chip-dot.inbox { background:var(--bib-paper-terracotta); }
.bib-chip-dot.high { background:var(--bib-paper-terracotta); }
.bib-chip-dot.projects { background:var(--bib-paper-warm); }
.bib-btn.primary { color:var(--dsw-alias-label-primary-inverted); }
/* 设置弹窗 · 主题选择器（可折叠挑选） */
.bib-theme-picker { margin-top:4px; }
.bib-theme-trigger { display:flex; align-items:center; gap:10px; width:100%; text-align:left; padding:9px 12px; border-radius:var(--bib-r-md); border:1px solid var(--dsw-alias-border-l2); background:var(--dsw-alias-bg-layer-1); color:var(--dsw-alias-label-primary); cursor:pointer; font-family:inherit; transition:border-color .16s ease,box-shadow .16s ease; }
.bib-theme-trigger:hover, .bib-theme-picker.open .bib-theme-trigger { border-color:var(--dsw-alias-state-business-primary); box-shadow:0 0 0 2px var(--bib-paper-accent-bg); }
.bib-theme-toggle { margin-left:auto; font-size:11px; color:var(--dsw-alias-label-secondary); letter-spacing:.04em; flex:none; }
.bib-theme-picker.open .bib-theme-toggle { color:var(--dsw-alias-state-business-primary); }
.bib-theme-grid { display:grid; grid-template-columns:repeat(2,minmax(0,1fr)); gap:8px; margin-top:8px; padding:10px; border:1px solid var(--dsw-alias-border-l2); border-radius:var(--bib-r-md); background:var(--dsw-alias-bg-layer-1); box-shadow:var(--bib-paper-shadow-hover); }
.bib-theme-card { display:flex; align-items:center; gap:10px; text-align:left; padding:8px 10px; border-radius:var(--bib-r-md); border:1px solid var(--dsw-alias-border-l2); background:var(--dsw-alias-bg-layer-2); color:var(--dsw-alias-label-primary); cursor:pointer; font-family:inherit; transition:border-color .16s ease,box-shadow .16s ease,transform .16s ease; }
.bib-theme-card:hover { border-color:var(--dsw-alias-state-business-primary); transform:translateY(-1px); box-shadow:var(--bib-paper-shadow-hover); }
.bib-theme-card.active { border-color:var(--dsw-alias-state-business-primary); box-shadow:0 0 0 2px var(--bib-paper-accent-bg); }
.bib-theme-swatches { display:flex; flex:none; align-items:center; overflow:hidden; border-radius:999px; border:1px solid var(--dsw-alias-border-l2); }
.bib-theme-swatch { width:14px; height:26px; }
.bib-theme-meta { display:flex; flex-direction:column; gap:2px; min-width:0; }
.bib-theme-name { font-size:13px; font-weight:var(--bib-w-strong); letter-spacing:.06em; }
.bib-theme-sub { font-size:11px; color:var(--dsw-alias-label-secondary); overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.bib-theme-mark { margin-left:auto; font-size:11px; font-weight:var(--bib-w-strong); color:var(--dsw-alias-state-business-primary); flex:none; }
@media (prefers-reduced-motion: reduce) {
  .bib-root * { transition:none !important; animation:none !important; }
}
/* beta.12: 主界面排版重排 —— 分区清晰、留白舒展，功能零删减 */
.bib-head { padding:14px 24px; gap:14px; flex-wrap:wrap; align-items:center; }
.bib-brand { gap:10px; }
.bib-brand-badge { width:34px; height:34px; border-radius:10px; background:var(--bib-paper-accent-bg); border-color:var(--bib-paper-accent); box-shadow:var(--bib-paper-shadow); }
.bib-brand-text { display:flex; flex-direction:column; gap:1px; }
.bib-brand-sub { font-size:11px; color:var(--bib-paper-muted); letter-spacing:.02em; }
.bib-title-btn { padding:0 4px; margin-right:0; }
.bib-head-actions { display:flex; align-items:center; gap:8px; flex-wrap:wrap; justify-content:flex-end; }
.bib-head-group { display:inline-flex; align-items:center; gap:6px; padding-left:10px; border-left:1px solid var(--bib-paper-line); }
.bib-head-group:first-child { padding-left:0; border-left:0; }
.bib-head .bib-btn { border-radius:8px; padding:7px 12px; background:var(--bib-paper-card); border-color:var(--bib-paper-line); box-shadow:var(--bib-paper-shadow); font-size:12px; white-space:nowrap; }
.bib-head .bib-btn:hover { border-color:var(--bib-paper-accent); color:var(--bib-paper-accent); box-shadow:var(--bib-paper-shadow-hover); }
.bib-head .bib-btn.primary { background:var(--bib-paper-accent); color:var(--dsw-alias-label-primary-inverted); border-color:transparent; box-shadow:var(--bib-paper-shadow-hover); }
.bib-head .bib-btn.primary:hover { background:var(--dsw-alias-button-primary-hover); color:var(--dsw-alias-label-primary-inverted); }
.bib-head .bib-btn.bib-btn-collab { border-color:var(--bib-paper-accent); color:var(--bib-paper-accent); background:var(--bib-paper-accent-bg); }
.bib-head .bib-btn.bib-btn-collab:hover { background:var(--bib-paper-card); }
.bib-folder-bar { padding:8px 24px; gap:10px; background:var(--bib-paper-layer); }
.bib-folder-path { max-width:60vw; padding:4px 12px; border-color:var(--bib-paper-line); }
.bib-search-bar { padding:11px 24px; gap:10px; background:var(--bib-paper-card); }
.bib-search-input, .bib-search-select { height:34px; border-radius:8px; border-color:var(--bib-paper-line); }
.bib-search-input { font-size:13px; }
.bib-search-icon { left:11px; }
.bib-search-bar .bib-btn.small { height:34px; padding:0 12px; border-radius:8px; }
.bib-body { align-items:stretch; }
.bib-tree { width:344px; min-width:280px; max-width:440px; padding:14px 12px 28px; background:var(--bib-paper-layer); border-right:1px solid var(--bib-paper-line); }
.bib-tree-section { border:1px solid var(--bib-paper-line); border-radius:11px; padding:8px; margin-bottom:12px; background:var(--bib-paper-card); box-shadow:var(--bib-paper-shadow); }
.bib-tree-section:last-child { margin-bottom:0; }
.bib-tree-section-title { display:flex; align-items:center; gap:7px; font-size:11px; font-weight:600; letter-spacing:.06em; color:var(--bib-paper-muted); padding:4px 8px 8px; }
.bib-tree-section-title::after { content:''; flex:1; height:1px; background:var(--bib-paper-line); }
.bib-row.nav-row { padding:7px 9px; border-radius:8px; margin-bottom:2px; border:1px solid transparent; gap:9px; }
.bib-row.nav-row:hover { background:var(--bib-paper-layer); }
.bib-row.nav-row.active { background:var(--bib-paper-accent-bg); border-color:var(--bib-paper-accent); color:var(--bib-paper-accent); }
.bib-nav-icon { width:22px; height:22px; flex:none; border-radius:6px; display:inline-flex; align-items:center; justify-content:center; font-size:11px; background:var(--bib-paper-layer); color:var(--bib-paper-muted); }
.bib-row.nav-row.active .bib-nav-icon { background:var(--bib-paper-card); color:var(--bib-paper-accent); }
/* beta.13: 语义唯一图标集，统一线性风格与对齐 */
.bib-menu-icon { display:block; flex:none; }
.bib-btn-icon { display:inline-flex; align-items:center; justify-content:center; vertical-align:-3px; margin-right:5px; flex:none; }
.bib-head .bib-btn, .bib-project-bar .bib-btn, .bib-project-card .bib-actions .bib-btn, .bib-actions .bib-btn { display:inline-flex; align-items:center; justify-content:center; gap:0; }
.bib-project-title .bib-btn-icon { margin-right:4px; }
.bib-count { font-variant-numeric:tabular-nums; background:var(--bib-paper-layer); border:1px solid var(--bib-paper-line); padding:1px 8px; }
.bib-row.nav-row.active .bib-count { background:var(--bib-paper-card); border-color:var(--bib-paper-accent); color:var(--bib-paper-accent); }
.bib-tree .bib-row.tree-node { padding:5px 8px; border-radius:6px; }
.bib-tree .bib-row.tree-node.active { background:var(--bib-paper-accent-bg); color:var(--bib-paper-accent); }
.bib-tree .bib-row.tree-node.active::before { background:var(--bib-paper-accent); }
.bib-tree-sep { margin:0; padding:6px 8px 4px; border:0; }
.bib-tree-sep.simple { padding-top:6px; }
.bib-tree-sep::after { display:none; }
.bib-main { padding:24px 30px 48px; }
.bib-main-head { justify-content:space-between; align-items:center; padding:0 0 14px; margin-bottom:18px; border-bottom:1px solid var(--bib-paper-line); }
.bib-main-title { font-size:18px; font-weight:var(--bib-w-strong); }
.bib-main-title::before { width:4px; height:17px; background:var(--bib-paper-accent); }
.bib-main-sub { font-size:12px; color:var(--bib-paper-muted); background:var(--bib-paper-card); border:1px solid var(--bib-paper-line); border-radius:999px; padding:3px 11px; }
.bib-project-bar { padding:12px 14px; background:var(--bib-paper-card); border:1px solid var(--bib-paper-line); border-radius:10px; box-shadow:var(--bib-paper-shadow); margin-bottom:14px; }
.bib-project-bar .bib-btn.small { height:30px; padding:0 11px; border-radius:7px; }
.bib-card { padding:16px 18px; border-radius:11px; border-color:var(--bib-paper-line); box-shadow:var(--bib-paper-shadow); }
.bib-actions { gap:6px; padding-top:10px; border-top:1px solid var(--bib-paper-line); }
.bib-actions .bib-btn.small { border-radius:7px; padding:4px 10px; }
@media (max-width:1180px) {
  .bib-head-actions { gap:6px; }
  .bib-head .bib-btn { padding:6px 10px; font-size:11px; }
}
@media (max-width:900px) {
  .bib-head-actions { justify-content:flex-start; }
  .bib-head-group { padding-left:0; border-left:0; }
  .bib-tree { width:280px; min-width:220px; }
  .bib-main { padding:18px 18px 40px; }
}
/* beta.12: 协作评论点赞与子评论折叠 */
.bib-comment-actions { align-items:center; flex-wrap:wrap; }
.bib-like-btn { display:inline-flex; align-items:center; gap:4px; border-radius:999px !important; padding:3px 10px !important; font-variant-numeric:tabular-nums; }
.bib-like-btn.on { border-color:var(--bib-paper-terracotta) !important; color:var(--bib-paper-warm) !important; background:var(--bib-paper-warm-bg) !important; font-weight:600; }
.bib-comment-fold { margin-left:auto; border:0; background:transparent; color:var(--dsw-alias-state-business-primary); cursor:pointer; font-size:11px; font-family:inherit; padding:3px 6px; border-radius:5px; }
.bib-comment-fold:hover { background:var(--dsw-alias-interactive-bg-active); }
.bib-comment-children { margin:10px 0 4px 18px; padding-left:12px; border-left:2px solid var(--bib-paper-line); }
.bib-comment-children .bib-comment-item { margin-bottom:8px; border-bottom:0; background:var(--bib-paper-layer); border-radius:8px; padding:8px 10px; }
.bib-comment-children .bib-comment-item:last-child { margin-bottom:0; }
.bib-comment-children .bib-comment-item.reply { margin-left:0; border-left:0; }
.bib-comment-children .bib-comment-children { margin-left:10px; }
`

    // 主题清单与 themes.js 保持一致；选择后写入 settings.json，精读台同步生效
    const THEME_KEY = 'biolit.theme'
    const THEME_LIST = [
      { id: 'auto', name: '随系统', subtitle: '昼素宣 · 夜乌金', swatches: ['#f6f4ef', '#3b5b80', '#15171c', '#c9a96b'] },
      { id: 'dailan', name: '黛册', subtitle: '雾蓝 · 黛青铜锈', swatches: ['#f0f2f6', '#fafbfe', '#34547e', '#b96b42'] },
      { id: 'xuanzhi', name: '素宣', subtitle: '澄纸 · 靛蓝暖陶', swatches: ['#f6f4ef', '#fffefb', '#3b5b80', '#b4653a'] },
      { id: 'songyan', name: '松烟', subtitle: '冷笺 · 松墨朱砂', swatches: ['#f1f2ee', '#fafbf8', '#2f5d4e', '#b54e3b'] },
      { id: 'qingci', name: '影青', subtitle: '青瓷 · 天青赭石', swatches: ['#f0f4f3', '#fbfdfc', '#2b6f78', '#bf7a35'] },
      { id: 'jiangtan', name: '绛檀', subtitle: '绢本 · 绛紫鎏金', swatches: ['#f7f1ea', '#fffaf4', '#7c3f52', '#b9782f'] },
      { id: 'wujin', name: '乌金', subtitle: '夜卷 · 乌墨淡金', swatches: ['#15171c', '#1d2027', '#c9a96b', '#d4916a'] },
    ]
    const THEME_IDS = new Set(THEME_LIST.map((x) => x.id))
    function applyTheme(id) {
      const next = THEME_IDS.has(id) ? id : 'dailan'
      try {
        document.documentElement.setAttribute('data-biolit-theme', next)
        if (window.localStorage) window.localStorage.setItem(THEME_KEY, next)
      } catch { /* ignore */ }
      return next
    }

    function BioLitIcon() {
      return h('svg', { viewBox: '0 0 48 48', width: 18, height: 18, fill: 'none', 'aria-hidden': 'true' },
        h('rect', { x: 7, y: 8, width: 34, height: 32, rx: 5, stroke: 'currentColor', 'stroke-width': 3 }),
        h('path', { d: 'M15 8v32', stroke: 'currentColor', 'stroke-width': 3 }),
        h('path', { d: 'M21 17h13M21 24h13M21 31h9', stroke: 'currentColor', 'stroke-width': 2.6, 'stroke-linecap': 'round' })
      )
    }

    // 主菜单装饰：全部内联 SVG，随主题色变化，不请求任何外部资源
    function BioLitBadge() {
      return h('svg', { viewBox: '0 0 24 24', width: 17, height: 17, fill: 'none', 'aria-hidden': 'true' },
        h('path', { d: 'M5 3.5h9l5 5V20a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V4.5a1 1 0 0 1 1-1z', stroke: 'currentColor', 'stroke-width': 1.6, 'stroke-linejoin': 'round' }),
        h('path', { d: 'M14 3.5V9h5', stroke: 'currentColor', 'stroke-width': 1.6, 'stroke-linejoin': 'round' }),
        h('path', { d: 'M7.5 13h9M7.5 16.5h6', stroke: 'currentColor', 'stroke-width': 1.5, 'stroke-linecap': 'round' })
      )
    }

    function SearchIcon() {
      return h('svg', { viewBox: '0 0 16 16', width: 13, height: 13, fill: 'none', 'aria-hidden': 'true' },
        h('circle', { cx: 7, cy: 7, r: 4.5, stroke: 'currentColor', 'stroke-width': 1.5 }),
        h('path', { d: 'M10.5 10.5L14 14', stroke: 'currentColor', 'stroke-width': 1.5, 'stroke-linecap': 'round' })
      )
    }

    // beta.13: 主菜单语义唯一图标集（内联 SVG，随主题色变化，不请求外部资源）
    // 每个图标只对应一种语义，避免不同功能复用同一符号造成视觉重复
    const MENU_ICON_PATHS = {
      settings: [
        ['path', 'M8.6 2.5h2.8l.4 1.7 1.4.6 1.5-.9 2 2-.9 1.5.6 1.4 1.7.4v2.8l-1.7.4-.6 1.4.9 1.5-2 2-1.5-.9-1.4.6-.4 1.7H8.6l-.4-1.7-1.4-.6-1.5.9-2-2 .9-1.5-.6-1.4-1.7-.4V8.6l1.7-.4.6-1.4-.9-1.5 2-2 1.5.9 1.4-.6z'],
        ['circle', null, { cx: 10, cy: 10, r: 2.8 }],
      ],
      feedback: [
        ['path', 'M3 4.5h14a1 1 0 0 1 1 1v8a1 1 0 0 1-1 1H8l-4 3v-3H3a1 1 0 0 1-1-1v-8a1 1 0 0 1 1-1z'],
        ['path', 'M6 8.5h8M6 11h5'],
      ],
      refresh: [
        ['path', 'M16.6 10a6.6 6.6 0 1 1-1.9-4.7'],
        ['path', 'M16.6 3.4v3.6H13'],
      ],
      collab: [
        ['circle', null, { cx: 7.4, cy: 7.2, r: 2.5 }],
        ['path', 'M2.6 16.4c0-2.5 2.1-4.2 4.8-4.2s4.8 1.7 4.8 4.2'],
        ['path', 'M13.4 5.2a2.3 2.3 0 0 1 0 4.3'],
        ['path', 'M14 12.5c2.1.3 3.4 1.7 3.4 3.9'],
      ],
      folderPlus: [
        ['path', 'M2.5 5.5a1 1 0 0 1 1-1h4l1.5 1.8h7.5a1 1 0 0 1 1 1v7.2a1 1 0 0 1-1 1h-13a1 1 0 0 1-1-1z'],
        ['path', 'M10 10v4M8 12h4'],
      ],
      tagPlus: [
        ['path', 'M3 4h6.5l7.5 7.5-6.5 6.5L3 10.5z'],
        ['circle', null, { cx: 5.8, cy: 6.8, r: 0.9 }],
        ['path', 'M11 8v3M9.5 9.5h3'],
      ],
      sparkle: [
        ['path', 'M9.6 2.4l1.4 4.3 4.3 1.4-4.3 1.4-1.4 4.3-1.4-4.3-4.3-1.4 4.3-1.4z'],
        ['path', 'M15.2 13l.5 1.3 1.3.5-1.3.5-.5 1.3-.5-1.3-1.3-.5 1.3-.5z'],
      ],
      upload: [
        ['path', 'M3 13.5v2a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-2'],
        ['path', 'M10 12.5V3.5M6.5 7L10 3.5 13.5 7'],
      ],
      all: [
        ['path', 'M6 3h7l3 3v9a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1z'],
        ['path', 'M13 3v3h3'],
        ['path', 'M3 6.5v10a1 1 0 0 0 1 1h8'],
      ],
      library: [
        ['path', 'M3 4.5h5.5v11H3zM11.5 4.5H17v11h-5.5z'],
        ['path', 'M2 17h16'],
      ],
      inbox: [
        ['path', 'M2.5 10.8h4l1.2 2.2h4.6l1.2-2.2h4'],
        ['path', 'M2.5 10.8l1.7-6.3h11.6l1.7 6.3v4.7a1 1 0 0 1-1 1h-13a1 1 0 0 1-1-1z'],
      ],
      reading: [
        ['circle', null, { cx: 10, cy: 10, r: 6.8 }],
        ['path', 'M10 6v4.3l2.8 1.7'],
      ],
      star: [
        ['path', 'M10 2.8l2.2 4.5 5 .7-3.6 3.5.9 5-4.5-2.4-4.5 2.4.9-5L2.8 8l5-.7z'],
      ],
      nodes: [
        ['path', 'M3.5 4v12M3.5 7h4.5M3.5 13h4.5'],
        ['rect', null, { x: 9, y: 5.3, width: 7.5, height: 3.4, rx: 1 }],
        ['rect', null, { x: 9, y: 11.3, width: 7.5, height: 3.4, rx: 1 }],
      ],
      folder: [
        ['path', 'M2.5 5.5a1 1 0 0 1 1-1h4l1.5 1.8h7.5a1 1 0 0 1 1 1v7.2a1 1 0 0 1-1 1h-13a1 1 0 0 1-1-1z'],
      ],
      folderStack: [
        ['path', 'M2.5 4.5h6l1.3 1.5h6.2a1 1 0 0 1 1 1v7.5H2.5z'],
        ['path', 'M4.5 15.5h12.5a1 1 0 0 0 1-1V7.5'],
      ],
      bookOpen: [
        ['path', 'M10 5.5c-1.8-1.4-4.2-1.6-7-.8v10.2c2.8-.8 5.2-.6 7 .8 1.8-1.4 4.2-1.6 7-.8V4.7c-2.8-.8-5.2-.6-7 .8z'],
        ['path', 'M10 5.5v10'],
      ],
      comment: [
        ['path', 'M3.5 4.5h13a1 1 0 0 1 1 1v7a1 1 0 0 1-1 1H8l-4 3v-3h-.5a1 1 0 0 1-1-1v-7a1 1 0 0 1 1-1z'],
      ],
      plus: [
        ['path', 'M10 4v12M4 10h12'],
      ],
    }
    function MenuIcon(name) {
      const paths = MENU_ICON_PATHS[name] || MENU_ICON_PATHS.folder
      return h('svg', { viewBox: '0 0 20 20', width: 14, height: 14, fill: 'none', 'aria-hidden': 'true', className: 'bib-menu-icon' },
        paths.map(([tag, d, extra], i) => h(tag, {
          key: i,
          ...(d ? { d } : {}),
          ...(extra || {}),
          stroke: 'currentColor',
          'stroke-width': 1.5,
          'stroke-linecap': 'round',
          'stroke-linejoin': 'round',
        }))
      )
    }
    function BtnIcon(name) {
      return h('span', { className: 'bib-btn-icon', 'aria-hidden': 'true' }, MenuIcon(name))
    }

    function EmptyStateArt() {
      return h('svg', { className: 'bib-empty-art', viewBox: '0 0 64 64', fill: 'none', 'aria-hidden': 'true' },
        h('rect', { x: 12, y: 20, width: 34, height: 36, rx: 4, stroke: 'currentColor', 'stroke-width': 1.6, 'stroke-dasharray': '3 3' }),
        h('path', { d: 'M18 14h34a4 4 0 0 1 4 4v34', stroke: 'currentColor', 'stroke-width': 1.6, 'stroke-linecap': 'round' }),
        h('path', { d: 'M20 30h18M20 36h18M20 42h11', stroke: 'currentColor', 'stroke-width': 1.5, 'stroke-linecap': 'round' })
      )
    }

    function renderSnippet(text) {
      const parts = String(text || '').split(/(\[\[.*?\]\])/g)
      return parts.map((seg, i) => /^\[\[.*\]\]$/.test(seg)
        ? h('mark', { key: i }, seg.slice(2, -2))
        : seg)
    }

    const WORTH_OPTIONS = [
      { value: 'high', label: '高价值', hint: '高价值：建议优先安排精读' },
      { value: 'medium', label: '中', hint: '中价值：建议选读或按需查阅' },
      { value: 'low', label: '低优先', hint: '低优先：可先略过，需要时再读' },
    ]
    const WORTH_LABELS = { high: '高价值', medium: '中价值', low: '低优先' }

    function PaperCard({ paper, onClassify, onAiClassify, onOpen, onNote, onLocate, onRead, onCite, onDelete,
      onToggleReading, inReading, onReadingStatus, onProjects, onRemoveProject, onWorthChange,
      onComments, commentCount, t }) {
      const [worthOpen, setWorthOpen] = useState(false)
      const meta = []
      if (paper.authors) meta.push(paper.authors)
      if (paper.year) meta.push(String(paper.year))
      if (paper.venue) meta.push(paper.venue)
      if (paper.doi) meta.push('DOI: ' + paper.doi)
      if (paper.page_count) meta.push(paper.page_count + 'p')
      const locate = () => {
        if (paper.primary_category && onLocate) onLocate(paper.primary_category)
      }
      const stop = (fn) => (e) => {
        if (e && e.stopPropagation) e.stopPropagation()
        fn()
      }
      const cardState = paper.status === 'inbox' ? ' state-inbox'
        : inReading ? ' state-reading'
        : paper.reading_status === 'close_reading' ? ' state-done' : ''
      return h('div', {
        className: 'bib-card' + (paper.primary_category ? ' locatable' : '') + cardState,
        title: paper.primary_category ? t('locateInTree') : undefined,
        onClick: locate,
      },
        h('div', { className: 'bib-card-title' }, paper.title || paper.uid),
        h('div', { className: 'bib-worth-line' },
          h('span', { className: 'bib-worth-wrap' },
            h('button', {
              type: 'button',
              className: 'bib-worth-badge ' + (paper.summary_worth || 'medium') + (paper.summary_worth_manual ? ' manual' : ''),
              title: (WORTH_OPTIONS.find((o) => o.value === (paper.summary_worth || 'medium')) || WORTH_OPTIONS[1]).hint
                + (!paper.summary_worth
                  ? '（默认评级，生成 AI 速读卡后自动更新）'
                  : paper.summary_worth_manual
                    ? '（人工设定' + (paper.summary_ai_worth ? '，AI 原评级：' + (WORTH_LABELS[paper.summary_ai_worth] || paper.summary_ai_worth) : '') + '）'
                    : '（AI 速读卡判断）')
                + '\n点击可手动切换高价值 / 中 / 低优先，或恢复 AI 评级',
              onClick: stop(() => setWorthOpen((v) => !v)),
            }, paper.summary_worth === 'high' ? '高价值' : paper.summary_worth === 'low' ? '低优先' : '中'),
            worthOpen ? h('span', { className: 'bib-worth-picker' },
              WORTH_OPTIONS.map((o) => h('button', {
                key: o.value, type: 'button', title: o.hint,
                className: 'bib-worth-opt' + ((paper.summary_worth || 'medium') === o.value ? ' on' : ''),
                onClick: stop(() => { setWorthOpen(false); if (onWorthChange) onWorthChange(paper, o.value) }),
              }, o.label)),
              paper.summary_worth_manual ? h('button', {
                type: 'button', className: 'bib-worth-reset',
                title: '清除人工设定，恢复 AI 速读卡评级',
                onClick: stop(() => { setWorthOpen(false); if (onWorthChange) onWorthChange(paper, null) }),
              }, '恢复 AI') : null
            ) : null
          ),
          !worthOpen && paper.summary_verdict ? h('span', {
            className: 'bib-worth-verdict', title: paper.summary_verdict,
          }, paper.summary_verdict) : null
        ),
        h('div', { className: 'bib-card-meta' },
          meta.join('  ·  '),
          paper.primary_category ? h('span', null,
            meta.length ? '  ·  ' : '',
            h('button', {
              type: 'button', className: 'bib-cat-link', title: t('locateInTree'),
              onClick: stop(locate),
            }, paper.primary_category)
          ) : null
        ),
        paper.snippet ? h('div', { className: 'bib-snippet' }, renderSnippet(paper.snippet)) : null,
        paper.match_pages && paper.match_pages.length
          ? h('div', { className: 'bib-hit-pages' },
              h('span', { className: 'bib-gloss-meta' }, '命中页码：'),
              paper.match_pages.map((pg) => h('button', {
                key: pg, type: 'button', className: 'bib-page-chip',
                onClick: stop(() => onRead(paper, pg)),
              }, 'p.' + pg)))
          : null,
        paper.tags && paper.tags.length
          ? h('div', { className: 'bib-card-tags' }, paper.tags.map((tag, i) => h('span', { key: i, className: 'bib-tag' }, tag)))
          : null,
        h('div', { className: 'bib-actions' },
          h('button', { className: 'bib-btn small bib-read-btn', onClick: stop(() => onRead(paper)) }, BtnIcon('bookOpen'), t('readDesk')),
          onToggleReading ? h('button', {
            className: 'bib-btn small' + (inReading ? ' bib-on' : ''),
            title: inReading ? t('readingRemoveTitle') : t('readingAddTitle'),
            onClick: stop(() => onToggleReading(paper)),
          }, inReading ? t('readingAdded') : t('readingAdd')) : null,
          onReadingStatus && inReading ? h('select', {
            className: 'bib-mini-select', value: paper.reading_status === 'close_reading' ? 'close_reading' : 'skimming',
            title: t('viewReading'),
            onClick: (e) => e.stopPropagation(),
            onChange: (e) => onReadingStatus(paper, e.target.value),
          },
            h('option', { value: 'skimming' }, t('readingSkim')),
            h('option', { value: 'close_reading' }, t('readingClose'))
          ) : null,
          onProjects ? h('button', {
            className: 'bib-btn small', title: t('projectPickTitle'),
            onClick: stop(() => onProjects(paper)),
          }, t('projectAdd')) : null,
          onRemoveProject ? h('button', {
            className: 'bib-btn small', title: t('projectRemove'),
            onClick: stop(() => onRemoveProject(paper)),
          }, t('projectRemove')) : null,
          h('span', { className: 'bib-actions-sep', 'aria-hidden': 'true' }),
          h('button', { className: 'bib-btn small', onClick: stop(() => onOpen(paper)) }, t('openPdf')),
          h('button', { className: 'bib-btn small', onClick: stop(() => onNote(paper)) }, t('note')),
          h('button', { className: 'bib-btn small', onClick: stop(() => onCite(paper)) }, t('cite')),
          onComments ? h('button', {
            className: 'bib-btn small', title: '协作评论（与你的个人批注、固定翻译相互独立）',
            onClick: stop(() => onComments(paper)),
          }, BtnIcon('comment'), '评论' + (commentCount ? ' (' + commentCount + ')' : '')) : null,
          h('span', { className: 'bib-actions-sep', 'aria-hidden': 'true' }),
          h('button', { className: 'bib-btn small', onClick: stop(() => onAiClassify(paper)) }, BtnIcon('sparkle'), t('aiClassify')),
          h('button', {
            className: 'bib-btn small' + (paper.status === 'inbox' ? ' primary' : ''),
            onClick: stop(() => onClassify(paper)),
          }, t('classify')),
          onDelete ? h('button', {
            className: 'bib-btn small bib-danger', title: t('paperDeleteTitle'),
            onClick: stop(() => onDelete(paper)),
          }, t('paperDelete')) : null
        )
      )
    }

    function UploadDialog({ onClose, onDone, t }) {
      const [files, setFiles] = useState([])
      const [auto, setAuto] = useState(true)
      const [busy, setBusy] = useState(false)
      const [err, setErr] = useState('')
      const [job, setJob] = useState(null)
      const [polling, setPolling] = useState(false)
      const [cancelRequested, setCancelRequested] = useState(false)
      const [uploadedCount, setUploadedCount] = useState(0)
      const [chunkTotal, setChunkTotal] = useState(0)
      const inputRef = useRef(null)
      const jobIdRef = useRef('')
      const finishedRef = useRef(false)
      const onDoneRef = useRef(onDone)
      const tRef = useRef(t)
      onDoneRef.current = onDone
      tRef.current = t
      const pick = (list) => {
        const arr = Array.from(list || []).filter((f) => f.name.toLowerCase().endsWith('.pdf'))
        setFiles(arr)
        setErr('')
        setJob(null)
        setBusy(false)
        setPolling(false)
        setCancelRequested(false)
        jobIdRef.current = ''
        finishedRef.current = false
      }
      useEffect(() => {
        if (!polling || !jobIdRef.current) return
        let alive = true
        let timer = null
        const tick = async () => {
          try {
            const j = await rpc('get_job', { id: jobIdRef.current }, 30000)
            if (!alive) return
            setJob(j)
            if (j && ['done', 'failed', 'canceled'].includes(j.phase)) {
              setPolling(false)
              setBusy(false)
              if (!finishedRef.current) {
                finishedRef.current = true
                const tt = tRef.current
                const results = j.results || []
                const ok = results.filter((r) => r.status === 'done').length
                const fail = results.filter((r) => r.status === 'failed').length + (j.errors || []).length
                const unmatched = results.filter((r) => r.status === 'unmatched').length
                const warnings = []
                for (const r of results) if (r.status === 'failed') warnings.push(r.uid + ': ' + (r.error || '归类失败'))
                for (const w of j.warnings || []) warnings.push(w)
                for (const e of j.errors || []) warnings.push(e)
                const msg = j.phase === 'canceled' ? tt('jobCanceled')
                  : j.phase === 'failed' ? tt('jobFailed', { error: (j.errors || []).join('; ') || 'unknown' })
                    : unmatched
                      ? tt('jobDoneUnmatched', { ok, total: j.total || 0, unmatched, fail })
                      : tt('jobDone', { ok, total: j.total || 0, fail })
                onDoneRef.current(msg, warnings.length ? tt('scanErrors', { text: warnings.join('; ') }) : '', true, j.state || null)
              }
              return
            }
            timer = setTimeout(tick, 500)
          } catch (e) {
            if (!alive) return
            setPolling(false)
            setBusy(false)
            setErr(e.message || String(e))
          }
        }
        tick()
        return () => { alive = false; if (timer) clearTimeout(timer) }
      }, [polling])
      const submit = async () => {
        if (!files.length) return
        setBusy(true)
        setErr('')
        setJob(null)
        setCancelRequested(false)
        setUploadedCount(0)
        setChunkTotal(0)
        finishedRef.current = false
        jobIdRef.current = ''
        try {
          // beta.11: upload in ≤48MB chunks instead of one giant request, so
          // the host never holds a hundreds-of-MB base64 body in memory.
          const CHUNK_BYTES = 48 * 1024 * 1024
          const chunks = []
          let cur = []
          let curBytes = 0
          for (const f of files) {
            if (cur.length && curBytes + (f.size || 0) > CHUNK_BYTES) {
              chunks.push(cur)
              cur = []
              curBytes = 0
            }
            cur.push(f)
            curBytes += (f.size || 0)
          }
          if (cur.length) chunks.push(cur)
          setChunkTotal(chunks.length)
          for (let i = 0; i < chunks.length; i++) {
            const payload = []
            for (const f of chunks[i]) {
              payload.push({ name: f.name, data_base64: await readFileBase64(f) })
            }
            await rpc('write_upload_files', { files: payload }, 600000)
            setUploadedCount(i + 1)
          }
          if (auto) {
            const r = await rpc('start_scan_classify', { autoClassify: true }, 180000)
            jobIdRef.current = r.jobId
            setJob({ id: r.jobId, phase: 'scanning', total: 0, processed: 0, results: [] })
            setPolling(true)
          } else {
            const data = await rpc('upload_pdfs', { files: [] }, 600000)
            const warnings = [].concat(data.errors || [], data.scan && data.scan.ok === false ? [String((data.scan.errors || []).join('; ')) || 'scan failed'] : [])
            setBusy(false)
            onDoneRef.current(tRef.current('uploadDone', { n: (data.written || []).length }),
              warnings.length ? tRef.current('scanErrors', { text: warnings.join('; ') }) : '', false, null)
          }
        } catch (e) {
          setErr(e.message || String(e))
          setBusy(false)
        }
      }
      const cancelJob = async () => {
        if (cancelRequested || !jobIdRef.current) return
        setCancelRequested(true)
        try {
          await rpc('cancel_job', { id: jobIdRef.current }, 15000)
        } catch (e) {
          setErr(e.message || String(e))
          setCancelRequested(false)
        }
      }
      const phaseText = (j) => {
        if (!j) return ''
        if (j.phase === 'uploading') return t('uploadingFiles')
        if (j.phase === 'scanning') return t('scanningPdfs')
        if (j.phase === 'classifying') return t('classifyingProgress', { done: j.processed || 0, total: j.total || 0 })
        if (j.phase === 'finalizing') return t('finalizing')
        if (j.phase === 'canceled') return t('jobCanceled')
        if (j.phase === 'failed') return t('jobFailed', { error: (j.errors || []).join('; ') || 'unknown' })
        if (j.phase === 'done') {
          const results = j.results || []
          const ok = results.filter((r) => r.status === 'done').length
          const fail = results.filter((r) => r.status === 'failed').length + (j.errors || []).length
          const unmatched = results.filter((r) => r.status === 'unmatched').length
          return unmatched
            ? t('jobDoneUnmatched', { ok, total: j.total || 0, unmatched, fail })
            : t('jobDone', { ok, total: j.total || 0, fail })
        }
        return ''
      }
      const pct = job && job.phase === 'classifying' && job.total > 0
        ? Math.round((job.processed || 0) * 100 / job.total) : (job && ['uploading', 'scanning', 'finalizing'].includes(job.phase) ? 100 : 0)
      const results = job && Array.isArray(job.results) ? job.results : []
      return h('div', { className: 'bib-mask', onClick: (e) => { if (e.target === e.currentTarget && !busy) onClose() } },
        h('div', { className: 'bib-dialog', onClick: (e) => e.stopPropagation() },
          h('h3', null, t('uploadTitle')),
          h('p', { className: 'bib-hint' }, t('uploadHint')),
          h('label', { className: 'bib-check' },
            h('input', { type: 'checkbox', checked: auto, disabled: busy, onChange: (e) => setAuto(e.target.checked) }),
            h('span', null, h('strong', null, t('autoClassify')), h('br'), t('autoClassifyHint'))
          ),
          h('div', { className: 'bib-drop', onClick: () => { if (!busy && inputRef.current) inputRef.current.click() },
            onDragOver: (e) => e.preventDefault(),
            onDrop: (e) => { e.preventDefault(); if (!busy) pick(e.dataTransfer && e.dataTransfer.files) } },
            '点击选择或拖入 PDF 文件',
            h('input', { ref: inputRef, type: 'file', accept: 'application/pdf,.pdf', multiple: true,
              style: { display: 'none' }, onChange: (e) => pick(e.target.files) })
          ),
          files.length ? h('ul', { className: 'bib-filelist' }, files.map((f, i) => h('li', { key: i }, f.name))) : null,
          busy && !job ? h('div', { className: 'bib-ai-box' },
            h('span', { className: 'bib-spin' }),
            t('uploadingFiles') + (chunkTotal > 1 ? ' ' + uploadedCount + '/' + chunkTotal : '')) : null,
          job ? h('div', { className: 'bib-result' },
            h('div', { style: { fontWeight: 600 } }, phaseText(job)),
            (job.phase === 'classifying' && job.total > 0) ? h('div', { style: { height: 6, background: 'var(--dsw-alias-bg-tertiary, #e5e7eb)', borderRadius: 3, overflow: 'hidden', margin: '6px 0' } },
              h('div', { style: { width: pct + '%', height: '100%', background: 'var(--dsw-alias-brand-primary, #2563eb)', transition: 'width 0.2s' } })
            ) : null,
            results.length ? results.map((r, i) => {
              const sym = r.status === 'done' ? '✓' : r.status === 'failed' ? '✗' : r.status === 'unmatched' ? '○' : r.status === 'skipped' ? '–' : '…'
              const label = r.status === 'done'
                ? (r.title || r.uid) + ' → ' + (r.primary || '') + '  [' + (r.folder || '') + ']'
                : r.status === 'failed' ? r.uid + ': ' + (r.error || '归类失败')
                  : r.status === 'unmatched' ? (r.title || r.uid) + '：' + t('jobUnmatchedHint')
                  : r.status === 'skipped' ? r.uid + (r.error ? ': ' + r.error : '')
                    : (r.title || r.uid)
              return h('div', { key: r.uid || i, style: { color: r.status === 'failed' ? '#b91c1c' : undefined } }, sym + ' ' + label)
            }) : null
          ) : null,
          err ? h('p', { className: 'bib-msg error' }, err) : null,
          h('div', { className: 'bib-dialog-foot' },
            busy && auto ? h('button', { className: 'bib-btn bib-danger', disabled: cancelRequested, onClick: cancelJob },
              cancelRequested ? t('canceling') : t('cancelClassification')) : null,
            h('button', { className: 'bib-btn', disabled: busy, onClick: onClose }, (job && ['done', 'failed', 'canceled'].includes(job.phase)) ? t('close') : t('cancel')),
            h('button', { className: 'bib-btn primary', disabled: busy || !files.length, onClick: submit },
              busy ? t('uploading') : t('uploadStart'))
          )
        )
      )
    }

    function FolderDialog({ folderInfo, onClose, onDone, t }) {
      const [path, setPath] = useState((folderInfo && folderInfo.dataDir) || '')
      const [busy, setBusy] = useState(false)
      const [err, setErr] = useState('')
      const submit = async (target) => {
        setBusy(true); setErr('')
        try {
          const data = await rpc('set_data_dir', { path: target }, 300000)
          onDone(t('folderCreated', { path: data.dataDir, n: data.folderCount || 0 }), data)
        } catch (e) { setErr(e.message || String(e)) } finally { setBusy(false) }
      }
      return h('div', { className: 'bib-mask', onClick: (e) => { if (e.target === e.currentTarget && !busy) onClose() } },
        h('div', { className: 'bib-dialog' },
          h('h3', null, t('folderTitle')),
          h('p', { className: 'bib-hint' }, t('folderHint')),
          h('div', { className: 'bib-field' },
            h('label', null, t('folderPathLabel')),
            h('input', { className: 'bib-input', value: path, placeholder: 'D:\\BioLit论文库',
              onChange: (e) => setPath(e.target.value) })
          ),
          err ? h('p', { className: 'bib-msg error' }, err) : null,
          h('div', { className: 'bib-dialog-foot' },
            folderInfo && folderInfo.defaultDataDir && folderInfo.defaultDataDir !== path
              ? h('button', { className: 'bib-btn', disabled: busy,
                  onClick: () => submit(folderInfo.defaultDataDir) }, t('folderUseDefault'))
              : null,
            h('button', { className: 'bib-btn', disabled: busy, onClick: onClose }, t('cancel')),
            h('button', { className: 'bib-btn primary', disabled: busy || !path.trim(), onClick: () => submit(path.trim()) },
              busy ? t('folderApplying') : t('folderApply'))
          )
        )
      )
    }

    function computeNextCode(parent, nodes) {
      if (!parent) {
        const nums = nodes.filter((n) => n.level === 1).map((n) => parseInt(n.code, 10)).filter((n) => !isNaN(n))
        const width = nodes.some((n) => n.level === 1) ? String(nodes.find((n) => n.level === 1).code).length : 2
        return String(Math.max(0, ...nums) + 1).padStart(width, '0')
      }
      const kids = nodes.filter((n) => n.parent === parent)
      const pref = parent + '.'
      const nums = kids.map((n) => parseInt(n.code.slice(pref.length), 10)).filter((n) => !isNaN(n))
      const width = kids.length ? kids[0].code.slice(pref.length).length : 2
      return pref + String(Math.max(0, ...nums) + 1).padStart(width, '0')
    }

    function AddCategoryDialog({ nodes, onClose, onDone, t }) {
      const [parent, setParent] = useState(nodes.length ? nodes[0].code : '')
      const [name, setName] = useState('')
      const [description, setDescription] = useState('')
      const [busy, setBusy] = useState(false)
      const [err, setErr] = useState('')
      const nodeList = useMemo(() => {
        const out = []
        const walk = (items, depth) => {
          items.forEach((n) => { out.push({ code: n.code, name: n.name, level: n.level, parent: n.parent }); walk(n.children || [], depth + 1) })
        }
        walk(nodes, 1)
        return out
      }, [nodes])
      const flatNodes = useMemo(() => {
        const out = []
        const walk = (items) => items.forEach((n) => { out.push({ code: n.code, name: n.name, level: n.level, parent: n.parent }); walk(n.children || []) })
        walk(nodes)
        return out
      }, [nodes])
      const nextCode = computeNextCode(parent || '', flatNodes)
      const submit = async () => {
        if (!name.trim()) { setErr(t('emptyName')); return }
        setBusy(true); setErr('')
        try {
          const data = await rpc('add_category', { parent: parent || '', name: name.trim(), description: description.trim() }, 180000)
          onDone(t('categoryDone', { code: data.code, name: data.name }), data.code, parent || null)
        } catch (e) {
          setErr(e.message || String(e))
        } finally { setBusy(false) }
      }
      return h('div', { className: 'bib-mask', onClick: (e) => { if (e.target === e.currentTarget && !busy) onClose() } },
        h('div', { className: 'bib-dialog' },
          h('h3', null, t('categoryTitle')),
          h('div', { className: 'bib-field' },
            h('label', null, t('parentLabel')),
            h('select', { className: 'bib-select', value: parent, onChange: (e) => setParent(e.target.value) },
              h('option', { value: '' }, t('rootParent')),
              nodeList.map((n) => h('option', { key: n.code, value: n.code },
                '  '.repeat(n.level - 1) + n.code + ' ' + n.name))
            ),
            h('div', { className: 'bib-code-preview' }, t('newCode') + ': ' + nextCode)
          ),
          h('div', { className: 'bib-field' },
            h('label', null, t('nameLabel')),
            h('input', { className: 'bib-input', placeholder: t('namePlaceholder'), value: name, onChange: (e) => setName(e.target.value) })
          ),
          h('div', { className: 'bib-field' },
            h('label', null, t('descLabel')),
            h('input', { className: 'bib-input', value: description, onChange: (e) => setDescription(e.target.value) })
          ),
          err ? h('p', { className: 'bib-msg error' }, err) : null,
          h('div', { className: 'bib-dialog-foot' },
            h('button', { className: 'bib-btn', disabled: busy, onClick: onClose }, t('cancel')),
            h('button', { className: 'bib-btn primary', disabled: busy, onClick: submit }, busy ? t('creating') : t('create'))
          )
        )
      )
    }

    function AiAddCategoryDialog({ nodes, onClose, onDone, t }) {
      const flatNodes = useMemo(() => flattenTree(nodes), [nodes])
      const [description, setDescription] = useState('')
      const [scope, setScope] = useState('auto')
      const [parentHint, setParentHint] = useState('')
      const [plan, setPlan] = useState(null)
      const [parent, setParent] = useState('')
      const [name, setName] = useState('')
      const [desc, setDesc] = useState('')
      const [children, setChildren] = useState([])
      const [busy, setBusy] = useState(false)
      const [err, setErr] = useState('')
      const [elapsed, setElapsed] = useState(0)
      const controllerRef = useRef(null)
      const timerRef = useRef(null)
      const examples = t('addCategory') === '添加分类'
        ? ['量子计算与量子信息', '宏观经济与政策', '单细胞空间转录组', '科幻文学研究']
        : ['Quantum computing', 'Macroeconomics', 'Spatial transcriptomics', 'Science fiction studies']

      useEffect(() => () => {
        if (controllerRef.current) controllerRef.current.abort()
        if (timerRef.current) clearInterval(timerRef.current)
      }, [])

      const generate = async () => {
        if (!description.trim()) { setErr(t('aiCatNeedDesc')); return }
        const controller = new AbortController()
        controllerRef.current = controller
        const started = Date.now()
        setElapsed(0)
        if (timerRef.current) clearInterval(timerRef.current)
        timerRef.current = setInterval(() => setElapsed(Math.floor((Date.now() - started) / 1000)), 250)
        setBusy(true); setErr('')
        try {
          const data = await rpc('ai_suggest_category', {
            description: description.trim(),
            scope,
            parentHint: scope === 'under' ? parentHint : '',
          }, 180000, controller.signal)
          setPlan(data)
          setParent(data.parent || '')
          setName(data.name || '')
          setDesc(data.description || '')
          setChildren(Array.isArray(data.children) ? data.children.slice() : [])
        } catch (e) {
          if (e && e.cancelled) setErr(t('canceledMsg'))
          else setErr(e.message || String(e))
        } finally {
          if (timerRef.current) clearInterval(timerRef.current)
          timerRef.current = null
          if (controllerRef.current === controller) controllerRef.current = null
          setBusy(false)
        }
      }

      const confirm = async () => {
        if (!name.trim()) { setErr(t('emptyName')); return }
        setBusy(true); setErr('')
        try {
          const data = await rpc('ai_add_category', {
            parent: parent || '',
            name: name.trim(),
            description: desc.trim(),
            children: children.map((c) => String(c || '').trim()).filter(Boolean),
          }, 600000)
          const created = data.created || []
          const failed = created.filter((c) => c.error)
          const first = created.find((c) => !c.error)
          onDone(
            t('aiCatDone', { n: created.filter((c) => !c.error).length }),
            first && first.code,
            parent || null,
            failed.length ? t('aiCatSkipFailed', { text: failed.map((f) => f.name).join('、') }) : ''
          )
        } catch (e) { setErr(e.message || String(e)) } finally { setBusy(false) }
      }

      const parentNode = flatNodes.find((n) => n.code === parent)
      const parentText = parentNode ? parentNode.code + ' ' + parentNode.name : t('rootParent')

      return h('div', { className: 'bib-mask', onClick: (e) => { if (e.target === e.currentTarget && !busy) onClose() } },
        h('div', { className: 'bib-dialog' },
          h('h3', null, t('aiCatTitle')),
          plan ? h('div', null,
            plan.reason ? h('div', { className: 'bib-ai-box' },
              h('span', { className: 'bib-ai-label' }, t('aiCatReason')), plan.reason) : null,
            h('p', { className: 'bib-hint' }, t('aiCatPlan')),
            h('div', { className: 'bib-field' },
              h('label', null, t('parentLabel')),
              h('select', { className: 'bib-select', value: parent, onChange: (e) => setParent(e.target.value) },
                h('option', { value: '' }, t('rootParent')),
                flatNodes.map((n) => h('option', { key: n.code, value: n.code },
                  '  '.repeat(n.level - 1) + n.code + ' ' + n.name))
              ),
              h('div', { className: 'bib-code-preview' }, t('newCode') + ': ' + computeNextCode(parent || '', flatNodes))
            ),
            h('div', { className: 'bib-field' },
              h('label', null, t('nameLabel')),
              h('input', { className: 'bib-input', value: name, onChange: (e) => setName(e.target.value) })
            ),
            h('div', { className: 'bib-field' },
              h('label', null, t('descLabel')),
              h('input', { className: 'bib-input', value: desc, onChange: (e) => setDesc(e.target.value) })
            ),
            h('div', { className: 'bib-field' },
              h('label', null, t('aiCatChildren')),
              children.map((c, i) => h('div', { key: i, className: 'bib-child-row' },
                h('input', {
                  className: 'bib-input', value: c,
                  onChange: (e) => setChildren((prev) => prev.map((x, j) => (j === i ? e.target.value : x))),
                }),
                h('button', { type: 'button', className: 'bib-btn small', onClick: () => setChildren((prev) => prev.filter((_, j) => j !== i)) }, '×')
              )),
              h('button', { type: 'button', className: 'bib-btn small', onClick: () => setChildren((prev) => prev.concat('')) }, t('aiCatAddChild'))
            ),
            h('div', { className: 'bib-field' },
              h('label', null, t('aiCatPreview')),
              h('div', { className: 'bib-preview' },
                h('div', null, (parent ? parentText + '  ›  ' : '') + '【' + (name.trim() || '?') + '】'),
                children.filter((c) => c.trim()).map((c, i) => h('div', { key: i, className: 'indent' }, '└ ' + c.trim()))
              )
            ),
            err ? h('p', { className: 'bib-msg error' }, err) : null,
            h('div', { className: 'bib-dialog-foot' },
              h('button', { className: 'bib-btn', disabled: busy, onClick: () => { setPlan(null); setErr('') } }, t('aiCatBack')),
              h('button', { className: 'bib-btn primary', disabled: busy, onClick: confirm },
                busy ? h('span', null, h('span', { className: 'bib-spin' }), t('aiCatConfirming')) : t('aiCatConfirm'))
            )
          ) : h('div', null,
            h('p', { className: 'bib-hint' }, t('aiCatIntro')),
            h('textarea', {
              className: 'bib-textarea',
              placeholder: t('aiCatPlaceholder'),
              value: description,
              onChange: (e) => { setDescription(e.target.value); setErr('') },
            }, null),
            h('div', { className: 'bib-chip-row' },
              h('span', { className: 'bib-hint', style: { marginBottom: 0 } }, t('aiCatExamples')),
              examples.map((ex) => h('button', {
                key: ex, type: 'button', className: 'bib-chip-btn',
                onClick: () => { setDescription(ex); setErr('') },
              }, ex))
            ),
            h('div', { className: 'bib-field' },
              h('label', null, t('aiCatScope')),
              h('select', { className: 'bib-select', value: scope, onChange: (e) => setScope(e.target.value) },
                h('option', { value: 'auto' }, t('aiCatScopeAuto')),
                h('option', { value: 'top' }, t('aiCatScopeTop')),
                h('option', { value: 'under' }, t('aiCatScopeUnder'))
              ),
              scope === 'under' ? h('select', {
                className: 'bib-select', style: { marginTop: 6 }, value: parentHint,
                onChange: (e) => setParentHint(e.target.value),
              }, flatNodes.map((n) => h('option', { key: n.code, value: n.code },
                '  '.repeat(n.level - 1) + n.code + ' ' + n.name))) : null
            ),
            err ? h('p', { className: 'bib-msg error' }, err) : null,
            h('div', { className: 'bib-dialog-foot' },
              busy ? h('button', { className: 'bib-btn', onClick: () => { if (controllerRef.current) controllerRef.current.abort() } }, t('cancelRequest')) : null,
              h('button', { className: 'bib-btn', disabled: busy, onClick: onClose }, t('cancel')),
              h('button', { className: 'bib-btn primary', disabled: busy, onClick: generate },
                busy ? h('span', null, h('span', { className: 'bib-spin' }), t('aiCatGenerating') + ' ' + durationText(elapsed, t)) : t('aiCatGenerate'))
            )
          )
        )
      )
    }

    function ClassifyDialog({ paper, leaves, onClose, onDone, t }) {
      const currentCode = paper.primary_category && leaves.some((l) => l.code === paper.primary_category)
        ? paper.primary_category : ''
      const [primary, setPrimary] = useState(currentCode)
      const [filter, setFilter] = useState('')
      const [title, setTitle] = useState(paper.title || '')
      const [authors, setAuthors] = useState(paper.authors || '')
      const [year, setYear] = useState(paper.year ? String(paper.year) : '')
      const [doi, setDoi] = useState(paper.doi || '')
      const [tags, setTags] = useState((paper.tags || []).join(', '))
      const [busy, setBusy] = useState(false)
      const [err, setErr] = useState('')
      const filtered = useMemo(() => {
        const q = filter.trim().toLowerCase()
        return q ? leaves.filter((l) => (l.code + ' ' + l.name + ' ' + l.path_label).toLowerCase().includes(q)) : leaves
      }, [leaves, filter])
      const submit = async () => {
        if (!primary) { setErr('请选择主分区'); return }
        setBusy(true); setErr('')
        try {
          const args = { uid: paper.uid, primary }
          if (title.trim()) args.title = title.trim()
          if (authors.trim()) args.authors = authors.trim()
          if (year.trim()) args.year = year.trim()
          if (doi.trim()) args.doi = doi.trim()
          if (tags.trim()) args.tags = normalizeTags(tags.split(/[,，;；]/))
          await rpc('classify', args, 300000)
          onDone(t('classifyDone', { uid: paper.uid, code: primary }), primary)
        } catch (e) { setErr(e.message || String(e)) } finally { setBusy(false) }
      }
      return h('div', { className: 'bib-mask', onClick: (e) => { if (e.target === e.currentTarget && !busy) onClose() } },
        h('div', { className: 'bib-dialog' },
          h('h3', null, t('classifyTitle') + ' — ' + paper.uid),
          h('div', { className: 'bib-card-meta', style: { marginBottom: 12 } }, paper.title || '(无标题)'),
          h('div', { className: 'bib-field' },
            h('label', null, t('targetLabel')),
            h('input', { className: 'bib-input', placeholder: t('searchLeaf'), value: filter, onChange: (e) => setFilter(e.target.value) }),
            h('select', { className: 'bib-select', style: { marginTop: 6 }, value: primary, onChange: (e) => setPrimary(e.target.value) },
              h('option', { value: '' }, '— 请选择 —'),
              filtered.slice(0, 300).map((l) => h('option', { key: l.code, value: l.code }, l.code + ' ' + l.path_label))
            )
          ),
          h('p', { className: 'bib-hint' }, t('optionalMeta')),
          h('div', { className: 'bib-field' }, h('label', null, t('titleLabel')), h('input', { className: 'bib-input', value: title, onChange: (e) => setTitle(e.target.value) })),
          h('div', { className: 'bib-field' }, h('label', null, t('authorsLabel')), h('input', { className: 'bib-input', value: authors, onChange: (e) => setAuthors(e.target.value) })),
          h('div', { className: 'bib-field' },
            h('label', null, t('yearLabel') + ' / ' + t('doiLabel')),
            h('div', { style: { display: 'flex', gap: 8 } },
              h('input', { className: 'bib-input', style: { width: 110 }, value: year, onChange: (e) => setYear(e.target.value) }),
              h('input', { className: 'bib-input', value: doi, onChange: (e) => setDoi(e.target.value) })
            )
          ),
          h('div', { className: 'bib-field' }, h('label', null, t('tagsLabel')), h('input', { className: 'bib-input', value: tags, onChange: (e) => setTags(e.target.value) })),
          err ? h('p', { className: 'bib-msg error' }, err) : null,
          h('div', { className: 'bib-dialog-foot' },
            h('button', { className: 'bib-btn', disabled: busy, onClick: onClose }, t('cancel')),
            h('button', { className: 'bib-btn primary', disabled: busy, onClick: submit }, busy ? t('creating') : t('save'))
          )
        )
      )
    }

    function NoteDialog({ paper, onClose, onDone, t }) {
      const [text, setText] = useState('')
      const [busy, setBusy] = useState(false)
      const [err, setErr] = useState('')
      useEffect(() => {
        let alive = true
        rpc('get_note', { uid: paper.uid }, 60000).then((d) => { if (alive) setText(d.note || '') })
          .catch((e) => { if (alive) setErr(e.message || String(e)) })
        return () => { alive = false }
      }, [paper.uid])
      const submit = async () => {
        setBusy(true); setErr('')
        try {
          await rpc('save_note', { uid: paper.uid, text }, 180000)
          onDone(t('noteDone'))
        } catch (e) { setErr(e.message || String(e)) } finally { setBusy(false) }
      }
      return h('div', { className: 'bib-mask', onClick: (e) => { if (e.target === e.currentTarget && !busy) onClose() } },
        h('div', { className: 'bib-dialog' },
          h('h3', null, t('note') + ' — ' + paper.uid),
          h('div', { className: 'bib-card-meta', style: { marginBottom: 12 } }, paper.title || ''),
          h('textarea', { className: 'bib-textarea', value: text, onChange: (e) => setText(e.target.value) }),
          err ? h('p', { className: 'bib-msg error' }, err) : null,
          h('div', { className: 'bib-dialog-foot' },
            h('button', { className: 'bib-btn', disabled: busy, onClick: onClose }, t('close')),
            h('button', { className: 'bib-btn primary', disabled: busy, onClick: submit }, t('saveNote'))
          )
        )
      )
    }

    function PdfDialog({ paper, onClose, onNotice, t }) {
      const [busy, setBusy] = useState(false)
      const [err, setErr] = useState('')
      const pdfUrl = RPC_BASE + '/pdf/' + encodeURIComponent(paper.uid)
      const openExternal = async () => {
        setBusy(true); setErr('')
        try {
          await rpc('open_paper', { uid: paper.uid }, 60000)
          onNotice(t('pdfOpenExternal') + ' ✓')
        } catch (e) { setErr(e.message || String(e)) } finally { setBusy(false) }
      }
      return h('div', { className: 'bib-mask', onClick: (e) => { if (e.target === e.currentTarget) onClose() } },
        h('div', { className: 'bib-dialog wide' },
          h('div', { style: { display: 'flex', alignItems: 'center', gap: 10, marginBottom: 10 } },
            h('h3', { style: { margin: 0, flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } },
              t('pdfTitle') + ' — ' + (paper.title || paper.uid)),
            h('button', { className: 'bib-btn', disabled: busy, onClick: openExternal }, t('pdfOpenExternal')),
            h('a', { className: 'bib-btn', href: pdfUrl + '?download=1', download: '' }, t('pdfDownload')),
            h('button', { className: 'bib-btn', onClick: () => window.open(pdfUrl, '_blank') }, t('pdfOpenInTab')),
            h('button', { className: 'bib-btn', onClick: onClose }, t('close'))
          ),
          err ? h('p', { className: 'bib-msg error' }, err) : null,
          h('p', { className: 'bib-hint', style: { marginBottom: 8 } }, t('pdfHint')),
          h('iframe', { className: 'bib-pdf-frame', src: pdfUrl, title: paper.title || paper.uid })
        )
      )
    }

    function AiClassifyDialog({ paper, leaves, onClose, onDone, t }) {
      const [suggestion, setSuggestion] = useState(null)
      const [loading, setLoading] = useState(true)
      const [err, setErr] = useState('')
      const [primary, setPrimary] = useState('')
      const [filter, setFilter] = useState('')
      const [title, setTitle] = useState('')
      const [authors, setAuthors] = useState('')
      const [year, setYear] = useState('')
      const [doi, setDoi] = useState('')
      const [tags, setTags] = useState('')
      const [busy, setBusy] = useState(false)
      const [elapsed, setElapsed] = useState(0)
      const controllerRef = useRef(null)
      useEffect(() => {
        let alive = true
        const controller = new AbortController()
        controllerRef.current = controller
        const started = Date.now()
        setElapsed(0); setLoading(true); setErr('')
        const timer = setInterval(() => {
          if (alive) setElapsed(Math.floor((Date.now() - started) / 1000))
        }, 250)
        rpc('ai_classify', { uid: paper.uid }, 180000, controller.signal).then((d) => {
          if (!alive) return
          setSuggestion(d)
          setPrimary(d.primary || '')
          setTitle(d.title || '')
          setAuthors(d.authors || '')
          setYear(d.year || '')
          setDoi(d.doi || '')
          setTags((d.tags || []).join(', '))
          setLoading(false)
        }).catch((e) => {
          if (!alive) return
          if (e && e.cancelled) setErr(t('canceledMsg'))
          else setErr(e.message || String(e))
          setLoading(false)
        }).finally(() => clearInterval(timer))
        return () => {
          alive = false
          clearInterval(timer)
          controller.abort()
          if (controllerRef.current === controller) controllerRef.current = null
        }
      }, [paper.uid])
      const filtered = useMemo(() => {
        const q = filter.trim().toLowerCase()
        return q ? leaves.filter((l) => (l.code + ' ' + l.path_label).toLowerCase().includes(q)) : leaves
      }, [leaves, filter])
      const submit = async () => {
        if (!primary) { setErr('请选择主分区'); return }
        setBusy(true); setErr('')
        try {
          const args = { uid: paper.uid, primary }
          if (title.trim()) args.title = title.trim()
          if (authors.trim()) args.authors = authors.trim()
          if (year.trim()) args.year = year.trim()
          if (doi.trim()) args.doi = doi.trim()
          if (tags.trim()) args.tags = normalizeTags(tags.split(/[,，;；]/))
          await rpc('classify', args, 300000)
          onDone(t('classifyDone', { uid: paper.uid, code: primary }), primary)
        } catch (e) { setErr(e.message || String(e)) } finally { setBusy(false) }
      }
      return h('div', { className: 'bib-mask', onClick: (e) => { if (e.target === e.currentTarget && !busy) onClose() } },
        h('div', { className: 'bib-dialog' },
          h('h3', null, '✦ ' + t('aiTitle') + ' — ' + paper.uid),
          h('div', { className: 'bib-card-meta', style: { marginBottom: 12 } }, paper.title || '(无标题)'),
          loading ? h('div', { className: 'bib-ai-box' },
            h('span', { className: 'bib-spin' }), t('aiThinking') + ' ' + durationText(elapsed, t)) : null,
          suggestion ? h('div', { className: 'bib-ai-box' },
            suggestion.unmatched
              ? h('div', null, h('span', { className: 'bib-ai-label' }, t('targetLabel')),
                  h('strong', null, t('jobUnmatchedHint')),
                  h('div', { style: { marginTop: 4 } }, t('aiNoMatch')))
              : h('div', null, h('span', { className: 'bib-ai-label' }, t('targetLabel')),
                  h('strong', null, suggestion.primary + ' ' + ((leaves.find((l) => l.code === suggestion.primary) || {}).path_label || ''))),
            suggestion.reason ? h('div', { style: { marginTop: 4 } }, h('span', { className: 'bib-ai-label' }, t('aiReason')), suggestion.reason) : null,
            suggestion.model ? h('div', { style: { marginTop: 4, color: 'var(--dsw-alias-label-tertiary)' } },
              t('aiModel') + ': ' + suggestion.provider + ' / ' + suggestion.model) : null,
            suggestion.warning ? h('div', { className: 'bib-msg error', style: { marginTop: 4 } }, suggestion.warning) : null
          ) : null,
          !loading && suggestion ? h('div', { className: 'bib-field' },
            h('label', null, t('targetLabel') + '（可修改）'),
            h('input', { className: 'bib-input', placeholder: t('searchLeaf'), value: filter, onChange: (e) => setFilter(e.target.value) }),
            h('select', { className: 'bib-select', style: { marginTop: 6 }, value: primary, onChange: (e) => setPrimary(e.target.value) },
              h('option', { value: '', disabled: true }, t('chooseCategory')),
              filtered.slice(0, 300).map((l) => h('option', { key: l.code, value: l.code }, l.code + ' ' + l.path_label))
            )
          ) : null,
          !loading && suggestion ? h('div', null,
            h('p', { className: 'bib-hint' }, 'AI 补全的元数据（可编辑，留空则保留原值）'),
            h('div', { className: 'bib-field' }, h('label', null, t('titleLabel')), h('input', { className: 'bib-input', value: title, onChange: (e) => setTitle(e.target.value) })),
            h('div', { className: 'bib-field' }, h('label', null, t('authorsLabel')), h('input', { className: 'bib-input', value: authors, onChange: (e) => setAuthors(e.target.value) })),
            h('div', { className: 'bib-field' },
              h('label', null, t('yearLabel') + ' / ' + t('doiLabel')),
              h('div', { style: { display: 'flex', gap: 8 } },
                h('input', { className: 'bib-input', style: { width: 110 }, value: year, onChange: (e) => setYear(e.target.value) }),
                h('input', { className: 'bib-input', value: doi, onChange: (e) => setDoi(e.target.value) })
              )
            ),
            h('div', { className: 'bib-field' }, h('label', null, t('tagsLabel')), h('input', { className: 'bib-input', value: tags, onChange: (e) => setTags(e.target.value) }))
          ) : null,
          err ? h('p', { className: 'bib-msg error' }, err) : null,
          h('div', { className: 'bib-dialog-foot' },
            loading ? h('button', { className: 'bib-btn', onClick: () => { if (controllerRef.current) controllerRef.current.abort() } }, t('cancelRequest')) : null,
            h('button', { className: 'bib-btn', disabled: busy, onClick: onClose }, t('cancel')),
            h('button', { className: 'bib-btn primary', disabled: busy || loading || !suggestion || !primary, onClick: submit },
              busy ? t('creating') : t('aiConfirm'))
          )
        )
      )
    }

    function CiteDialog({ paper, papers, t, onClose, onNotice }) {
      const [fmt, setFmt] = useState('bibtex')
      const [text, setText] = useState('')
      const [busy, setBusy] = useState(true)
      const [err, setErr] = useState('')
      const uids = useMemo(() => paper ? [paper.uid] : (papers || []).map((p) => p.uid), [paper, papers])
      useEffect(() => {
        let alive = true
        setBusy(true); setErr('')
        rpc('export_citations', { format: fmt, uids }, 60000)
          .then((r) => { if (alive) setText(r.text || '') })
          .catch((e) => { if (alive) setErr(e.message || String(e)) })
          .finally(() => { if (alive) setBusy(false) })
        return () => { alive = false }
      }, [fmt, uids])
      const copy = async () => {
        if (!text) return
        try {
          if (navigator.clipboard && navigator.clipboard.writeText) {
            await navigator.clipboard.writeText(text)
          } else {
            const ta = document.createElement('textarea')
            ta.value = text; document.body.appendChild(ta); ta.select()
            document.execCommand('copy'); ta.remove()
          }
          if (onNotice) onNotice(t('citeCopied'))
        } catch (e) { setErr(e.message || String(e)) }
      }
      const download = () => {
        if (!text) return
        try {
          const blob = new Blob([text], { type: 'text/plain;charset=utf-8' })
          const url = URL.createObjectURL(blob)
          const a = document.createElement('a')
          a.href = url
          a.download = (paper ? paper.uid : 'biolit-citations') + '.' + (fmt === 'bibtex' ? 'bib' : 'ris')
          document.body.appendChild(a); a.click(); a.remove()
          setTimeout(() => URL.revokeObjectURL(url), 3000)
        } catch (e) { setErr(e.message || String(e)) }
      }
      return h('div', { className: 'bib-mask', onClick: onClose },
        h('div', { className: 'bib-dialog', onClick: (e) => e.stopPropagation() },
          h('h3', null, t('citeTitle')),
          h('p', { className: 'bib-hint' }, paper ? (paper.title || paper.uid) : t('exportAll') + '（' + uids.length + ' 篇）'),
          h('div', { className: 'bib-chip-row' },
            h('button', {
              type: 'button', className: 'bib-chip-btn' + (fmt === 'bibtex' ? ' active' : ''),
              onClick: () => setFmt('bibtex'),
            }, t('citeBibtex')),
            h('button', {
              type: 'button', className: 'bib-chip-btn' + (fmt === 'ris' ? ' active' : ''),
              onClick: () => setFmt('ris'),
            }, t('citeRis')),
            h('span', { className: 'bib-spacer' }),
            h('button', { className: 'bib-btn small', disabled: !text, onClick: copy }, t('citeCopy')),
            h('button', { className: 'bib-btn small', disabled: !text, onClick: download }, t('citeDownload'))
          ),
          err ? h('div', { className: 'bib-msg error' }, err) : null,
          h('div', { className: 'bib-cite-pre' }, busy ? '…' : text)
        )
      )
    }


    const FEEDBACK_FORM_URL = 'https://docs.qq.com/smartsheet/form/CBpSfPXjWKWl/tpUAGH/vKq5jK?tab=tpUAGH'

    function BetaFeedbackDialog({ t, onClose, info, stats }) {
      const [text, setText] = useState('')
      const [copied, setCopied] = useState(false)
      const [shot, setShot] = useState(null)
      const shotUrlRef = useRef('')
      useEffect(() => {
        const onPaste = (e) => {
          const items = e.clipboardData && e.clipboardData.items
          if (!items) return
          for (let i = 0; i < items.length; i++) {
            const it = items[i]
            if (!it.type || it.type.indexOf('image/') !== 0) continue
            const file = it.getAsFile && it.getAsFile()
            if (!file) continue
            e.preventDefault()
            const url = URL.createObjectURL(file)
            if (shotUrlRef.current) URL.revokeObjectURL(shotUrlRef.current)
            shotUrlRef.current = url
            const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14)
            const name = 'biolit-feedback-' + stamp + '.png'
            setShot({ url, name })
            try {
              const a = document.createElement('a')
              a.href = url; a.download = name
              document.body.appendChild(a); a.click(); a.remove()
            } catch { /* 仍可点「重新保存」 */ }
            return
          }
        }
        window.addEventListener('paste', onPaste)
        return () => {
          window.removeEventListener('paste', onPaste)
          if (shotUrlRef.current) URL.revokeObjectURL(shotUrlRef.current)
        }
      }, [])
      const displayVersion = (info && info.version) || VERSION
      const envLine = [
        '版本：' + displayVersion,
        '系统：' + (info && info.platform || navigator.platform || 'unknown'),
        '论文数：' + (stats && stats.papers_total || 0),
        '分类节点：' + (stats && stats.taxonomy_nodes || 0),
      ].join(' | ')
      const copyEnv = async () => {
        const body = (text.trim() ? text.trim() + '\n\n' : '') + envLine
        try {
          await navigator.clipboard.writeText(body)
          setCopied(true)
        } catch {
          const ta = document.createElement('textarea')
          ta.value = body
          document.body.appendChild(ta); ta.select(); document.execCommand('copy'); ta.remove()
          setCopied(true)
        }
      }
      const openForm = async () => {
        await copyEnv()
        try { window.open(FEEDBACK_FORM_URL, '_blank', 'noopener') } catch { /* popup blocked */ }
      }
      return h('div', { className: 'bib-mask', onClick: onClose },
        h('div', { className: 'bib-dialog', onClick: (e) => e.stopPropagation() },
          h('h3', null, '内测反馈 · ' + displayVersion),
          h('p', { className: 'bib-hint' }, '点击「打开反馈表」自动复制环境信息并直达在线表单，可直接上传截图，无需再复制发群。仅含版本号与匿名统计，不含论文标题、正文或路径。'),
          h('textarea', {
            className: 'bib-textarea',
            placeholder: '可先在此起草（将随环境信息一起复制）：例如上传 PDF 后没反应 / 精读台某按钮看不懂 / 希望增加某功能…',
            value: text,
            onChange: (e) => { setText(e.target.value); setCopied(false) },
          }, null),
          h('p', { className: 'bib-hint' }, '截图：在此弹窗按 Ctrl+V 粘贴，自动保存为 PNG；再拖入反馈表「截图附件」即可。'),
          shot ? h('div', { className: 'bib-child-row', style: { alignItems: 'center', gap: 8, margin: '6px 0' } },
            h('img', { src: shot.url, alt: '截图预览', style: { maxWidth: 180, maxHeight: 100, border: '1px solid var(--dsw-alias-border-l1, #e5e7eb)', borderRadius: 4 } }),
            h('span', { className: 'bib-hint' }, shot.name),
            h('button', { type: 'button', className: 'bib-btn small', onClick: () => {
              const a = document.createElement('a')
              a.href = shot.url; a.download = shot.name
              document.body.appendChild(a); a.click(); a.remove()
            } }, '重新保存 PNG')
          ) : null,
          h('div', { className: 'bib-dialog-foot' },
            h('button', { className: 'bib-btn', onClick: onClose }, t('close')),
            h('button', { className: 'bib-btn', onClick: copyEnv }, copied ? '✓ 已复制' : '仅复制信息'),
            h('button', { className: 'bib-btn primary', onClick: openForm }, '打开反馈表 →')
          )
        )
      )
    }

    function GlossaryDialog({ t, onClose, onOpenPaper }) {
      const [terms, setTerms] = useState([])
      const [q, setQ] = useState('')
      const [abbr, setAbbr] = useState('')
      const [full, setFull] = useState('')
      const [note, setNote] = useState('')
      const [busy, setBusy] = useState(false)
      const [err, setErr] = useState('')
      const [openSet, setOpenSet] = useState({})
      const [editing, setEditing] = useState('')
      const [editFull, setEditFull] = useState('')
      const [editExpl, setEditExpl] = useState('')
      const refresh = useCallback(async () => {
        const r = await rpc('get_glossary', {}, 60000)
        setTerms(r.terms || [])
      }, [])
      useEffect(() => { refresh().catch((e) => setErr(e.message || String(e))) }, [refresh])
      const shown = useMemo(() => {
        const k = q.trim().toLowerCase()
        return k ? terms.filter((x) => (x.abbr + ' ' + x.full + ' ' + (x.note || '') + ' ' + (x.explanation || '')).toLowerCase().includes(k)) : terms
      }, [terms, q])
      const toggle = (key) => setOpenSet((s) => ({ ...s, [key]: !s[key] }))
      const startEdit = (x) => {
        setEditing(x.abbr)
        setEditFull(x.full || '')
        setEditExpl(x.explanation || '')
        setOpenSet((s) => ({ ...s, [x.abbr]: true }))
      }
      const saveNote = async (x) => {
        setBusy(true); setErr('')
        try {
          await rpc('save_glossary_note', {
            abbr: x.abbr, full: editFull, explanation: editExpl, source: 'manual',
          }, 30000)
          setEditing('')
          await refresh()
        } catch (e) { setErr(e.message || String(e)) }
        finally { setBusy(false) }
      }
      const add = async () => {
        if (!abbr.trim()) { setErr(t('glossaryAbbr')); return }
        setBusy(true); setErr('')
        try {
          await rpc('save_glossary', { action: 'add', abbr, full, note }, 60000)
          setAbbr(''); setFull(''); setNote('')
          await refresh()
        } catch (e) { setErr(e.message || String(e)) }
        finally { setBusy(false) }
      }
      const remove = async (a) => {
        setBusy(true); setErr('')
        try { await rpc('save_glossary', { action: 'remove', abbr: a }, 60000); await refresh() }
        catch (e) { setErr(e.message || String(e)) }
        finally { setBusy(false) }
      }
      const renderRow = (x) => {
        const isOpen = !!openSet[x.abbr]
        const isEdit = editing === x.abbr
        return h('div', { key: x.abbr, className: 'bib-gloss-row' },
          h('div', { className: 'bib-gloss-head', onClick: () => toggle(x.abbr) },
            h('span', { className: 'bib-gloss-abbr' }, x.abbr),
            h('div', { className: 'bib-gloss-full' },
              h('div', null, x.full || '—', x.note ? '（' + x.note + '）' : ''),
              x.explanation ? h('div', { className: 'bib-gloss-explain' }, x.explanation) : null,
              h('div', { className: 'bib-gloss-meta' },
                (x.custom ? t('glossaryCustom') : t('glossaryAuto')) + (x.count ? ' · 出现 ' + x.count + ' 次' : ''),
                (x.papers || []).map((uid) => h('button', {
                  key: uid, type: 'button', className: 'bib-page-chip',
                  style: { marginLeft: 6 }, title: t('glossaryOpen'),
                  onClick: (e) => { e.stopPropagation(); onClose(); onOpenPaper(uid) },
                }, uid))
              )
            ),
            h('span', { className: 'bib-gloss-caret' }, isOpen ? '▾' : '▸')
          ),
          isOpen ? h('div', { className: 'bib-gloss-body' },
            isEdit ? h('div', { className: 'bib-gloss-edit' },
              h('input', {
                className: 'bib-input', placeholder: t('glossaryFull'), value: editFull,
                onChange: (e) => setEditFull(e.target.value),
              }),
              h('input', {
                className: 'bib-input', placeholder: t('glossaryExplain'), value: editExpl,
                onChange: (e) => setEditExpl(e.target.value),
              }),
              h('div', { className: 'bib-gloss-actions' },
                h('button', { type: 'button', className: 'bib-btn primary', disabled: busy, onClick: () => saveNote(x) }, t('glossarySaveNote')),
                h('button', { type: 'button', className: 'bib-btn', onClick: () => setEditing('') }, t('glossaryCancel'))
              )
            ) : h('div', { className: 'bib-gloss-actions' },
              h('span', null, x.explanation || t('glossaryNoExplain')),
              h('button', { type: 'button', className: 'bib-btn small', onClick: () => startEdit(x) }, t('glossaryEdit')),
              x.custom ? h('button', {
                type: 'button', className: 'bib-btn small', disabled: busy,
                onClick: () => remove(x.abbr),
              }, t('glossaryRemove')) : null
            )
          ) : null
        )
      }
      return h('div', { className: 'bib-mask', onClick: onClose },
        h('div', { className: 'bib-dialog', onClick: (e) => e.stopPropagation() },
          h('h3', null, t('glossaryTitle')),
          h('p', { className: 'bib-hint' }, t('glossaryAuto') + ' · ' + t('glossaryCustom') + ' · ' + t('glossaryHint')),
          h('input', {
            className: 'bib-input', placeholder: t('glossarySearch'), value: q,
            onChange: (e) => setQ(e.target.value),
          }),
          err ? h('div', { className: 'bib-msg error' }, err) : null,
          h('div', { className: 'bib-gloss-list' },
            shown.length ? shown.map(renderRow) : h('div', { className: 'bib-empty' }, q ? '—' : '…')
          ),
          h('div', { className: 'bib-field' },
            h('label', null, t('glossaryAdd')),
            h('div', { className: 'bib-child-row' },
              h('input', {
                className: 'bib-input', style: { maxWidth: 140 }, placeholder: t('glossaryAbbr'),
                value: abbr, onChange: (e) => setAbbr(e.target.value),
              }),
              h('input', {
                className: 'bib-input', placeholder: t('glossaryFull'),
                value: full, onChange: (e) => setFull(e.target.value),
              })
            ),
            h('input', {
              className: 'bib-input', style: { marginTop: 6 }, placeholder: t('glossaryNote'),
              value: note, onChange: (e) => setNote(e.target.value),
            })
          ),
          h('div', { className: 'bib-dialog-foot' },
            h('button', { type: 'button', className: 'bib-btn', onClick: onClose }, t('close')),
            h('button', { type: 'button', className: 'bib-btn primary', disabled: busy, onClick: add }, t('glossarySave'))
          )
        )
      )
    }

    // 精读台独立页面：与 DSH 会话、论文库平级，占满中栏，像网页一样切换
    function ReaderPage({ readerBridge }) {
      const [desk, setDesk] = useState(() => readerBridge && readerBridge.current)
      useEffect(() => {
        if (!readerBridge) return
        setDesk(readerBridge.current)
        return readerBridge.subscribe(setDesk)
      }, [readerBridge])
      // 标题栏由阅读页自带（含状态下拉、系统应用打开、返回论文库），这里不再重复一行，
      // iframe 直接铺满中栏；样式仍须自带，因为论文库组件卸载时 <style> 会一起移除
      return h('div', { className: 'bib-reader-page' },
        h('style', null, CSS),
        desk && desk.url
          ? h('iframe', {
              key: desk.uid + '|' + desk.url,
              className: 'bib-reader-frame',
              src: desk.url,
              title: '精读台',
            })
          : h('div', { className: 'bib-empty' },
              h('strong', null, '尚未选择论文'),
              h('span', null, '请返回论文库，点击某篇论文的「✦ 精读台」')
            )
      )
    }

    // beta.12: shared cloud comments for a collaborative paper.
    // Deliberately separate from the private personal note / reader annotations
    // and pinned translations, which never leave this machine.
    function CommentDialog({ t, paper, status, localProjectId, onClose, onNotice, onStatus }) {
      const [sync, setSync] = useState(status || {})
      const pickLink = (s) => {
        const uid = paper && String(paper.uid)
        const projects = (s && s.projects) || []
        const hasPaper = (p) => !p.invalid && Object.values(p.paperMap || {}).some((v) => String(v) === uid)
        // beta.13: prefer the collaboration bound to the currently open local
        // project, then fall back to any active link containing this paper.
        return (localProjectId != null && projects.find((p) =>
          String(p.localProjectId) === String(localProjectId) && hasPaper(p)))
          || projects.find(hasPaper) || null
      }
      const [link, setLink] = useState(() => pickLink(status || {}))
      const [comments, setComments] = useState([])
      const [text, setText] = useState('')
      const [replyTo, setReplyTo] = useState(null)
      const [collapsed, setCollapsed] = useState({})
      const [busy, setBusy] = useState(false)
      const [err, setErr] = useState('')
      const [loaded, setLoaded] = useState(false)
      const roleLabel = (r) => r === 'owner' ? '创建者' : r === 'admin' ? '管理员' : '只读成员'

      const loadComments = async (localId, uid) => {
        try {
          const data = await rpc('sync_comments', { localProjectId: Number(localId), uid }, 30000)
          setComments((data && data.comments) || [])
          setLoaded(true)
        } catch (e) {
          // beta.13: a dead cloud project is now flagged by the sync layer;
          // refresh status immediately so stale comment badges clear at once.
          if (e && (e.code === 'project_not_found' || /云端协作项目已不存在/.test(String(e.message || '')))) {
            const fresh = await rpc('sync_status', {}, 30000).catch(() => null)
            if (fresh) { setSync(fresh); if (onStatus) onStatus(fresh) }
          }
          throw e
        }
        const s = await rpc('sync_status', {}, 30000).catch(() => null)
        if (s) { setSync(s); if (onStatus) onStatus(s) }
      }
      useEffect(() => {
        let alive = true
        const init = async () => {
          try {
            const s = await rpc('sync_status', {}, 30000)
            if (!alive) return
            if (s) { setSync(s); if (onStatus) onStatus(s) }
            const uid = paper && String(paper.uid)
            const hit = pickLink(s)
            if (hit) {
              setLink(hit)
              await loadComments(hit.localProjectId, uid)
            }
          } catch (e) { if (alive) setErr(e.message || String(e)) }
        }
        init()
        const timer = setInterval(() => {
          if (link) loadComments(link.localProjectId, paper.uid).catch(() => {})
        }, 20000)
        return () => { alive = false; clearInterval(timer) }
      }, [])

      const submit = async () => {
        if (!link) return
        if (!text.trim()) { setErr('请输入评论内容'); return }
        setBusy(true); setErr('')
        try {
          await rpc('sync_add_comment', {
            localProjectId: Number(link.localProjectId), uid: paper.uid,
            text: text.trim(), parentId: replyTo ? replyTo.id : undefined,
          }, 30000)
          setText(''); setReplyTo(null)
          await loadComments(link.localProjectId, paper.uid)
          if (onNotice) onNotice('评论已发布，协作者同步后可见')
        } catch (e) { setErr(e.message || String(e)) }
        finally { setBusy(false) }
      }
      const remove = async (c) => {
        setBusy(true); setErr('')
        try {
          await rpc('sync_delete_comment', {
            localProjectId: Number(link.localProjectId), uid: paper.uid, commentId: c.id,
          }, 30000)
          await loadComments(link.localProjectId, paper.uid)
        } catch (e) { setErr(e.message || String(e)) }
        finally { setBusy(false) }
      }
      const toggleLike = async (c) => {
        if (!link) return
        setBusy(true); setErr('')
        try {
          await rpc('sync_toggle_comment_like', {
            localProjectId: Number(link.localProjectId), uid: paper.uid, commentId: c.id,
          }, 30000)
          await loadComments(link.localProjectId, paper.uid)
        } catch (e) { setErr(e.message || String(e)) }
        finally { setBusy(false) }
      }
      const toggleCollapse = (id) => setCollapsed((prev) => ({ ...prev, [id]: !prev[id] }))
      const syncNow = async () => {
        setBusy(true); setErr('')
        try {
          await rpc('sync_all', {}, 300000)
          const s = await rpc('sync_status', {}, 30000)
          setSync(s || {})
          if (s && onStatus) onStatus(s)
          const uid = paper && String(paper.uid)
          const hit = pickLink(s)
          if (hit) {
            setLink(hit)
            await loadComments(hit.localProjectId, uid)
          } else {
            setLink(null)
            setComments([])
            setErr('这篇论文还没有关联到有效的云端协作项目；失效的旧协作请在「我的协作」中解除关联')
          }
        } catch (e) { setErr(e.message || String(e)) }
        finally { setBusy(false) }
      }
      const canComment = Boolean(link && link.canUpload)
      const canDelete = (c) => Boolean(link && (link.myRole === 'owner' ||
        (c.authorName && sync.userName && c.authorName === sync.userName)))
      const byId = {}
      for (const c of comments) byId[c.id] = c
      const childrenByParent = {}
      const roots = []
      for (const c of comments) {
        if (c.parentId && byId[c.parentId]) {
          (childrenByParent[c.parentId] = childrenByParent[c.parentId] || []).push(c)
        } else roots.push(c)
      }
      const renderComment = (c) => {
        const kids = childrenByParent[c.id] || []
        const isCollapsed = !!collapsed[c.id]
        return h('div', {
          key: c.id, className: 'bib-comment-item' + (c.parentId ? ' reply' : ''),
        },
          h('div', { className: 'bib-comment-head' },
            h('span', { className: 'bib-comment-author' }, c.authorName || '成员'),
            h('span', { className: 'bib-role-badge ' + (c.authorRole === 'owner' ? 'owner' : c.authorRole === 'admin' ? 'admin' : '') },
              roleLabel(c.authorRole)),
            c.parentId && byId[c.parentId] ? h('span', { className: 'bib-comment-time' }, '回复 @' + byId[c.parentId].authorName) : null,
            h('span', { className: 'bib-comment-time' }, String(c.createdAt || '').replace('T', ' ').slice(0, 16))
          ),
          h('div', { className: 'bib-comment-text' }, c.text),
          h('div', { className: 'bib-comment-actions' },
            link ? h('button', {
              type: 'button',
              className: 'bib-btn small bib-like-btn' + (c.likedByMe ? ' on' : ''),
              disabled: busy,
              title: c.likedByMe ? '取消点赞' : '点赞',
              onClick: () => toggleLike(c),
            }, c.likes ? '👍 ' + c.likes : '👍 赞') : null,
            canComment ? h('button', {
              type: 'button', className: 'bib-btn small', disabled: busy,
              onClick: () => { setReplyTo(c); setText('') },
            }, '回复') : null,
            canDelete(c) ? h('button', {
              type: 'button', className: 'bib-btn small bib-danger', disabled: busy,
              onClick: () => remove(c),
            }, '删除') : null,
            kids.length ? h('button', {
              type: 'button', className: 'bib-comment-fold',
              onClick: () => toggleCollapse(c.id),
            }, isCollapsed ? '▶ 展开 ' + kids.length + ' 条回复' : '▼ 收起 ' + kids.length + ' 条回复') : null
          ),
          kids.length && !isCollapsed
            ? h('div', { className: 'bib-comment-children' }, kids.map(renderComment))
            : null
        )
      }

      return h('div', { className: 'bib-mask', onClick: (e) => { if (e.target === e.currentTarget && !busy) onClose() } },
        h('div', { className: 'bib-dialog bib-comment-dialog', onClick: (e) => e.stopPropagation() },
          h('h3', null, '💬 协作评论'),
          h('div', { className: 'bib-sync-hint', style: { margin: '4px 0 8px' } }, paper && paper.title),
          link ? h('div', { className: 'bib-sync-bar' },
            h('span', { className: 'bib-sync-badge' }, '🌐 ' + link.cloudProjectName),
            h('span', { className: 'bib-role-badge ' + (link.myRole === 'owner' ? 'owner' : link.myRole === 'admin' ? 'admin' : '') },
              '我的权限：' + roleLabel(link.myRole)),
            h('span', { style: { flex: 1 } }),
            h('button', { type: 'button', className: 'bib-btn small', disabled: busy, onClick: syncNow }, '↻ 刷新')
          ) : h('div', { className: 'bib-sync-hint' },
            loaded ? '这篇论文暂未关联云端协作项目，点击「↻ 立即同步」后再试。'
              : '正在查找这篇论文所属的协作项目…',
            h('button', { type: 'button', className: 'bib-btn small', disabled: busy, onClick: syncNow }, '↻ 立即同步')
          ),
          h('div', { className: 'bib-comment-list' },
            !link ? h('div', { className: 'bib-sync-hint', style: { margin: 0, padding: '10px 12px' } },
              '这篇论文当前没有有效的协作关联，不显示旧协作的历史评论。')
              : comments.length ? roots.map(renderComment)
                : h('div', { className: 'bib-sync-hint', style: { margin: 0, padding: '10px 12px' } },
                  '还没有协作评论，来发表第一条看法吧。')
          ),
          link ? h('div', { className: 'bib-comment-box' },
            replyTo ? h('div', { className: 'bib-sync-hint', style: { margin: 0 } },
              '正在回复 @' + replyTo.authorName + '：',
              h('button', { type: 'button', className: 'bib-btn small', onClick: () => setReplyTo(null) }, '取消')) : null,
            canComment ? h('textarea', {
              value: text, placeholder: '写下对这篇论文的看法，所有协作成员同步后都能看到…',
              onChange: (e) => setText(e.target.value),
              onKeyDown: (e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) submit() },
            }) : h('div', { className: 'bib-sync-hint', style: { margin: 0 } },
              '只读成员可查看和点赞全部评论；创建者或管理员可以发表评论（Ctrl+Enter 快速发送）。'),
            canComment ? h('div', { className: 'bib-sync-row', style: { justifyContent: 'flex-end' } },
              h('button', { type: 'button', className: 'bib-btn primary', disabled: busy || !text.trim(), onClick: submit },
                '发表评论')
            ) : null
          ) : null,
          h('div', { className: 'bib-sync-hint', style: { marginTop: 8 } },
            '评论仅保存在协作云端；你的个人批注、固定译文、笔记和阅读状态只留在本地，不会上传。'),
          err ? h('div', { className: 'bib-msg error', style: { marginTop: 8 } }, err) : null,
          h('div', { className: 'bib-dialog-foot' },
            h('button', { type: 'button', className: 'bib-btn', disabled: busy, onClick: onClose }, '关闭')
          )
        )
      )
    }

    // beta.12: multi-user project collaboration (invite others to feed papers
    // into the same BioLit project, with near-real-time cloud sync).
    function SyncDialog({ t, projects, initialProjectId, status, onClose, onDone }) {
      const [sync, setSync] = useState(status || {})
      const [serverUrl, setServerUrl] = useState((status && (status.serverUrl || status.defaultServer)) || '')
      const [name, setName] = useState((status && status.savedName) || '')
      const [password, setPassword] = useState((status && status.savedPassword) || '')
      const [remember, setRemember] = useState(status && status.remember === false ? false : true)
      const [showPassword, setShowPassword] = useState(false)
      const [registerMode, setRegisterMode] = useState(false)
      const [createLocalId, setCreateLocalId] = useState(() => {
        const first = initialProjectId || (projects && projects[0] && projects[0].id) || ''
        return String(first)
      })
      const [createdLocal, setCreatedLocal] = useState(null)
      const [showNewLocal, setShowNewLocal] = useState(false)
      const [newLocalName, setNewLocalName] = useState('')
      const [createName, setCreateName] = useState('')
      const [pushExisting, setPushExisting] = useState(true)
      const [joinCode, setJoinCode] = useState('')
      const [joinLocalId, setJoinLocalId] = useState('')
      const [activeLinkId, setActiveLinkId] = useState(() => String(initialProjectId || ''))
      const [invite, setInvite] = useState(null)
      const [cloudData, setCloudData] = useState(null)
      const [busy, setBusy] = useState(false)
      const [err, setErr] = useState('')
      const [msg, setMsg] = useState('')
      const [tab, setTab] = useState(() => {
        const links = (status && status.projects) || []
        const has = (id) => links.some((x) => String(x.localProjectId) === String(id))
        if (initialProjectId) return has(initialProjectId) ? 'mine' : 'create'
        return links.length ? 'mine' : 'create'
      })
      const [showServerUrl, setShowServerUrl] = useState(false)
      const [manageFor, setManageFor] = useState('')
      const [confirmUnlink, setConfirmUnlink] = useState('')

      // `changed` = true only when the local library/projects actually changed;
      // avoid triggering a full load() on login, logout or viewing invites.
      const run = async (fn, okText, changed) => {
        setBusy(true); setErr(''); setMsg('')
        try {
          const out = await fn()
          if (out && out.status) setSync(out.status)
          const text = okText || (out && out.msg) || ''
          setMsg(text)
          if (onDone) onDone(changed === true)
          return out
        } catch (e) {
          setErr(e.message || String(e))
          if (e && e.status === 401) refresh().catch(() => {})
          return null
        } finally { setBusy(false) }
      }
      const roleLabel = (r) => r === 'owner' ? '创建者' : r === 'admin' ? '管理员' : '只读成员'
      const refresh = async () => {
        const s = await rpc('sync_status', {}, 30000)
        setSync(s || {})
        return s
      }
      const copy = async (text) => {
        if (!text) return
        try {
          if (navigator.clipboard && navigator.clipboard.writeText) {
            await navigator.clipboard.writeText(text)
          } else {
            const ta = document.createElement('textarea')
            ta.value = text
            document.body.appendChild(ta)
            ta.select()
            document.execCommand('copy')
            ta.remove()
          }
          setMsg('已复制到剪贴板')
        } catch { setErr('复制失败，请手动选中复制') }
      }
      const localProjects = (() => {
        const list = [...(projects || [])]
        if (createdLocal && !list.some((x) => String(x.id) === String(createdLocal.id))) list.push(createdLocal)
        return list
      })()
      const linkProjectName = (id) => {
        const p = localProjects.find((x) => String(x.id) === String(id))
        return p ? p.name : '项目 #' + id
      }
      const getPublicServer = () => run(async () => {
        let out
        try {
          out = await rpc('sync_use_public_server', {}, 90000)
        } catch (e) {
          if (/unknown method|404/i.test(String((e && e.message) || ''))) {
            throw new Error('当前运行的插件服务还是旧版本，请重启 BioLit 插件或 DSH 后再点此按钮')
          }
          if (/超时|timeout/i.test(String((e && e.message) || ''))) {
            throw new Error('连接官方同步服务超时（服务可能正在启动），请稍后再点一次')
          }
          throw e
        }
        const url = (out && out.serverUrl) || ''
        if (!url) throw new Error('未获取到官方服务地址')
        setServerUrl(url)
        return { status: out, msg: '已获取 BioLit 官方同步服务地址，连接正常，可直接注册账号' }
      })
      const login = () => run(async () => {
        if (!name.trim() || !password) throw new Error('请填写昵称和密码')
        let s
        try {
          s = await rpc('sync_login', {
            serverUrl: serverUrl.trim(), name: name.trim(), password,
            register: registerMode, remember,
          }, 90000)
        } catch (e) {
          if (/超时|timeout/i.test(String((e && e.message) || ''))) {
            throw new Error('登录超时（同步服务可能正在启动），账号密码已保留，请稍后直接重试')
          }
          throw e
        }
        return { status: s, msg: registerMode ? '协作账号已注册并登录' : '已登录协作账号' }
      })
      const createLocal = () => run(async () => {
        const nm = newLocalName.trim()
        if (!nm) throw new Error('请填写本地项目名称')
        const r = await rpc('create_project', { name: nm }, 60000)
        const pr = r && r.project
        if (!pr) throw new Error('新建本地项目失败')
        setCreatedLocal(pr)
        setCreateLocalId(String(pr.id))
        setCreateName(pr.name)
        setNewLocalName('')
        setShowNewLocal(false)
        return { msg: '已新建本地项目「' + pr.name + '」，可直接创建协作项目' }
      })
      const createCloud = () => run(async () => {
        if (!createLocalId) throw new Error('请先选择一个本地项目')
        const local = localProjects.find((x) => String(x.id) === String(createLocalId))
        const out = await rpc('sync_create_project', {
          localProjectId: Number(createLocalId),
          name: createName.trim() || (local ? local.name : ''),
          pushExisting,
        }, 300000)
        setActiveLinkId(String(out.localProjectId))
        setCreateName('')
        setTab('mine')
        const info = await rpc('sync_invite_info', { localProjectId: Number(out.localProjectId) }, 30000).catch(() => null)
        if (info) { setInvite(info); setActiveLinkId(String(out.localProjectId)) }
        const errs = out.pushErrors || []
        return { status: await refresh(), msg: `已创建协作项目并上传 ${out.pushed} 篇已有论文，把邀请码发给同伴即可` + (errs.length ? `（${errs.length} 篇上传失败，稍后自动重试）` : '') }
      }, undefined, true)
      const joinCloud = () => run(async () => {
        if (!joinCode.trim()) throw new Error('请填写邀请码')
        const out = await rpc('sync_join_project', {
          inviteCode: joinCode.trim(),
          localProjectId: joinLocalId ? Number(joinLocalId) : undefined,
        }, 300000)
        setJoinCode('')
        setActiveLinkId(String(out.localProjectId))
        setTab('mine')
        return { status: await refresh(), msg: `已加入「${out.project.name}」（只读成员），导入 ${out.imported} 篇论文` }
      }, undefined, true)
      const showInvite = (localId) => run(async () => {
        setActiveLinkId(String(localId))
        const info = await rpc('sync_invite_info', { localProjectId: Number(localId) }, 30000)
        setInvite(info)
        return { status: await refresh() }
      })
      const showCloudPapers = (localId) => run(async () => {
        setActiveLinkId(String(localId))
        const data = await rpc('sync_cloud_papers', { localProjectId: Number(localId) }, 60000)
        setCloudData(data)
        return { status: await refresh() }
      })
      const pullOne = (localId) => run(async () => {
        const out = await rpc('sync_pull_project', { localProjectId: Number(localId) }, 300000)
        let pushed = 0
        if (out.canUpload) {
          const pu = await rpc('sync_push_project', { localProjectId: Number(localId) }, 300000)
          pushed = pu.pushed || 0
        }
        const errs = [...(out.errors || [])]
        return { status: await refresh(), msg: `同步完成：新导入 ${out.imported} 篇，上传 ${pushed} 篇，云端共 ${out.total} 篇` + (errs.length ? `（${errs.length} 项失败）` : '') }
      }, undefined, true)
      const setRole = (localId, userId, role) => run(async () => {
        await rpc('sync_set_member_role', { localProjectId: Number(localId), userId, role }, 30000)
        const info = await rpc('sync_invite_info', { localProjectId: Number(localId) }, 30000)
        setInvite(info)
        return { status: await refresh(), msg: '成员权限已更新' }
      })
      const removeMember = (localId, userId, userName) => run(async () => {
        await rpc('sync_remove_member', { localProjectId: Number(localId), userId }, 30000)
        const info = await rpc('sync_invite_info', { localProjectId: Number(localId) }, 30000)
        setInvite(info)
        return { status: await refresh(), msg: `已移除成员「${userName}」` }
      })
      const regenInvite = (localId) => run(async () => {
        await rpc('sync_regenerate_invite', { localProjectId: Number(localId) }, 30000)
        const info = await rpc('sync_invite_info', { localProjectId: Number(localId) }, 30000)
        setInvite(info)
        return { status: await refresh(), msg: '邀请码已重置，旧邀请码立即失效' }
      })
      // beta.13: unfollow a collaboration locally. Local papers/notes and the
      // cloud project are left untouched; only this device's link is removed.
      const unlink = (localId) => run(async () => {
        await rpc('sync_unlink_project', { localProjectId: Number(localId) }, 30000)
        setConfirmUnlink('')
        setInvite(null)
        setCloudData(null)
        setManageFor('')
        return { status: await refresh(), msg: '已解除该协作关联，本地论文和批注不受影响' }
      })
      const loggedIn = Boolean(sync.loggedIn)
      const links = sync.projects || []

      return h('div', { className: 'bib-mask', onClick: (e) => { if (e.target === e.currentTarget && !busy) onClose() } },
        h('div', { className: 'bib-dialog bib-sync-dialog', onClick: (e) => e.stopPropagation() },
          h('div', { className: 'bib-sync-head' },
            h('div', { className: 'bib-sync-logo' }, '🌐'),
            h('div', { className: 'bib-sync-head-text' },
              h('h3', null, '项目协作'),
              h('p', { className: 'bib-sync-hint' }, '邀请同伴一起给项目投喂论文，新增论文会自动同步到各自本地库。')
            ),
            h('div', { className: 'bib-sync-head-actions' },
              loggedIn ? h('button', { type: 'button', className: 'bib-btn small', title: sync.serverUrl || '', onClick: () => setShowServerUrl((v) => !v) }, '服务信息') : null,
              loggedIn ? h('button', { type: 'button', className: 'bib-btn small', disabled: busy, onClick: () => run(async () => ({
                status: await rpc('sync_logout', {}, 30000), msg: '已退出协作账号',
              })) }, '退出登录') : null,
              h('button', { type: 'button', className: 'bib-sync-close', title: '关闭', disabled: busy, onClick: onClose }, '×')
            )
          ),
          loggedIn
            ? h('div', null,
                h('div', { className: 'bib-sync-statusbar' },
                  h('span', { className: 'bib-sync-badge' }, '已登录：' + sync.userName),
                  h('label', { className: 'bib-sync-inline' },
                    h('input', {
                      type: 'checkbox', checked: sync.autoPull !== false,
                      onChange: (e) => run(async () => ({
                        status: await rpc('sync_set_auto', { enabled: e.target.checked }, 30000),
                        msg: e.target.checked ? '已开启自动同步（约 20 秒一次）' : '已关闭自动同步',
                      })),
                    }), '自动同步'),
                  h('span', { className: 'bib-sync-spacer' }),
                  h('button', { type: 'button', className: 'bib-btn small primary', disabled: busy, onClick: () => run(async () => {
                    const out = await rpc('sync_all', {}, 300000)
                    const results = out.results || []
                    const fail = results.reduce((n, r) => n + (r.errors || []).length + (r.error ? 1 : 0), 0)
                    const imp = results.reduce((n, r) => n + (r.imported || 0), 0)
                    const pushed = results.reduce((n, r) => n + (r.pushed || 0), 0)
                    return { status: await refresh(), msg: `已同步 ${results.length} 个协作项目（导入 ${imp} 篇、上传 ${pushed} 篇）` + (fail ? `，${fail} 项失败，请稍后重试` : '') }
                  }, undefined, true) }, '↻ 立即同步'),
                  showServerUrl ? h('div', { className: 'bib-sync-server-note' },
                    '同步服务：' + (sync.serverUrl || '未设置')) : null
                ),
                h('div', { className: 'bib-sync-tabs' },
                  h('button', { type: 'button', className: 'bib-sync-tab' + (tab === 'create' ? ' active' : ''), onClick: () => setTab('create') }, '发起协作'),
                  h('button', { type: 'button', className: 'bib-sync-tab' + (tab === 'join' ? ' active' : ''), onClick: () => setTab('join') }, '加入协作'),
                  h('button', { type: 'button', className: 'bib-sync-tab' + (tab === 'mine' ? ' active' : ''), onClick: () => setTab('mine') }, '我的协作 (' + links.length + ')')
                ),
                h('div', { className: 'bib-sync-body' },
                  tab === 'create'
                    ? h('div', { className: 'bib-sync-form-card' },
                        h('h4', null, '发起协作'),
                        h('p', { className: 'bib-sync-hint' }, '选一个本地项目，创建后把邀请码发给同伴。'),
                        h('div', { className: 'bib-field' },
                          h('div', { className: 'bib-sync-row', style: { justifyContent: 'space-between', marginTop: 0 } },
                            h('label', { style: { marginBottom: 0 } }, '本地项目'),
                            h('button', {
                              type: 'button', className: 'bib-btn small', disabled: busy,
                              onClick: () => setShowNewLocal((v) => !v),
                            }, showNewLocal ? '收起' : '＋ 新建本地项目')
                          ),
                          showNewLocal ? h('div', { className: 'bib-sync-row' },
                            h('input', {
                              className: 'bib-input', style: { flex: '1 1 260px' },
                              value: newLocalName, placeholder: '输入新本地项目名称，例如：衰老机制文献共读',
                              onChange: (e) => setNewLocalName(e.target.value),
                              onKeyDown: (e) => { if (e.key === 'Enter') createLocal() },
                            }),
                            h('button', {
                              type: 'button', className: 'bib-btn primary small', disabled: busy || !newLocalName.trim(),
                              onClick: createLocal,
                            }, '新建'),
                            h('button', {
                              type: 'button', className: 'bib-btn small', disabled: busy,
                              onClick: () => { setShowNewLocal(false); setNewLocalName('') },
                            }, '取消')
                          ) : null,
                          h('select', {
                            className: 'bib-input', value: createLocalId,
                            onChange: (e) => {
                              const id = e.target.value
                              setCreateLocalId(id)
                              const p = localProjects.find((x) => String(x.id) === id)
                              if (!createName && p) setCreateName(p.name)
                            },
                          }, localProjects.map((p) => h('option', { key: p.id, value: String(p.id) }, p.name)))
                        ),
                        h('div', { className: 'bib-sync-row', style: { gap: 16 } },
                          h('label', { className: 'bib-sync-inline' },
                            h('input', { type: 'checkbox', checked: pushExisting, onChange: (e) => setPushExisting(e.target.checked) }),
                            '同时上传已有论文（含 PDF）'),
                          h('details', { className: 'bib-sync-details' },
                            h('summary', null, '自定义协作名称'),
                            h('div', { style: { marginTop: 6, maxWidth: 320 } },
                              h('input', {
                                className: 'bib-input', value: createName, placeholder: '留空则沿用本地项目名称',
                                onChange: (e) => setCreateName(e.target.value),
                              })
                            )
                          )
                        ),
                        h('div', { className: 'bib-sync-form-foot' },
                          h('button', { type: 'button', className: 'bib-btn primary', disabled: busy || !createLocalId, onClick: createCloud },
                            '创建协作项目')
                        )
                      )
                    : tab === 'join'
                      ? h('div', { className: 'bib-sync-form-card' },
                          h('h4', null, '加入协作'),
                          h('p', { className: 'bib-sync-hint' }, '输入同伴发来的 8 位邀请码，加入后论文自动同步到你的本地库。'),
                          h('div', { className: 'bib-field' },
                            h('label', null, '邀请码'),
                            h('input', {
                              className: 'bib-input', value: joinCode, placeholder: '8 位邀请码，例如 A7K9M2QX',
                              style: { letterSpacing: '.1em', fontSize: 15 },
                              onChange: (e) => setJoinCode(e.target.value.toUpperCase()),
                              onKeyDown: (e) => { if (e.key === 'Enter') joinCloud() },
                            })
                          ),
                          h('details', { className: 'bib-sync-details' },
                            h('summary', null, '加入现有本地项目（默认自动新建同名项目）'),
                            h('div', { style: { marginTop: 6, maxWidth: 360 } },
                              h('select', {
                                className: 'bib-input', value: joinLocalId,
                                onChange: (e) => setJoinLocalId(e.target.value),
                              },
                                h('option', { value: '' }, '自动新建同名本地项目'),
                                localProjects.map((p) => h('option', { key: p.id, value: String(p.id) }, '加入现有：' + p.name))
                              )
                            )
                          ),
                          h('div', { className: 'bib-sync-form-foot' },
                            h('button', { type: 'button', className: 'bib-btn primary', disabled: busy || !joinCode.trim(), onClick: joinCloud },
                              '加入并同步')
                          )
                        )
                      : h('div', { className: 'bib-sync-panel' },
                          h('div', { className: 'bib-sync-panel-title' },
                            h('h4', null, '我的协作（' + links.length + '）'),
                            h('details', { className: 'bib-sync-details' },
                              h('summary', null, '权限说明'),
                              h('div', { className: 'bib-sync-hint', style: { marginTop: 6, maxWidth: 420 } },
                                '权限：创建者（管理成员与项目）＞ 管理员（上传论文、发表/删除评论）＞ 只读成员（阅读论文与评论、下载 PDF）。')
                            )
                          ),
                          links.length ? links.map((lk) => h('div', {
                            key: lk.localProjectId, className: 'bib-sync-link',
                          },
                            h('div', { className: 'bib-sync-card-head' },
                              h('div', null,
                                h('div', { className: 'bib-sync-card-title' },
                                  h('strong', null, linkProjectName(lk.localProjectId)),
                                  h('span', { className: 'bib-role-badge ' + (lk.myRole === 'owner' ? 'owner' : lk.canUpload ? 'admin' : '') },
                                    roleLabel(lk.myRole))
                                ),
                                h('div', { className: 'bib-sync-item-meta', style: { marginTop: 5 } },
                                  '↔ ' + lk.cloudProjectName + (lk.canUpload === false ? ' · 只读，不上传本地论文' : ''))
                              ),
                              h('span', { className: 'bib-sync-card-stats' }, '已导入 ' + lk.importedCount + ' 篇')
                            ),
                            lk.invalid ? h('div', { className: 'bib-sync-hint', style: { margin: '8px 0 0' } },
                              '⚠ 该云端协作项目已不存在，请解除关联后重新发起或加入；本地论文与批注不会被删除。') : null,
                            h('div', { className: 'bib-sync-card-actions' },
                              !lk.invalid ? h('button', { type: 'button', className: 'bib-btn small', disabled: busy, onClick: () => showInvite(lk.localProjectId) }, '🔗 邀请与成员') : null,
                              !lk.invalid ? h('button', { type: 'button', className: 'bib-btn small', disabled: busy, onClick: () => showCloudPapers(lk.localProjectId) }, '📄 云端投稿') : null,
                              !lk.invalid ? h('button', { type: 'button', className: 'bib-btn small', disabled: busy, onClick: () => pullOne(lk.localProjectId) }, '↻ 同步此项目') : null,
                              !lk.invalid && invite && invite.myRole === 'owner' && String(activeLinkId) === String(lk.localProjectId)
                                ? h('button', {
                                    type: 'button', className: 'bib-btn small',
                                    disabled: busy,
                                    onClick: () => setManageFor((v) => String(v) === String(lk.localProjectId) ? '' : String(lk.localProjectId)),
                                  }, manageFor === String(lk.localProjectId) ? '收起成员管理' : '👥 管理成员')
                                : null,
                              confirmUnlink === String(lk.localProjectId)
                                ? h('button', {
                                    type: 'button', className: 'bib-btn small bib-danger', disabled: busy,
                                    onClick: () => unlink(lk.localProjectId),
                                  }, '确认解除（仅本地）')
                                : h('button', {
                                    type: 'button', className: 'bib-btn small' + (lk.invalid ? ' bib-danger' : ''), disabled: busy,
                                    onClick: () => setConfirmUnlink(String(lk.localProjectId)),
                                  }, '解除协作')
                            ),
                            invite && String(activeLinkId) === String(lk.localProjectId)
                              ? h('div', { className: 'bib-sync-invite-panel' },
                                  h('div', { className: 'bib-sync-invite-top' },
                                    h('div', { className: 'bib-sync-hint', style: { margin: 0 } }, '把邀请码或邀请链接发给同伴，对方在「加入协作」中粘贴即可（新成员默认是只读）：'),
                                    h('div', { className: 'bib-sync-hint', style: { margin: 0 } }, '协作成员（' + invite.members.length + '）· 云端论文 ' + invite.paperCount + ' 篇')
                                  ),
                                  h('div', { className: 'bib-sync-invite-code' },
                                    h('span', { className: 'bib-sync-code' }, invite.inviteCode || '仅创建者/管理员可见'),
                                    invite.inviteCode ? h('button', { type: 'button', className: 'bib-btn small', onClick: () => copy(invite.inviteCode) }, '复制邀请码') : null,
                                    invite.inviteUrl ? h('button', { type: 'button', className: 'bib-btn small', onClick: () => copy(invite.inviteUrl) }, '复制邀请链接') : null,
                                    invite.myRole === 'owner' ? h('button', { type: 'button', className: 'bib-btn small bib-danger', disabled: busy, onClick: () => regenInvite(lk.localProjectId) }, '重置邀请码') : null
                                  ),
                                  manageFor === String(lk.localProjectId) && invite.myRole === 'owner'
                                    ? h('div', { style: { marginTop: 12, paddingTop: 8, borderTop: '1px solid var(--bib-paper-line)' } },
                                        (invite.members || []).map((m) => h('div', { key: m.userId, className: 'bib-member-row' },
                                          h('span', { className: 'bib-member-name' }, m.name + (m.userId === invite.ownerId ? '（你）' : '')),
                                          h('span', { className: 'bib-role-badge ' + (m.role === 'owner' ? 'owner' : m.role === 'admin' ? 'admin' : '') }, roleLabel(m.role)),
                                          m.role !== 'owner' ? h('button', {
                                            type: 'button', className: 'bib-btn small', disabled: busy,
                                            onClick: () => setRole(lk.localProjectId, m.userId, m.role === 'admin' ? 'member' : 'admin'),
                                          }, m.role === 'admin' ? '降为只读' : '设为管理员') : null,
                                          m.role !== 'owner' ? h('button', {
                                            type: 'button', className: 'bib-btn small bib-danger', disabled: busy,
                                            onClick: () => removeMember(lk.localProjectId, m.userId, m.name),
                                          }, '移除') : null
                                        ))
                                      ) : null
                                ) : null,
                            cloudData && String(activeLinkId) === String(lk.localProjectId)
                              ? h('div', { className: 'bib-sync-list', style: { marginTop: 12 } },
                                  (cloudData.papers || []).length ? cloudData.papers.map((p) => h('div', { key: p.id, className: 'bib-sync-item' },
                                    h('div', null,
                                      h('strong', null, p.title || '(无标题)'),
                                      h('div', { className: 'bib-sync-item-meta' },
                                        (p.contributorName || '') + ' · ' + (p.year || '年份未知') +
                                        (p.hasPdf ? '' : ' · 缺少 PDF，仅保存在云端') +
                                        (p.localUid ? ' · 已入本地库' : ''))
                                    )
                                  )) : h('div', { className: 'bib-sync-item' }, '云端还没有论文，邀请同伴来投喂吧')
                                ) : null
                          )) : h('div', { className: 'bib-sync-section' },
                              h('p', { className: 'bib-sync-hint', style: { margin: '0 0 10px' } }, '还没有协作项目，从下面选一个开始：'),
                              h('div', { className: 'bib-sync-row', style: { marginTop: 0 } },
                                h('button', { type: 'button', className: 'bib-btn primary small', onClick: () => setTab('create') }, '发起协作'),
                                h('button', { type: 'button', className: 'bib-btn small', onClick: () => setTab('join') }, '用邀请码加入')
                              )
                            )
                        )
                )
              )
            : h('div', { className: 'bib-sync-body' },
                h('div', { className: 'bib-sync-form-card' },
                  h('h4', null, '登录协作账号'),
                  h('p', { className: 'bib-sync-hint' }, '登录后即可发起协作或加入同伴的项目，所有论文自动同步到各自本地库。'),
                  h('div', { className: 'bib-sync-login-grid' },
                    h('div', { className: 'bib-sync-login-col' },
                      h('div', { className: 'bib-field' },
                        h('div', { className: 'bib-sync-row', style: { justifyContent: 'space-between', marginTop: 0 } },
                          h('label', null, '同步服务地址'),
                          h('button', { type: 'button', className: 'bib-btn small primary', disabled: busy, onClick: getPublicServer }, '一键获取服务地址')
                        ),
                        h('input', {
                          className: 'bib-input', value: serverUrl, placeholder: '留空后点击右侧按钮，或由项目创建者提供服务地址',
                          onChange: (e) => setServerUrl(e.target.value),
                        }),
                        h('div', { className: 'bib-sync-hint' },
                          '没有服务器？点「一键获取服务地址」自动使用 BioLit 官方公共同步服务；公共服务请勿投喂涉密或敏感论文。')
                      )
                    ),
                    h('div', { className: 'bib-sync-login-col' },
                      h('div', { className: 'bib-field' },
                        h('label', null, '昵称'),
                        h('input', {
                          className: 'bib-input', value: name, placeholder: '团队内唯一昵称', autoFocus: true,
                          onChange: (e) => setName(e.target.value),
                          onKeyDown: (e) => { if (e.key === 'Enter') login() },
                        })
                      ),
                      h('div', { className: 'bib-field' },
                        h('label', null, '密码（至少 6 位）'),
                        h('div', { className: 'bib-pw-wrap' },
                          h('input', {
                            className: 'bib-input', type: showPassword ? 'text' : 'password',
                            value: password, placeholder: '密码',
                            onChange: (e) => setPassword(e.target.value),
                            onKeyDown: (e) => { if (e.key === 'Enter') login() },
                          }),
                          h('button', {
                            type: 'button', className: 'bib-pw-eye',
                            title: showPassword ? '隐藏密码' : '显示密码',
                            'aria-label': showPassword ? '隐藏密码' : '显示密码',
                            onClick: () => setShowPassword((v) => !v),
                          },
                            showPassword
                              ? h('svg', { width: 16, height: 16, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round', strokeLinejoin: 'round' },
                                  h('path', { d: 'M3 3l18 18' }),
                                  h('path', { d: 'M10.6 5.7A9.6 9.6 0 0 1 12 5.5c6.2 0 10 6.5 10 6.5a16.8 16.8 0 0 1-3.3 4.1' }),
                                  h('path', { d: 'M6.4 6.9A16.7 16.7 0 0 0 2 12s3.8 6.5 10 6.5c1.5 0 2.8-.3 4-.9' }),
                                  h('path', { d: 'M9.9 9.9a2.8 2.8 0 0 0 4.2 4.2' })
                                )
                              : h('svg', { width: 16, height: 16, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round', strokeLinejoin: 'round' },
                                  h('path', { d: 'M2 12s3.8-6.5 10-6.5S22 12 22 12s-3.8 6.5-10 6.5S2 12 2 12z' }),
                                  h('circle', { cx: 12, cy: 12, r: 2.8 })
                                )
                          )
                        )
                      ),
                      h('div', { className: 'bib-sync-row' },
                        h('label', { className: 'bib-sync-inline' },
                          h('input', {
                            type: 'checkbox', checked: remember,
                            onChange: (e) => setRemember(e.target.checked),
                          }), '记住昵称和密码'),
                        h('span', { className: 'bib-sync-hint', style: { margin: 0 } }, '仅保存在本机，下次免输入')
                      ),
                      h('div', { className: 'bib-sync-form-foot' },
                        h('button', { type: 'button', className: 'bib-btn primary', disabled: busy, onClick: login },
                          registerMode ? '注册并登录' : '登录'),
                        h('button', { type: 'button', className: 'bib-btn', disabled: busy, onClick: () => setRegisterMode((v) => !v) },
                          registerMode ? '已有账号？去登录' : '第一次使用？注册账号')
                      )
                    )
                  )
                )
              ),
          h('div', { className: 'bib-sync-foot' },
            err ? h('div', { className: 'bib-msg error' }, err) : null,
            msg ? h('div', { className: 'bib-msg ok' }, msg) : null,
            h('a', {
              href: withShareCode((status && status.serverUrl) || DEFAULT_SYNC_SERVER, '/admin'),
              target: '_blank', rel: 'noopener noreferrer',
              title: '协作服务管理后台（需管理员口令）',
              style: { marginRight: 'auto', fontSize: 11, color: 'var(--dsw-alias-text-secondary)', textDecoration: 'none' },
            }, '服务管理后台 ↗'),
            h('button', { type: 'button', className: 'bib-btn', disabled: busy, onClick: onClose }, '关闭')
          )
        )
      )
    }

    function ProjectEditDialog({ project, onClose, onDone, t }) {
      const [name, setName] = useState((project && project.name) || '')
      const [desc, setDesc] = useState((project && project.description) || '')
      const [busy, setBusy] = useState(false)
      const [err, setErr] = useState('')
      const submit = async () => {
        if (!name.trim()) { setErr(t('projectName')); return }
        setBusy(true); setErr('')
        try {
          const args = project
            ? { id: project.id, name: name.trim(), description: desc.trim() }
            : { name: name.trim(), description: desc.trim() }
          const r = await rpc(project ? 'update_project' : 'create_project', args, 60000)
          onDone(project
            ? t('projectUpdatedMsg', { name: r.project.name })
            : t('projectCreatedMsg', { name: r.project.name }), r.project)
        } catch (e) { setErr(e.message || String(e)) }
        finally { setBusy(false) }
      }
      return h('div', { className: 'bib-mask', onClick: (e) => { if (e.target === e.currentTarget && !busy) onClose() } },
        h('div', { className: 'bib-dialog', onClick: (e) => e.stopPropagation() },
          h('h3', null, project ? t('projectEditTitle') : t('projectCreateTitle')),
          h('div', { className: 'bib-field' },
            h('label', null, t('projectName')),
            h('input', {
              className: 'bib-input', value: name, placeholder: t('projectName'), autoFocus: true,
              onChange: (e) => setName(e.target.value),
              onKeyDown: (e) => { if (e.key === 'Enter') submit() },
            })
          ),
          h('div', { className: 'bib-field' },
            h('label', null, t('projectDesc')),
            h('textarea', {
              className: 'bib-textarea', style: { minHeight: 76 }, value: desc,
              onChange: (e) => setDesc(e.target.value),
            })
          ),
          err ? h('div', { className: 'bib-msg error' }, err) : null,
          h('div', { className: 'bib-dialog-foot' },
            h('button', { type: 'button', className: 'bib-btn', onClick: onClose }, t('close')),
            h('button', { type: 'button', className: 'bib-btn primary', disabled: busy, onClick: submit },
              project ? t('projectSave') : t('projectCreate'))
          )
        )
      )
    }

    function ProjectPickDialog({ paper, projects, onClose, onDone, t }) {
      const [picked, setPicked] = useState(() => {
        const m = {}
        ;(projects || []).forEach((pr) => { m[pr.id] = (pr.uids || []).includes(paper.uid) })
        return m
      })
      const [newName, setNewName] = useState('')
      const [busy, setBusy] = useState(false)
      const [err, setErr] = useState('')
      const apply = async () => {
        setBusy(true); setErr('')
        try {
          const names = []
          for (const pr of (projects || [])) {
            const want = !!picked[pr.id]
            const had = (pr.uids || []).includes(paper.uid)
            if (want && !had) {
              await rpc('add_project_papers', { id: pr.id, uids: [paper.uid] }, 60000)
              names.push(pr.name)
            } else if (!want && had) {
              await rpc('remove_project_paper', { id: pr.id, uid: paper.uid }, 60000)
            }
          }
          const nn = newName.trim()
          if (nn) {
            const created = await rpc('create_project', { name: nn }, 60000)
            await rpc('add_project_papers', { id: created.project.id, uids: [paper.uid] }, 60000)
            names.push(created.project.name)
          }
          onDone(names.length ? t('projectUpdatedPapers', { name: names.join('、') }) : '')
        } catch (e) { setErr(e.message || String(e)) }
        finally { setBusy(false) }
      }
      return h('div', { className: 'bib-mask', onClick: (e) => { if (e.target === e.currentTarget && !busy) onClose() } },
        h('div', { className: 'bib-dialog', onClick: (e) => e.stopPropagation() },
          h('h3', null, t('projectPickTitle')),
          h('p', { className: 'bib-hint' }, t('projectPickHint')),
          h('div', { className: 'bib-pick-list' },
            (projects || []).length ? (projects || []).map((pr) => h('div', { key: pr.id, className: 'bib-pick-row' },
              h('label', null,
                h('input', {
                  type: 'checkbox', checked: !!picked[pr.id],
                  onChange: (e) => setPicked((prev) => ({ ...prev, [pr.id]: e.target.checked })),
                }),
                h('div', { className: 'bib-pick-name' },
                  h('div', { style: { fontWeight: 600 } }, pr.name),
                  pr.description ? h('div', { className: 'bib-pick-meta' }, pr.description) : null
                ),
                h('span', { className: 'bib-count' }, pr.paper_count)
              )
            )) : h('div', { className: 'bib-empty' }, t('viewProjects'))
          ),
          h('div', { className: 'bib-field', style: { marginTop: 12, marginBottom: 0 } },
            h('label', null, t('projectNewInline')),
            h('input', {
              className: 'bib-input', value: newName, placeholder: t('projectNewPlaceholder'),
              onChange: (e) => setNewName(e.target.value),
              onKeyDown: (e) => { if (e.key === 'Enter') apply() },
            })
          ),
          err ? h('div', { className: 'bib-msg error' }, err) : null,
          h('div', { className: 'bib-dialog-foot' },
            h('button', { type: 'button', className: 'bib-btn', onClick: onClose }, t('close')),
            h('button', { type: 'button', className: 'bib-btn primary', disabled: busy, onClick: apply }, t('projectApply'))
          )
        )
      )
    }

    function ProjectAddPapersDialog({ project, allPapers, onClose, onDone, t }) {
      const [q, setQ] = useState('')
      const [picked, setPicked] = useState([])
      const [busy, setBusy] = useState(false)
      const [err, setErr] = useState('')
      const inProject = useMemo(() => new Set(project.uids || []), [project])
      const shown = useMemo(() => {
        const k = q.trim().toLowerCase()
        const list = (allPapers || []).filter((p) => !k ||
          [p.title, p.authors, p.doi, p.primary_category, (p.tags || []).join(' ')].join(' ').toLowerCase().includes(k))
        return list.slice(0, 150)
      }, [allPapers, q])
      const toggle = (uid) => setPicked((prev) => prev.includes(uid) ? prev.filter((u) => u !== uid) : prev.concat(uid))
      const selectFiltered = () => {
        const extra = shown.map((p) => p.uid).filter((u) => !inProject.has(u))
        setPicked((prev) => Array.from(new Set(prev.concat(extra))))
      }
      const submit = async () => {
        const uids = picked.filter((u) => !inProject.has(u))
        if (!uids.length) { onDone(''); return }
        setBusy(true); setErr('')
        try {
          await rpc('add_project_papers', { id: project.id, uids }, 60000)
          onDone(t('projectUpdatedPapers', { name: project.name }))
        } catch (e) { setErr(e.message || String(e)) }
        finally { setBusy(false) }
      }
      return h('div', { className: 'bib-mask', onClick: (e) => { if (e.target === e.currentTarget && !busy) onClose() } },
        h('div', { className: 'bib-dialog', onClick: (e) => e.stopPropagation() },
          h('h3', null, t('projectAddPapersTitle') + '：' + project.name),
          h('div', { className: 'bib-child-row' },
            h('input', {
              className: 'bib-input', placeholder: t('projectFilterPlaceholder'), value: q,
              onChange: (e) => setQ(e.target.value),
            }),
            h('button', { type: 'button', className: 'bib-btn small', onClick: selectFiltered }, t('projectSelectAll'))
          ),
          h('div', { className: 'bib-gloss-meta' }, t('projectSelected', { n: picked.length })),
          err ? h('div', { className: 'bib-msg error' }, err) : null,
          h('div', { className: 'bib-pick-list' },
            shown.length ? shown.map((p) => {
              const already = inProject.has(p.uid)
              return h('div', { key: p.uid, className: 'bib-pick-row' },
                h('label', null,
                  h('input', {
                    type: 'checkbox', disabled: already,
                    checked: already || picked.includes(p.uid),
                    onChange: () => toggle(p.uid),
                  }),
                  h('div', { className: 'bib-pick-name' },
                    h('div', { style: { fontWeight: 600 } }, p.title || p.uid),
                    h('div', { className: 'bib-pick-meta' },
                      [p.authors, p.year, p.primary_category].filter(Boolean).join(' · ') + (already ? ' · ' + t('projectAlreadyIn') : ''))
                  )
                )
              )
            }) : h('div', { className: 'bib-empty' }, '—')
          ),
          h('div', { className: 'bib-dialog-foot' },
            h('button', { type: 'button', className: 'bib-btn', onClick: onClose }, t('close')),
            h('button', { type: 'button', className: 'bib-btn primary', disabled: busy || !picked.length, onClick: submit }, t('projectApply'))
          )
        )
      )
    }

    function SettingsDialog({ t, onClose, onRuntimeInstalled }) {
      const [loading, setLoading] = useState(true)
      const [err, setErr] = useState('')
      const [savedMsg, setSavedMsg] = useState('')
      const [saving, setSaving] = useState(false)
      const [settings, setSettings] = useState(null)
      const [llmOptions, setLlmOptions] = useState({ providers: [], current: null })
      const [status, setStatus] = useState(null)
      const [testResult, setTestResult] = useState(null)
      const [testing, setTesting] = useState(false)
      const [downloading, setDownloading] = useState(false)
      const [downloadErr, setDownloadErr] = useState('')
      const [runtimeInfo, setRuntimeInfo] = useState(null)
      const [runtimeDownloading, setRuntimeDownloading] = useState(false)
      const [runtimeErr, setRuntimeErr] = useState('')
      const [sourceUrl, setSourceUrl] = useState('')
      const [sourceMirrors, setSourceMirrors] = useState('')
      const [sourceSaving, setSourceSaving] = useState(false)
      const [sourceMsg, setSourceMsg] = useState('')
      const [apiKeyInput, setApiKeyInput] = useState('')
      const [clearKey, setClearKey] = useState(false)
      const [mode, setMode] = useState('off')
      const [baseUrl, setBaseUrl] = useState('')
      const [modelName, setModelName] = useState('')
      const [localModel, setLocalModel] = useState('Xenova/multilingual-e5-small')
      const [mirrorUrl, setMirrorUrl] = useState('https://hf-mirror.com/')
      const [fastChoice, setFastChoice] = useState('')
      const [readingChoice, setReadingChoice] = useState('')
      const [themeChoice, setThemeChoice] = useState(() => {
        try { return (window.localStorage && window.localStorage.getItem(THEME_KEY)) || 'dailan' } catch { return 'dailan' }
      })
      const [themeOpen, setThemeOpen] = useState(false)
      const [updateCheck, setUpdateCheck] = useState(null)
      const tRef = useRef(t)
      tRef.current = t

      const applySettings = (s) => {
        if (!s) return
        setSettings(s)
        if (s.theme) setThemeChoice(applyTheme(s.theme))
        const em = s.embedding || {}
        setMode(em.mode || 'off')
        setBaseUrl(em.baseUrl || '')
        setModelName(em.model || '')
        setLocalModel(em.localModel || 'Xenova/multilingual-e5-small')
        setMirrorUrl(em.mirrorUrl || 'https://hf-mirror.com/')
        const models = s.models || {}
        const fm = models.fast || {}
        const rm = models.reading || {}
        setFastChoice(fm.provider && fm.model ? fm.provider + '\t' + fm.model : '')
        setReadingChoice(rm.provider && rm.model ? rm.provider + '\t' + rm.model : '')
        const rs = s.runtimeSource || {}
        setSourceUrl(rs.url || '')
        setSourceMirrors((rs.mirrors || []).join('\n'))
      }
      const refreshStatus = useCallback(async () => {
        try {
          const st = await rpc('get_embedding_status', {}, 20000)
          setStatus(st)
          return st
        } catch { return null }
      }, [])
      const refreshRuntime = useCallback(async () => {
        try {
          const r = await rpc('runtime_status', {}, 20000)
          setRuntimeInfo(r)
          return r
        } catch { return null }
      }, [])
      const downloadRuntime = async () => {
        setRuntimeErr('')
        setSourceMsg('')
        setRuntimeDownloading(true)
        try {
          await rpc('download_runtime', {}, 3600000)
          await refreshRuntime()
          if (onRuntimeInstalled) await onRuntimeInstalled()
        } catch (e) {
          setRuntimeErr(e.message || String(e))
        } finally {
          setRuntimeDownloading(false)
        }
      }
      useEffect(() => {
        if (!runtimeDownloading) return
        let alive = true
        let timer = null
        const tick = async () => {
          try {
            const r = await rpc('runtime_status', {}, 20000)
            if (alive && r) setRuntimeInfo(r)
          } catch { /* transient poll error while the long download RPC is in flight */ }
          if (alive) timer = setTimeout(tick, 500)
        }
        tick()
        return () => { alive = false; if (timer) clearTimeout(timer) }
      }, [runtimeDownloading])
      const saveRuntimeSource = async () => {
        setSourceMsg('')
        setSourceSaving(true)
        try {
          const mirrors = sourceMirrors.split(/[\n,;]+/).map((x) => x.trim()).filter(Boolean)
          await rpc('set_settings', { runtimeSource: { url: sourceUrl.trim(), mirrors } }, 15000)
          await refreshRuntime()
          setSourceMsg(t('runtimeSourceSaved', { count: mirrors.length }))
        } catch (e) {
          setSourceMsg(t('runtimeSourceFail', { error: (e && e.message) || String(e) }))
        } finally {
          setSourceSaving(false)
        }
      }
      useEffect(() => {
        let alive = true
        ;(async () => {
          try {
            const [s, opts] = await Promise.all([
              rpc('get_settings', {}, 15000),
              rpc('get_llm_options', {}, 20000).catch(() => ({ providers: [], current: null })),
            ])
            if (!alive) return
            applySettings(s)
            setLlmOptions(opts || { providers: [], current: null })
            await Promise.all([refreshStatus(), refreshRuntime()])
          } catch (e) {
            if (alive) setErr(e.message || String(e))
          } finally {
            if (alive) setLoading(false)
          }
        })()
        return () => { alive = false }
      }, [refreshStatus, refreshRuntime])
      const downloadState = status && status.local && status.local.download ? status.local.download.state : 'idle'
      useEffect(() => {
        if (!downloading && !['downloading', 'loading'].includes(downloadState)) return
        let alive = true
        const timer = setInterval(async () => {
          try {
            const st = await rpc('get_embedding_status', {}, 20000)
            if (!alive) return
            setStatus(st)
            const dl = st && st.local && st.local.download
            if (dl && dl.state === 'ready') setDownloading(false)
            if (dl && dl.state === 'error') { setDownloading(false); setDownloadErr(dl.error || 'download failed') }
          } catch { /* ignore transient poll errors */ }
        }, 800)
        return () => { alive = false; clearInterval(timer) }
      }, [downloading, downloadState])
      const save = async () => {
        setSaving(true); setErr(''); setSavedMsg('')
        try {
          const [fastProvider, fastModel] = fastChoice ? fastChoice.split('\t') : ['', '']
          const [readingProvider, readingModel] = readingChoice ? readingChoice.split('\t') : ['', '']
          const s = await rpc('set_settings', {
            theme: themeChoice,
            models: {
              fast: { provider: fastProvider, model: fastModel },
              reading: { provider: readingProvider, model: readingModel },
            },
          }, 20000)
          applySettings(s)
          applyTheme(s && s.theme ? s.theme : themeChoice)
          setApiKeyInput('')
          setClearKey(false)
          setSavedMsg(tRef.current('settingsSaved'))
          await refreshStatus()
        } catch (e) { setErr(e.message || String(e)) } finally { setSaving(false) }
      }
      const test = async () => {
        setTesting(true); setTestResult(null)
        try {
          const emb = { mode, baseUrl, model: modelName, localModel, mirrorUrl }
          if (apiKeyInput) emb.apiKey = apiKeyInput
          const r = await rpc('test_embedding', { embedding: emb }, 180000)
          setTestResult(r || { ok: false, message: 'unknown' })
        } catch (e) {
          setTestResult({ ok: false, message: e.message || String(e) })
        } finally { setTesting(false) }
      }
      const download = async () => {
        setDownloadErr(''); setDownloading(true)
        try {
          await rpc('download_local_model', { embedding: { localModel, mirrorUrl } }, 3600000)
          setDownloading(false)
          await refreshStatus()
        } catch (e) {
          setDownloading(false)
          setDownloadErr(e.message || String(e))
        }
      }
      const remove = async () => {
        setDownloadErr('')
        try {
          await rpc('remove_local_model', {}, 60000)
          await refreshStatus()
        } catch (e) { setDownloadErr(e.message || String(e)) }
      }
      const checkUpdate = async () => {
        setUpdateCheck({ state: 'checking' })
        const rel = await fetchLatestRelease(DEFAULT_SYNC_SERVER)
        if (!rel) {
          setUpdateCheck({ state: 'error' })
          return
        }
        const newer = isNewerVersion(rel.version, VERSION)
        setUpdateCheck({ state: newer ? 'newer' : 'current', rel })
      }
      const flatModels = []
      for (const p of (llmOptions.providers || [])) {
        for (const m of (p.models || [])) {
          flatModels.push({
            value: p.id + '\t' + m.id,
            label: p.id + ' / ' + (m.name || m.id) + (m.reasoning ? (m.reasoningOff ? t('reasoningOffBadge') : t('reasoningBadge')) : ''),
          })
        }
      }
      const hasChoice = (choice) => choice && flatModels.some((x) => x.value === choice)
      const fastSaved = fastChoice && !hasChoice(fastChoice) ? fastChoice : null
      const readingSaved = readingChoice && !hasChoice(readingChoice) ? readingChoice : null
      const cur = llmOptions.current
      const curTheme = THEME_LIST.find((x) => x.id === themeChoice) || THEME_LIST[1]
      const rd = runtimeInfo && runtimeInfo.download
      const rdPct = rd && typeof rd.percent === 'number' ? Math.max(0, Math.min(100, rd.percent)) : 0
      const rdBusy = runtimeDownloading && (!rd || ['connecting', 'downloading', 'verifying', 'extracting', 'retrying'].includes(rd.state))
      // Decimal MB matches the "~50 MB" size shown in the UI (50,480,668 B).
      const rdMb = (n) => (Math.max(0, Number(n) || 0) / 1e6).toFixed(1)
      let runtimeProgressLine = ''
      if (rd) {
        if (rd.state === 'connecting') {
          runtimeProgressLine = t('runtimeConnecting', { index: rd.sourceIndex || 1, count: rd.sourceCount || 1, source: rd.sourceLabel || '' })
        } else if (rd.state === 'downloading') {
          runtimeProgressLine = t('runtimeProgress', {
            received: rdMb(rd.received), total: rdMb(rd.total), percent: Math.floor(rdPct),
            index: rd.sourceIndex || 1, count: rd.sourceCount || 1, source: rd.sourceLabel || '',
          })
        } else if (rd.state === 'verifying') runtimeProgressLine = t('runtimeVerifying')
        else if (rd.state === 'extracting') runtimeProgressLine = t('runtimeExtracting')
        else if (rd.state === 'retrying') {
          runtimeProgressLine = t('runtimeRetrying', {
            index: rd.sourceIndex || 1, count: rd.sourceCount || 1, error: String(rd.lastError || '').slice(0, 180),
          })
        }
      }
      const followLabel = t('followCurrent') + (cur ? ' (' + cur.provider + ' / ' + cur.model + (cur.reasoning ? (cur.reasoningOff ? t('reasoningOffBadge') : t('reasoningBadge')) : '') + ')' : '')
      const fastAutoLabel = t('fastAutoLabel') + (cur ? '（当前默认：' + cur.provider + ' / ' + cur.model + (cur.reasoning ? (cur.reasoningOff ? t('reasoningOffBadge') : t('reasoningBadge')) : '') + '）' : '')
      return h('div', { className: 'bib-mask', onClick: (e) => { if (e.target === e.currentTarget) onClose() } },
        h('div', { className: 'bib-dialog', onClick: (e) => e.stopPropagation(),
          style: { maxWidth: 680, maxHeight: '82vh', overflow: 'auto' } },
          h('h3', null, t('settingsTitle')),
          loading ? h('div', { className: 'bib-ai-box' }, h('span', { className: 'bib-spin' }), '…') : h('div', null,
            runtimeInfo ? h('div', { className: 'bib-field' },
              h('label', null, t('runtimeTitle')),
              h('p', { className: 'bib-hint' }, runtimeInfo.pythonReady && runtimeInfo.installed
                ? t('runtimeReady', { size: Math.round((runtimeInfo.sizeBytes || 0) / 1048576) })
                : t('runtimeMissing')),
              runtimeInfo.pythonReady && runtimeInfo.installed ? null : h('button', {
                type: 'button', className: 'bib-btn small',
                disabled: runtimeDownloading,
                onClick: downloadRuntime,
              }, runtimeDownloading ? t('downloadingRuntime') : t('downloadRuntime')),
              rdBusy ? h('div', { style: { marginTop: 8 } },
                h('div', {
                  role: 'progressbar', 'aria-valuemin': 0, 'aria-valuemax': 100, 'aria-valuenow': Math.floor(rdPct),
                  style: {
                    height: 8, background: 'var(--dsw-alias-bg-tertiary, #e5e7eb)', borderRadius: 4, overflow: 'hidden',
                  },
                }, h('div', {
                  style: {
                    height: '100%', width: rd ? rdPct + '%' : '8%',
                    background: 'var(--dsw-alias-brand-primary, #2563eb)', transition: 'width 0.2s',
                  },
                })),
                h('p', { className: 'bib-hint', style: { marginTop: 4 } }, runtimeProgressLine || t('runtimeStarting')),
                rd && rd.failures && rd.failures.length
                  ? h('p', { className: 'bib-hint' }, t('runtimeFailureCount', {
                      count: rd.failures.length, error: String(rd.lastError || '').slice(0, 180),
                    }))
                  : null
              ) : null,
              runtimeErr ? h('p', { className: 'bib-hint', style: { color: 'var(--dsw-alias-state-error-primary)' } }, runtimeErr) : null,
              runtimeInfo.installedAt ? h('p', { className: 'bib-hint' }, t('runtimeDone')) : null,
              h('div', { className: 'bib-field', style: { marginTop: 8 } },
                h('label', null, t('runtimeSourceLabel')),
                h('p', { className: 'bib-hint' }, t('runtimeSourceHint')),
                h('input', {
                  className: 'bib-input', type: 'url', placeholder: runtimeInfo.downloadUrl,
                  value: sourceUrl, disabled: runtimeDownloading,
                  onChange: (e) => setSourceUrl(e.target.value),
                }),
                h('textarea', {
                  className: 'bib-input', rows: 2, placeholder: t('runtimeMirrors'),
                  value: sourceMirrors, disabled: runtimeDownloading,
                  style: { marginTop: 6, resize: 'vertical' },
                  onChange: (e) => setSourceMirrors(e.target.value),
                }),
                h('button', {
                  type: 'button', className: 'bib-btn small', style: { marginTop: 6 },
                  disabled: sourceSaving || runtimeDownloading,
                  onClick: saveRuntimeSource,
                }, sourceSaving ? '…' : t('runtimeSaveSource')),
                sourceMsg ? h('p', { className: 'bib-hint' }, sourceMsg) : null
              )
            ) : null,
            h('div', { className: 'bib-field' },
              h('label', null, '界面主题'),
              h('div', { className: 'bib-theme-picker' + (themeOpen ? ' open' : '') },
                h('button', {
                  type: 'button', className: 'bib-theme-trigger',
                  'aria-expanded': themeOpen ? 'true' : 'false',
                  onClick: () => setThemeOpen((v) => !v),
                },
                  h('span', { className: 'bib-theme-swatches' },
                    curTheme.swatches.map((c, i) => h('span', { key: i, className: 'bib-theme-swatch', style: { background: c } }))),
                  h('span', { className: 'bib-theme-meta' },
                    h('span', { className: 'bib-theme-name' }, curTheme.name),
                    h('span', { className: 'bib-theme-sub' }, curTheme.subtitle)),
                  h('span', { className: 'bib-theme-toggle' }, themeOpen ? '收起 ▴' : '挑选 ▾')
                ),
                themeOpen ? h('div', { className: 'bib-theme-grid' },
                  THEME_LIST.map((th) => h('button', {
                    type: 'button', key: 'theme-' + th.id,
                    className: 'bib-theme-card' + (themeChoice === th.id ? ' active' : ''),
                    onClick: () => { setThemeChoice(applyTheme(th.id)); setSavedMsg(''); setThemeOpen(false) },
                  },
                    h('span', { className: 'bib-theme-swatches' },
                      th.swatches.map((c, i) => h('span', { key: i, className: 'bib-theme-swatch', style: { background: c } }))),
                    h('span', { className: 'bib-theme-meta' },
                      h('span', { className: 'bib-theme-name' }, th.name),
                      h('span', { className: 'bib-theme-sub' }, th.subtitle)),
                    themeChoice === th.id ? h('span', { className: 'bib-theme-mark' }, '✓') : null
                  ))
                ) : null
              ),
              h('p', { className: 'bib-hint', style: { marginTop: 8, marginBottom: 14 } },
                '主菜单与精读台同步换色；点选即时预览，保存后长期生效。全部为本地配色，不加载外部资源。')
            ),
            h('div', { className: 'bib-field' },
              h('label', null, t('fastModelLabel')),
              h('select', { className: 'bib-select', value: fastChoice, onChange: (e) => setFastChoice(e.target.value) },
                h('option', { value: '' }, fastAutoLabel),
                fastSaved ? h('option', { value: fastSaved }, t('fastModelLabel') + ': ' + fastSaved.replace('\t', ' / ')) : null,
                flatModels.map((x) => h('option', { key: 'fast-' + x.value, value: x.value }, x.label))
              ),
              h('p', { className: 'bib-hint' }, t('fastModelHint'))
            ),
            h('div', { className: 'bib-field' },
              h('label', null, t('readingModelLabel')),
              h('select', { className: 'bib-select', value: readingChoice, onChange: (e) => setReadingChoice(e.target.value) },
                h('option', { value: '' }, followLabel),
                readingSaved ? h('option', { value: readingSaved }, t('readingModelLabel') + ': ' + readingSaved.replace('\t', ' / ')) : null,
                flatModels.map((x) => h('option', { key: 'reading-' + x.value, value: x.value }, x.label))
              ),
              h('p', { className: 'bib-hint' }, t('readingModelHint'))
            ),
            h('div', { className: 'bib-field' },
              h('label', null, '版本与更新'),
              h('div', { className: 'bib-row', style: { display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' } },
                h('span', { className: 'bib-hint', style: { margin: 0 } }, '当前版本：v' + VERSION),
                h('button', {
                  type: 'button', className: 'bib-btn small',
                  disabled: updateCheck && updateCheck.state === 'checking',
                  onClick: checkUpdate,
                }, updateCheck && updateCheck.state === 'checking' ? '检测中…' : '检测最新版本'),
                updateCheck && updateCheck.state === 'current' ? h('span', { className: 'bib-msg ok', style: { margin: 0 } }, '已是最新版本（v' + VERSION + '）') : null,
                updateCheck && updateCheck.state === 'error' ? h('span', { className: 'bib-msg error', style: { margin: 0 } }, '检测失败，请检查网络后重试') : null,
                updateCheck && updateCheck.state === 'newer' ? h('span', { className: 'bib-hint', style: { margin: 0 } }, '发现新版本 v' + updateCheck.rel.version) : null,
                updateCheck && updateCheck.state === 'newer' ? h('a', {
                  className: 'bib-btn small',
                  href: /^https?:\/\//i.test(updateCheck.rel.downloadUrl || '')
                    ? updateCheck.rel.downloadUrl
                    : withShareCode(DEFAULT_SYNC_SERVER, updateCheck.rel.downloadUrl || '/api/release/download'),
                  target: '_blank', rel: 'noopener noreferrer',
                  style: { textDecoration: 'none' },
                }, '下载更新包 ↓') : null
              ),
              h('p', { className: 'bib-hint' }, '检测无需登录协作账号；下载后在 DSH「插件 → 添加插件」导入安装包即可升级，本地论文数据保留。')
            ),
            err ? h('p', { className: 'bib-msg error' }, err) : null,
            savedMsg ? h('p', { className: 'bib-msg ok' }, savedMsg) : null
          ),
          h('div', { className: 'bib-dialog-foot' },
            h('button', { type: 'button', className: 'bib-btn', disabled: saving, onClick: onClose }, t('close')),
            h('button', { type: 'button', className: 'bib-btn primary', disabled: loading || saving, onClick: save },
              saving ? h('span', null, h('span', { className: 'bib-spin' }), '…') : t('saveSettings'))
          )
        )
      )
    }

    function BioLitPanel({ tr, readerBridge }) {
      const t = tr || makeT((k) => messages.zh[k])
      const [state, setState] = useState(null)
      const [betaInfo, setBetaInfo] = useState(null)
      const [folderInfo, setFolderInfo] = useState(null)
      const [selected, setSelected] = useState(() => {
        try {
          const saved = window.localStorage && window.localStorage.getItem('biolit.selected')
          return saved || 'all'
        } catch { return 'all' }
      })
      const [searchQuery, setSearchQuery] = useState('')
      const [searchScope, setSearchScope] = useState('all')
      const [searchResults, setSearchResults] = useState(null)
      const [searchExpanded, setSearchExpanded] = useState([])
      const [searching, setSearching] = useState(false)
      const prevSelectedRef = useRef('all')
      const [expanded, setExpanded] = useState({})
      const [modal, setModal] = useState(null)
      const [runtimeInfo, setRuntimeInfo] = useState(null)
      useEffect(() => {
        rpc('runtime_status', {}, 20000).then(setRuntimeInfo).catch(() => {})
      }, [])
      const [target, setTarget] = useState(null)
      const [notice, setNotice] = useState(null)
      const [updateInfo, setUpdateInfo] = useState(null)
      const [busy, setBusy] = useState(false)
      const [flashCode, setFlashCode] = useState('')
      const [peekCode, setPeekCode] = useState('')
      const [libraryTitle, setLibraryTitle] = useState('')
      const [editingTitle, setEditingTitle] = useState(false)
      const [titleDraft, setTitleDraft] = useState('')
      // beta.11: get_state no longer embeds papers in every tree node; the
      // flat paper list is fetched once per refresh and views filter it
      // locally (thousands of papers stay cheap).
      const [papersAll, setPapersAll] = useState(null)
      const [summaryIndex, setSummaryIndex] = useState({})
      const [projects, setProjects] = useState([])
      const [syncStatus, setSyncStatus] = useState(null)
      const [syncTargetId, setSyncTargetId] = useState('')
      const [confirmDelete, setConfirmDelete] = useState(null)
      const [paperToDelete, setPaperToDelete] = useState(null)
      const [paperDeleting, setPaperDeleting] = useState(false)
      const [paperDeleteErr, setPaperDeleteErr] = useState('')
      const [readDesk, setReadDesk] = useState(null)
      const [readerDesk, setReaderDesk] = useState(() => readerBridge && readerBridge.current)
      const [readerOffset, setReaderOffset] = useState({ x: 0, y: 0 })
      const [readerBox, setReaderBox] = useState(null)
      const treeRef = useRef(null)
      const titleRef = useRef(null)

      // 主题先按本地缓存即时生效，随后由 settings.json 校准，避免打开时闪白
      useEffect(() => {
        let cached = 'dailan'
        try { cached = (window.localStorage && window.localStorage.getItem(THEME_KEY)) || 'dailan' } catch { /* ignore */ }
        applyTheme(cached)
      }, [])

      // 浮层兜底通道：仅当 DSH 页面切换服务不可用时启用
      useEffect(() => {
        if (!readerBridge) return
        readerBridge.floatOpener = setReadDesk
        return () => {
          if (readerBridge.floatOpener === setReadDesk) readerBridge.floatOpener = null
        }
      }, [readerBridge])

      // 精读台视图订阅：保持在 'biolit' 面板内，侧栏灰框与上次精读台都能保留
      useEffect(() => {
        if (!readerBridge) return
        setReaderDesk(readerBridge.current)
        return readerBridge.subscribe(setReaderDesk)
      }, [readerBridge])

      const load = useCallback(async (opts = {}) => {
        setBusy(true)
        try {
          const [data, info, papers] = await Promise.all([
            rpc('get_state', {}, 60000),
            rpc('get_data_dir', {}, 60000),
            rpc('list_papers', { limit: 100000 }, 180000).catch(() => null),
          ])
          setState(data)
          setFolderInfo(info)
          if (papers && Array.isArray(papers.papers)) setPapersAll(papers.papers)
          setExpanded((prev) => {
            const next = { ...prev }
            ;(data.tree || []).forEach((n) => { if (next[n.code] === undefined) next[n.code] = true })
            return next
          })
          if (!(opts && opts.keepNotice)) setNotice(null)
        } catch (e) {
          setNotice({ type: 'error', text: e.message || String(e) })
        } finally { setBusy(false) }
        // Custom title is optional: an older Host without get_settings must not break loading.
        rpc('get_settings', {}, 10000).then((s) => {
          if (s && s.theme) applyTheme(s.theme)
          const saved = s && typeof s.libraryTitle === 'string'
            ? s.libraryTitle.replace(/[\x00-\x1f\x7f]/g, '').trim().slice(0, 40) : ''
          let local = ''
          try { local = (window.localStorage && window.localStorage.getItem(TITLE_KEY)) || '' } catch { /* ignore */ }
          if (!saved && local) {
            setLibraryTitle(local)
            rpc('set_settings', { libraryTitle: local }, 10000).then(() => {
              try { window.localStorage.removeItem(TITLE_KEY) } catch { /* ignore */ }
            }).catch(() => { /* keep local value */ })
          } else {
            setLibraryTitle(saved)
          }
        }).catch(() => {
          let local = ''
          try { local = (window.localStorage && window.localStorage.getItem(TITLE_KEY)) || '' } catch { /* ignore */ }
          setLibraryTitle(local)
        })
        rpc('get_reading_summaries', {}, 30000).then((r) => setSummaryIndex((r && r.byUid) || {}))
          .catch(() => setSummaryIndex({}))
        rpc('list_projects', {}, 30000).then((r) => {
          const list = r && Array.isArray(r.projects) ? r.projects : []
          setProjects(list)
          setSelected((cur) => {
            if (!cur || !cur.startsWith('project:')) return cur
            const id = Number(cur.slice(8))
            return list.some((pr) => pr.id === id) ? cur : 'all'
          })
          // beta.13: prune stale collaboration links left by deleted local projects.
          rpc('sync_prune_links', { localProjectIds: list.map((pr) => pr.id) }, 10000).catch(() => {})
        }).catch(() => setProjects([]))
        rpc('sync_status', {}, 30000).then(async (s) => {
          setSyncStatus(s || null)
          // beta.15: check the sync server for a newer published plugin version.
          // No login required, so every installed copy receives update notices.
          let dismissed = ''
          try { dismissed = (window.localStorage && window.localStorage.getItem(UPDATE_DISMISS_KEY)) || '' } catch { /* ignore */ }
          const rel = await fetchLatestRelease((s && s.serverUrl) || DEFAULT_SYNC_SERVER)
          if (rel && isNewerVersion(rel.version, VERSION) && rel.version !== dismissed) {
            setUpdateInfo({ ...rel, baseUrl: (s && s.serverUrl) || DEFAULT_SYNC_SERVER })
          }
          // beta.13: self-heal stale links whose cloud project was deleted, so
          // cached comment counts clear immediately on reopen.
          if (s && s.loggedIn && (s.projects || []).some((p) => !p.invalid)) {
            await rpc('sync_all', {}, 120000).catch(() => null)
            const next = await rpc('sync_status', {}, 30000).catch(() => null)
            if (next) setSyncStatus(next)
          }
        }).catch(() => {
          setSyncStatus(null)
          fetchLatestRelease(DEFAULT_SYNC_SERVER).then((rel) => {
            if (rel && isNewerVersion(rel.version, VERSION)) {
              setUpdateInfo({ ...rel, baseUrl: DEFAULT_SYNC_SERVER })
            }
          }).catch(() => {})
        })
      }, [])

      useEffect(() => { load() }, [load])

      useEffect(() => {
        const onWorthChanged = () => {
          rpc('get_reading_summaries', {}, 30000)
            .then((r) => setSummaryIndex((r && r.byUid) || {})).catch(() => {})
        }
        window.addEventListener('biolit-worth-changed', onWorthChanged)
        return () => window.removeEventListener('biolit-worth-changed', onWorthChanged)
      }, [])

      useEffect(() => {
        try {
          if (window.localStorage && selected !== 'search') {
            window.localStorage.setItem('biolit.selected', selected)
          }
        } catch { /* ignore */ }
      }, [selected])

      useEffect(() => {
        const q = searchQuery.trim()
        if (!q) { setSearchResults(null); setSearchExpanded([]); setSearching(false); return }
        let alive = true
        setSearching(true)
        const timer = setTimeout(() => {
          rpc('search_papers', { query: q, scope: searchScope, limit: 50 }, 60000)
            .then((r) => {
              if (!alive) return
              setSearchResults(r && Array.isArray(r.results) ? r.results : [])
              setSearchExpanded(r && Array.isArray(r.expanded_terms) ? r.expanded_terms : [])
            })
            .catch((e) => {
              if (alive) {
                setSearchResults([])
                setSearchExpanded([])
                setNotice({ type: 'error', text: e.message || String(e) })
              }
            })
            .finally(() => { if (alive) setSearching(false) })
        }, 300)
        return () => { alive = false; clearTimeout(timer) }
      }, [searchQuery, searchScope])

      useEffect(() => {
        if (editingTitle && titleRef.current) {
          titleRef.current.focus()
          if (titleRef.current.select) titleRef.current.select()
        }
      }, [editingTitle])

      const displayTitle = libraryTitle || t('title')
      const startRename = useCallback(() => {
        setTitleDraft(displayTitle)
        setEditingTitle(true)
      }, [displayTitle])
      const commitTitle = useCallback(async () => {
        if (!editingTitle) return
        setEditingTitle(false)
        const next = String(titleDraft || '').replace(/[\x00-\x1f\x7f]/g, '').trim().slice(0, 40)
        if (next === libraryTitle) return
        setLibraryTitle(next)
        try {
          await rpc('set_settings', { libraryTitle: next }, 10000)
          try { window.localStorage.removeItem(TITLE_KEY) } catch { /* ignore */ }
        } catch (e) {
          try { window.localStorage.setItem(TITLE_KEY, next) } catch { /* ignore */ }
        }
        setNotice({ type: 'ok', text: next ? t('titleSaved') : t('titleReset') })
      }, [editingTitle, titleDraft, libraryTitle, t])

      const allNodes = useMemo(() => {
        const out = []
        const walk = (items) => items.forEach((n) => { out.push(n); walk(n.children || []) })
        walk((state && state.tree) || [])
        return out
      }, [state])

      const byCode = useMemo(() => {
        const m = {}
        allNodes.forEach((n) => { m[n.code] = n })
        return m
      }, [allNodes])

      const scrollToTreeRow = useCallback((code) => {
        const box = treeRef.current
        if (!box) return
        const safe = String(code).replace(/["\\]/g, '')
        const row = box.querySelector('[data-code="' + safe + '"]')
        if (!row) return
        const boxRect = box.getBoundingClientRect()
        const rowRect = row.getBoundingClientRect()
        const top = box.scrollTop + (rowRect.top - boxRect.top) - box.clientHeight / 2 + rowRect.height / 2
        if (typeof box.scrollTo === 'function') {
          box.scrollTo({ top: Math.max(0, top), behavior: 'smooth' })
        } else {
          box.scrollTop = Math.max(0, top)
        }
      }, [])

      const revealInTree = useCallback((code) => {
        if (!code) return
        const ancestors = []
        let cur = byCode[code]
        while (cur && cur.parent) {
          ancestors.push(cur.parent)
          cur = byCode[cur.parent]
        }
        if (ancestors.length) {
          setExpanded((prev) => {
            const next = { ...prev }
            let changed = false
            ancestors.forEach((c) => { if (!next[c]) { next[c] = true; changed = true } })
            return changed ? next : prev
          })
        }
        setPeekCode(code)
        setFlashCode(code)
        window.setTimeout(() => setFlashCode((prev) => (prev === code ? '' : prev)), 1400)
        window.setTimeout(() => scrollToTreeRow(code), ancestors.length ? 60 : 10)
      }, [byCode, scrollToTreeRow])

      const jumpTo = useCallback((code) => {
        setSelected(code)
        revealInTree(code)
      }, [revealInTree])

      const locatePaper = useCallback((code) => {
        if (code && byCode[code]) revealInTree(code)
      }, [byCode, revealInTree])

      const openReadDesk = useCallback((paper, page) => {
        if (readerBridge) {
          readerBridge.open(paper, page)
          return
        }
        const url = RPC_BASE + '/read/' + encodeURIComponent(paper.uid) +
          (page ? '?page=' + encodeURIComponent(String(page)) : '')
        setReadDesk({ uid: paper.uid, title: paper.title || paper.uid, url })
      }, [readerBridge])

      const openReadDeskByUid = useCallback((uid) => {
        openReadDesk({ uid, title: uid })
      }, [openReadDesk])

      const startReaderResize = useCallback((e, dir) => {
        if (e.button !== 0) return
        e.preventDefault()
        e.stopPropagation()
        const winEl = e.currentTarget.closest('.bib-reader-window')
        const r = winEl && winEl.getBoundingClientRect()
        if (!r) return
        const sx = e.clientX, sy = e.clientY
        const w0 = r.width, h0 = r.height
        const ox0 = readerOffset.x, oy0 = readerOffset.y
        const maxW = Math.max(400, window.innerWidth - 20)
        const maxH = Math.max(300, window.innerHeight - 20)
        const minW = Math.min(640, maxW), minH = Math.min(420, maxH)
        const onMove = (ev) => {
          const dx = ev.clientX - sx, dy = ev.clientY - sy
          let nw = w0, nh = h0, nox = ox0, noy = oy0
          if (dir.includes('e')) {
            nw = Math.max(minW, Math.min(maxW, w0 + dx))
            nox = ox0 + (nw - w0) / 2
          } else if (dir.includes('w')) {
            nw = Math.max(minW, Math.min(maxW, w0 - dx))
            nox = ox0 - (nw - w0) / 2
          }
          if (dir.includes('s')) {
            nh = Math.max(minH, Math.min(maxH, h0 + dy))
            noy = oy0 + (nh - h0) / 2
          } else if (dir.includes('n')) {
            nh = Math.max(minH, Math.min(maxH, h0 - dy))
            noy = oy0 - (nh - h0) / 2
          }
          setReaderBox({ w: nw, h: nh })
          setReaderOffset({ x: nox, y: noy })
        }
        const onUp = () => {
          window.removeEventListener('mousemove', onMove)
          window.removeEventListener('mouseup', onUp)
        }
        window.addEventListener('mousemove', onMove)
        window.addEventListener('mouseup', onUp)
      }, [readerOffset])

      const startReaderDrag = useCallback((e) => {
        if (e.button !== 0) return
        if (e.target && e.target.closest && e.target.closest('button')) return
        e.preventDefault()
        const sx = e.clientX, sy = e.clientY
        const ox = readerOffset.x, oy = readerOffset.y
        const limX = Math.max(120, window.innerWidth * 0.45)
        const limY = Math.max(120, window.innerHeight * 0.45)
        const onMove = (ev) => setReaderOffset({
          x: Math.max(-limX, Math.min(limX, ox + ev.clientX - sx)),
          y: Math.max(-limY, Math.min(limY, oy + ev.clientY - sy)),
        })
        const onUp = () => {
          window.removeEventListener('mousemove', onMove)
          window.removeEventListener('mouseup', onUp)
        }
        window.addEventListener('mousemove', onMove)
        window.addEventListener('mouseup', onUp)
      }, [readerOffset])

      const allPapers = useMemo(() => {
        const list = papersAll || []
        return list.map((p) => {
          const row = { ...p, reading_status: p.read_status }
          const s = p && p.uid && summaryIndex[p.uid]
          return s ? {
            ...row, summary_worth: s.worth, summary_verdict: s.verdict,
            summary_worth_manual: !!s.worthManual, summary_ai_worth: s.aiWorth || '',
          } : row
        })
      }, [papersAll, summaryIndex])

      // Precomputed subtree membership so a category selection filters
      // allPapers locally instead of fetching per node.
      const descendants = useMemo(() => {
        const m = {}
        const walk = (n) => {
          const set = new Set([n.code])
          ;(n.children || []).forEach((c) => { for (const x of walk(c)) set.add(x) })
          m[n.code] = set
          return set
        }
        ;((state && state.tree) || []).forEach(walk)
        return m
      }, [state])

      const highValuePapers = useMemo(() => {
        const done = new Set(['close_reading', 'noted', 'reproduced'])
        return allPapers.filter((p) => p.summary_worth === 'high' && !done.has(p.reading_status))
      }, [allPapers])

      const readingPapers = useMemo(() => {
        const active = ['skimming', 'close_reading']
        return allPapers.filter((p) => active.includes(p.read_status))
      }, [allPapers])

      const readingUidSet = useMemo(() => new Set(readingPapers.map((p) => p.uid)), [readingPapers])
      const paperByUid = useMemo(() => {
        const m = {}
        allPapers.forEach((p) => { if (p && p.uid) m[p.uid] = p })
        return m
      }, [allPapers])
      const currentProject = useMemo(() => {
        if (!selected || !selected.startsWith('project:')) return null
        const id = Number(String(selected).slice(8))
        return (projects || []).find((pr) => pr.id === id) || null
      }, [selected, projects])

      const currentPapers = useMemo(() => {
        if (selected === 'high') return highValuePapers
        if (selected === 'search') {
          return (searchResults || []).map((p) => {
            const s = p && p.uid && summaryIndex[p.uid]
            return s ? {
              ...p, summary_worth: s.worth, summary_verdict: s.verdict,
              summary_worth_manual: !!s.worthManual, summary_ai_worth: s.aiWorth || '',
            } : p
          })
        }
        if (currentProject) {
          return (currentProject.uids || []).map((uid) => paperByUid[uid]).filter(Boolean)
        }
        if (!state) return []
        if (selected === 'inbox') return state.inbox || []
        if (selected === 'all') return allPapers
        if (selected === 'library') return allPapers.filter((p) => p.status === 'library')
        if (selected === 'reading') return readingPapers
        const set = descendants[selected]
        return set ? allPapers.filter((p) => p.primary_category && set.has(p.primary_category)) : []
      }, [state, selected, byCode, allPapers, highValuePapers, readingPapers, searchResults, currentProject, paperByUid, summaryIndex, descendants])

      const currentTitle = selected === 'search' ? t('searchResults') + '：' + searchQuery.trim()
        : selected === 'inbox' ? t('inbox')
        : selected === 'all' ? t('viewAll')
        : selected === 'high' ? '高价值待读'
        : selected === 'library' ? t('viewLibrary')
        : selected === 'reading' ? t('viewReading')
        : selected === 'nodes' ? t('viewNodes')
        : selected === 'projects' ? t('viewProjects')
        : currentProject ? currentProject.name
        : (byCode[selected] ? byCode[selected].code + ' ' + byCode[selected].name : '')

      const toggle = (code) => setExpanded((prev) => ({ ...prev, [code]: !prev[code] }))

      const renderNode = (node) => {
        const hasKids = !!(node.children && node.children.length)
        const isOpen = !!expanded[node.code]
        return h('div', { key: node.code },
          h('div', {
            'data-code': node.code,
            className: 'bib-row tree-node depth-' + Math.max(0, (node.level || 1) - 1)
              + (selected === node.code ? ' active' : '') + (flashCode === node.code ? ' flash' : '') + (peekCode === node.code ? ' peek' : ''),
            style: { paddingLeft: 6 + Math.max(0, (node.level || 1) - 1) * 12, '--bib-depth': Math.max(0, (node.level || 1) - 1) },
            onClick: () => { setPeekCode(''); setSelected(node.code) },
          },
            hasKids
              ? h('span', { className: 'bib-arrow', onClick: (e) => { e.stopPropagation(); toggle(node.code) } }, isOpen ? '▾' : '▸')
              : h('span', { className: 'bib-arrow' }, '·'),
            h('span', { className: 'bib-code' }, node.code),
            h('span', { className: 'bib-name', title: node.name }, node.name),
            node.count ? h('span', { className: 'bib-count' }, node.count) : null
          ),
          hasKids && isOpen ? node.children.map(renderNode) : null
        )
      }

      const quickRow = (code, icon, label, count) => h('div', {
        'data-code': code,
        title: t('jumpHint'),
        className: 'bib-row nav-row' + (selected === code ? ' active' : '') + (flashCode === code ? ' flash' : '') + (peekCode === code ? ' peek' : ''),
        onClick: () => { setPeekCode(''); setSelected(code) },
      },
        h('span', { className: 'bib-nav-icon', 'aria-hidden': 'true' }, MenuIcon(icon)),
        h('span', { className: 'bib-name' }, label),
        count ? h('span', { className: 'bib-count' }, count) : null
      )

      const notify = (text, warn) => {
        setNotice(warn ? { type: 'error', text: text + '  ' + warn } : { type: 'ok', text })
        rpc('get_beta_info', {}).then(setBetaInfo).catch(() => {})
        load({ keepNotice: true })
      }

      const setReadingStatus = useCallback(async (paper, status) => {
        try {
          await rpc('save_reading', { uid: paper.uid, status }, 60000)
          notify(status === 'unread' ? t('readingRemovedMsg') : t('readingAddedMsg'))
        } catch (e) { setNotice({ type: 'error', text: e.message || String(e) }) }
      }, [t])

      const setWorth = useCallback(async (paper, worth) => {
        try {
          await rpc('save_reading', { uid: paper.uid, worth_override: worth || 'auto' }, 60000)
          setSummaryIndex((prev) => {
            const cur = prev[paper.uid] || {}
            const aiWorth = cur.aiWorth || (cur.worthManual ? '' : cur.worth)
            if (!worth) {
              if (!aiWorth) {
                const next = { ...prev }
                delete next[paper.uid]
                return next
              }
              return { ...prev, [paper.uid]: { ...cur, worth: aiWorth, aiWorth: '', worthManual: false } }
            }
            return { ...prev, [paper.uid]: {
              ...cur, worth, aiWorth: aiWorth || cur.worth || '', worthManual: true,
            } }
          })
          setNotice({ type: 'ok', text: worth
            ? '已手动设为「' + (WORTH_LABELS[worth] || worth) + '」：' + (paper.title || paper.uid)
            : '已恢复 AI 评级：' + (paper.title || paper.uid) })
        } catch (e) { setNotice({ type: 'error', text: e.message || String(e) }) }
      }, [])

      const toggleReading = useCallback((paper) => {
        const next = readingUidSet.has(paper.uid) ? 'unread' : 'skimming'
        return setReadingStatus(paper, next)
      }, [readingUidSet, setReadingStatus])

      const removeFromProject = useCallback(async (paper) => {
        if (!currentProject) return
        try {
          await rpc('remove_project_paper', { id: currentProject.id, uid: paper.uid }, 60000)
          notify(t('projectUpdatedPapers', { name: currentProject.name }))
        } catch (e) { setNotice({ type: 'error', text: e.message || String(e) }) }
      }, [currentProject, t])

      // DSH 内置确认弹窗，不用 window.confirm（在 Electron 里会被拦截，导致点了没反应）
      const deleteProject = useCallback(async (pr) => {
        setConfirmDelete(null)
        try {
          await rpc('delete_project', { id: pr.id }, 60000)
          setProjects((list) => (list || []).filter((x) => x.id !== pr.id))
          setSelected((cur) => (cur === 'project:' + pr.id ? 'projects' : cur))
          // beta.13: keep collaboration links in sync with local projects.
          rpc('sync_unlink_project', { localProjectId: pr.id }, 10000)
            .then(() => rpc('sync_status', {}, 30000))
            .then((s) => setSyncStatus(s || null))
            .catch(() => {})
          notify(t('projectDeletedMsg', { name: pr.name }))
        } catch (e) { setNotice({ type: 'error', text: e.message || String(e) }) }
      }, [t])

      const deletePaper = useCallback(async (paper) => {
        if (!paper || paperDeleting) return
        setPaperDeleting(true)
        setPaperDeleteErr('')
        try {
          const out = await rpc('delete_paper', { uid: paper.uid }, 120000)
          const info = (out && out.result) || out || {}
          setPaperToDelete(null)
          setPaperDeleting(false)
          setSearchResults((prev) => (prev ? prev.filter((p) => p.uid !== paper.uid) : prev))
          setTarget((cur) => (cur && cur.uid === paper.uid ? null : cur))
          if (readDesk && readDesk.uid === paper.uid) setReadDesk(null)
          if (readerBridge && readerBridge.current && readerBridge.current.uid === paper.uid) {
            try { readerBridge.close() } catch { /* page view already closing */ }
          }
          notify(t('paperDeletedMsg', {
            title: info.title || paper.title || paper.uid,
            path: info.trash_dir || '90_archive/trash',
          }))
        } catch (e) {
          setPaperDeleteErr((e && e.message) || String(e))
          setPaperDeleting(false)
        }
      }, [paperDeleting, readDesk, readerBridge, t])

      const stats = (state && state.stats) || {}
      // 精读台作为论文库面板内的页面视图：侧栏「BioLit 论文库」保持选中灰框；
      // 从 DSH 对话切回论文库时，仍回到上次的精读台而不是论文库主菜单
      if (readerBridge && readerBridge.canPage && readerDesk && readerDesk.url) {
        return h(ReaderPage, { readerBridge })
      }
      return h('div', { className: 'bib-root' },
        h('style', null, CSS),
        h('div', { className: 'bib-head' },
          h('span', { className: 'bib-brand' },
            h('span', { className: 'bib-brand-badge', 'aria-hidden': 'true' }, BioLitBadge()),
            editingTitle
              ? h('input', {
                  ref: titleRef, className: 'bib-title-input', value: titleDraft,
                  placeholder: t('titlePlaceholder'), title: t('renameTitle'),
                  onChange: (e) => setTitleDraft(e.target.value),
                  onBlur: () => commitTitle(),
                  onKeyDown: (e) => {
                    if (e.key === 'Enter') { e.preventDefault(); commitTitle() }
                    else if (e.key === 'Escape') { e.preventDefault(); setEditingTitle(false) }
                  },
                })
              : h('span', { className: 'bib-brand-text' },
                  h('button', {
                    type: 'button', className: 'bib-title-btn', title: t('renameTitle'),
                    onClick: startRename,
                  }, displayTitle, h('span', { className: 'bib-title-pen' }, '✎')),
                  h('span', { className: 'bib-brand-sub' }, '个人文献 · 项目 · 协作工作台')
                )
          ),
          h('span', { className: 'bib-spacer' }),
          h('div', { className: 'bib-head-actions' },
            h('div', { className: 'bib-head-group' },
              h('button', { className: 'bib-btn', onClick: () => setModal('settings') }, BtnIcon('settings'), t('settings')),
              h('button', { className: 'bib-btn', onClick: () => setModal('feedback') }, BtnIcon('feedback'), '内测反馈'),
              h('button', { className: 'bib-btn', disabled: busy, onClick: load }, BtnIcon('refresh'), t('refresh'))
            ),
            h('div', { className: 'bib-head-group' },
              h('button', {
                className: 'bib-btn bib-btn-collab', title: '邀请同伴一起给项目投喂论文',
                onClick: () => { setSyncTargetId(''); setModal('sync') },
              }, BtnIcon('collab'), '协作同步' + (syncStatus && syncStatus.projects && syncStatus.projects.length ? ' (' + syncStatus.projects.length + ')' : ''))
            ),
            h('div', { className: 'bib-head-group' },
              h('button', { className: 'bib-btn', onClick: () => setModal('projectCreate') }, BtnIcon('folderPlus'), t('newProject')),
              h('button', { className: 'bib-btn', onClick: () => setModal('addCategory') }, BtnIcon('tagPlus'), t('addCategory')),
              h('button', { className: 'bib-btn', onClick: () => setModal('aiAddCategory') }, BtnIcon('sparkle'), t('aiAddCategory'))
            ),
            h('button', { className: 'bib-btn primary', onClick: () => setModal('upload') }, BtnIcon('upload'), t('addPdfs'))
          )
        ),
        h('div', { className: 'bib-folder-bar' },
          h('span', { className: 'bib-folder-label' }, t('mainFolder') + ':'),
          h('span', { className: 'bib-folder-path', title: (folderInfo && folderInfo.dataDir) || '' },
            (folderInfo && folderInfo.dataDir) || '…'),
          h('span', { className: 'bib-spacer' }),
          h('button', { className: 'bib-btn small', onClick: () => setModal('folder') }, t('changeFolder')),
          h('button', { className: 'bib-btn small', onClick: () =>
            rpc('reveal_folder', { path: folderInfo && folderInfo.libraryDir }, 60000)
              .catch((e) => setNotice({ type: 'error', text: e.message || String(e) })) }, t('openFolder'))
        ),
        h('div', { className: 'bib-search-bar' },
          h('div', { className: 'bib-search-field' },
            h('input', {
              className: 'bib-search-input',
              placeholder: t('searchPlaceholder'),
              value: searchQuery,
              onChange: (e) => {
                const v = e.target.value
                if (v.trim() && selected !== 'search') {
                  prevSelectedRef.current = selected
                  setSelected('search')
                } else if (!v.trim() && selected === 'search') {
                  setSelected(prevSelectedRef.current || 'all')
                }
                setSearchQuery(v)
              },
              onKeyDown: (e) => {
                if (e.key === 'Escape') {
                  setSearchQuery('')
                  setSelected(prevSelectedRef.current || 'all')
                }
              },
            }),
            h('span', { className: 'bib-search-icon', 'aria-hidden': 'true' }, SearchIcon())
          ),
          h('select', {
            className: 'bib-search-select', value: searchScope,
            onChange: (e) => setSearchScope(e.target.value),
          },
            h('option', { value: 'all' }, t('searchScopeAll')),
            h('option', { value: 'metadata' }, t('searchScopeMeta'))
          ),
          searchQuery ? h('button', {
            type: 'button', className: 'bib-btn small',
            onClick: () => { setSearchQuery(''); setSelected(prevSelectedRef.current || 'all') },
          }, t('searchClear')) : null,
          searchExpanded.length ? h('span', {
            className: 'bib-gloss-meta', title: '已按术语表自动扩展别名检索',
            style: { maxWidth: 320, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
          }, '已扩展：' + searchExpanded.join('、')) : null,
          h('span', { className: 'bib-spacer' }),
          h('button', { type: 'button', className: 'bib-btn small', onClick: () => setModal('glossary') }, t('glossary')),
          h('button', { type: 'button', className: 'bib-btn small', onClick: () => { setTarget(null); setModal('cite') } }, t('exportAll')),
          h('a', {
            className: 'bib-btn small',
            href: withShareCode(DEFAULT_SYNC_SERVER, '/api/release/download'),
            target: '_blank', rel: 'noopener noreferrer',
            title: '下载最新安装包（当前 ' + VERSION + '）',
            style: { textDecoration: 'none' },
          }, '获取最新版 ↓')
        ),
        notice ? h('div', { className: 'bib-msg ' + (notice.type || 'ok') }, notice.text) : null,
        runtimeInfo && !runtimeInfo.pythonReady ? h('div', { className: 'bib-msg error' },
          t('runtimeBanner'),
          h('button', {
            type: 'button', className: 'bib-btn small', style: { marginLeft: 10 },
            onClick: () => setModal('settings'),
          }, t('runtimeOpenSettings'))
        ) : null,
        updateInfo ? h('div', { className: 'bib-update-bar' },
          h('span', { className: 'bib-update-title' }, '发现新版本 ' + updateInfo.version),
          h('span', { className: 'bib-update-notes', title: updateInfo.notes || '' },
            updateInfo.notes || '建议下载最新版安装包，在 DSH 插件页重新导入即可升级，论文数据不受影响。'),
          updateInfo.downloadUrl ? h('a', {
            href: /^https?:\/\//i.test(updateInfo.downloadUrl)
              ? updateInfo.downloadUrl
              : withShareCode(updateInfo.baseUrl, updateInfo.downloadUrl),
            target: '_blank', rel: 'noopener noreferrer',
          }, '下载更新包 ↓') : null,
          h('button', {
            type: 'button', className: 'bib-btn small',
            onClick: () => {
              const url = /^https?:\/\//i.test(updateInfo.downloadUrl || '')
                ? updateInfo.downloadUrl
                : withShareCode(updateInfo.baseUrl, updateInfo.downloadUrl || '/api/release/download')
              if (navigator.clipboard && navigator.clipboard.writeText) {
                navigator.clipboard.writeText(url).then(() => setNotice({ type: 'ok', text: '更新包下载地址已复制' }))
                  .catch(() => setNotice({ type: 'ok', text: '下载地址：' + url }))
              } else setNotice({ type: 'ok', text: '下载地址：' + url })
            },
          }, '复制链接'),
          h('button', {
            type: 'button', className: 'bib-btn small',
            onClick: () => {
              try { if (window.localStorage) window.localStorage.setItem(UPDATE_DISMISS_KEY, updateInfo.version) } catch { /* ignore */ }
              setUpdateInfo(null)
            },
          }, '忽略此版本')
        ) : null,
        h('div', { className: 'bib-body' },
          h('div', { className: 'bib-tree', ref: treeRef },
            h('div', { className: 'bib-tree-section' },
              h('div', { className: 'bib-tree-section-title' }, '概览与视图'),
              quickRow('all', 'all', t('viewAll'), stats.papers_total || 0),
              quickRow('library', 'library', t('viewLibrary'), stats.library || 0),
              quickRow('inbox', 'inbox', t('inbox'), stats.inbox_pending || 0),
              quickRow('reading', 'reading', t('viewReading'), readingPapers.length),
              quickRow('high', 'star', '高价值待读', highValuePapers.length),
              quickRow('nodes', 'nodes', t('viewNodes'), stats.taxonomy_nodes || 0),
              quickRow('projects', 'folderStack', t('viewProjects'), (projects || []).length)
            ),
            h('div', { className: 'bib-tree-section' },
              h('div', { className: 'bib-tree-section-title' }, t('projectSection')),
              h('div', { className: 'bib-row', onClick: () => setModal('projectCreate') },
                h('span', { className: 'bib-nav-icon', 'aria-hidden': 'true' }, MenuIcon('folderPlus')),
                h('span', { className: 'bib-name' }, t('newProject'))),
              (projects || []).map((pr) => h('div', {
                key: 'project:' + pr.id,
                'data-code': 'project:' + pr.id,
                className: 'bib-row' + (selected === 'project:' + pr.id ? ' active' : ''),
                title: pr.description || pr.name,
                onClick: () => { setPeekCode(''); setSelected('project:' + pr.id) },
              },
                h('span', { className: 'bib-nav-icon', 'aria-hidden': 'true' }, MenuIcon('folder')),
                h('span', { className: 'bib-name' }, pr.name),
                h('span', { className: 'bib-count' }, pr.paper_count)
              ))
            ),
            h('div', { className: 'bib-tree-section' },
              h('div', { className: 'bib-tree-section-title' }, t('categories')),
              (state && state.tree || []).map(renderNode)
            )
          ),
          h('div', { className: 'bib-main' },
            h('div', { className: 'bib-main-head' },
              h('span', {
                className: 'bib-main-title',
                title: t('locateInTree'),
                onClick: () => revealInTree(selected),
              }, currentTitle),
              h('span', { className: 'bib-main-sub' }, selected === 'nodes'
                ? ((state && state.tree || []).length + ' ' + t('categories'))
                : (currentPapers.length + ' ' + t('papers')))
            ),
            selected === 'nodes'
              ? h('div', null,
                  h('p', { className: 'bib-hint' }, t('viewNodesHint')),
                  (state && state.tree || []).map((d) => h('div', {
                    key: d.code, className: 'bib-domain-card',
                    onClick: () => jumpTo(d.code),
                  },
                    h('div', { className: 'bib-domain-title' }, d.code + ' ' + d.name),
                    d.description ? h('div', { className: 'bib-domain-meta' }, d.description) : null,
                    h('div', { className: 'bib-domain-meta' },
                      t('subcategories', { n: countDescendants(d) }) + '  ·  ' + t('domainPapers', { n: d.count || 0 }))
                  ))
                )
              : selected === 'projects'
                ? h('div', null,
                    h('p', { className: 'bib-hint' }, t('viewProjectsHint')),
                    h('div', { className: 'bib-project-bar' },
                      h('button', { type: 'button', className: 'bib-btn primary small', onClick: () => setModal('projectCreate') }, BtnIcon('folderPlus'), t('newProject')),
                      h('button', {
                        type: 'button', className: 'bib-btn small',
                        onClick: () => { setSyncTargetId(''); setModal('sync') },
                      }, BtnIcon('collab'), '协作同步')),
                    (projects || []).length ? (projects || []).map((pr) => {
                      const lk = ((syncStatus && syncStatus.projects) || []).find((x) => String(x.localProjectId) === String(pr.id))
                      return h('div', {
                        key: pr.id, className: 'bib-project-card',
                        onClick: () => setSelected('project:' + pr.id),
                      },
                        h('div', { className: 'bib-project-title' }, BtnIcon('folder'), pr.name + '  ',
                          h('span', { className: 'bib-count' }, pr.paper_count),
                          lk ? h('span', { className: 'bib-sync-badge', style: { marginLeft: 8 } }, '协作中') : null),
                        pr.description ? h('div', { className: 'bib-project-meta' }, pr.description) : null,
                        h('div', { className: 'bib-project-meta' }, (pr.created_at || '').slice(0, 10)),
                        h('div', { className: 'bib-actions', onClick: (e) => e.stopPropagation() },
                          h('button', { type: 'button', className: 'bib-btn small bib-read-btn', onClick: () => setSelected('project:' + pr.id) }, t('projectOpen')),
                          h('button', {
                            type: 'button', className: 'bib-btn small',
                            onClick: () => { setSyncTargetId(String(pr.id)); setModal('sync') },
                          }, BtnIcon('collab'), lk ? '邀请与同步' : '发起协作'),
                          h('button', { type: 'button', className: 'bib-btn small', onClick: () => { setTarget(pr); setModal('projectEdit') } }, t('projectEditTitle')),
                          h('button', { type: 'button', className: 'bib-btn small bib-danger', onClick: () => setConfirmDelete(pr) }, t('projectDelete'))
                        )
                      )
                    }) : h('div', { className: 'bib-empty' },
                      h('strong', null, t('viewProjects')), h('span', null, t('projectEmptyHint')))
                  )
                : h('div', null,
                    selected === 'reading' ? h('p', { className: 'bib-hint' }, t('viewReadingHint')) : null,
                    selected === 'search' ? h('p', { className: 'bib-hint' },
                      searching ? '…' : t('searchHint')) : null,
                    currentProject ? h('div', null,
                      currentProject.description ? h('p', { className: 'bib-hint' }, currentProject.description) : null,
                      h('div', { className: 'bib-project-bar' },
                        h('button', {
                          type: 'button', className: 'bib-btn primary small',
                          onClick: () => { setTarget(currentProject); setModal('projectAddPapers') },
                        }, BtnIcon('upload'), t('projectAddPapers')),
                        h('button', {
                          type: 'button', className: 'bib-btn small',
                          onClick: () => { setSyncTargetId(String(currentProject.id)); setModal('sync') },
                        }, BtnIcon('collab'), (((syncStatus && syncStatus.projects) || []).some((x) => String(x.localProjectId) === String(currentProject.id)) ? '邀请与同步' : '发起协作')),
                        h('button', {
                          type: 'button', className: 'bib-btn small',
                          onClick: () => { setTarget(currentProject); setModal('projectEdit') },
                        }, t('projectEditTitle')),
                        h('button', { type: 'button', className: 'bib-btn small bib-danger', onClick: () => setConfirmDelete(currentProject) }, t('projectDelete'))
                      )
                    ) : null,
                    currentPapers.length
                      ? currentPapers.map((p) => h(PaperCard, {
                          key: p.uid, paper: p, t, onLocate: locatePaper, onRead: openReadDesk,
                          onToggleReading: toggleReading, inReading: readingUidSet.has(p.uid),
                          onReadingStatus: selected === 'reading' ? (paper, status) => setReadingStatus(paper, status) : null,
                          onProjects: (paper) => { setTarget(paper); setModal('projectPick') },
                          onRemoveProject: currentProject ? removeFromProject : null,
                          onClassify: (paper) => { setTarget(paper); setModal('classify') },
                          onAiClassify: (paper) => { setTarget(paper); setModal('aiClassify') },
                          onNote: (paper) => { setTarget(paper); setModal('note') },
                          onOpen: (paper) => { setTarget(paper); setModal('pdf') },
                          onCite: (paper) => { setTarget(paper); setModal('cite') },
                          onDelete: (paper) => { setPaperDeleteErr(''); setPaperToDelete(paper) },
                          onComments: (syncStatus && (syncStatus.projects || []).some((p) => !p.invalid))
                            ? (paper) => { setTarget(paper); setModal('comments') } : null,
                          // beta.13: scope the badge to the open local project so
                          // removed/other projects' comments never leak through.
                          commentCount: (() => {
                            if (!syncStatus) return 0
                            const pid = currentProject && String(currentProject.id)
                            const byProject = syncStatus.commentCountsByLocalProject
                            const counts = (pid && byProject && byProject[pid])
                              ? byProject[pid] : (syncStatus.commentCountsByUid || {})
                            return counts[p.uid] || 0
                          })(),
                          onWorthChange: setWorth,
                        }))
                      : h('div', { className: 'bib-empty' },
                          EmptyStateArt(),
                          h('strong', null, selected === 'search' ? (searching ? '…' : t('searchResults'))
                            : currentProject ? t('projectEmpty') : t('noPapers')),
                          h('span', null, selected === 'search' ? t('searchEmpty')
                            : currentProject ? t('projectEmptyHint') : t('noPapersHint'))
                        )
                  )
          )
        ),
        modal === 'upload' ? h(UploadDialog, {
          t, onClose: () => setModal(null),
          onDone: (okMsg, warnMsg, keepOpen, nextState) => {
            if (nextState) setState(nextState)
            if (!keepOpen) { setModal(null); load() }
            notify(okMsg, warnMsg)
          },
        }) : null,
        modal === 'settings' ? h(SettingsDialog, {
          t, onClose: () => setModal(null),
          onRuntimeInstalled: () => rpc('runtime_status', {}, 20000).then(setRuntimeInfo).catch(() => {}),
        }) : null,
        modal === 'folder' && folderInfo ? h(FolderDialog, {
          t, folderInfo, onClose: () => setModal(null),
          onDone: (okMsg) => { setModal(null); notify(okMsg) },
        }) : null,
        modal === 'addCategory' ? h(AddCategoryDialog, {
          t, nodes: (state && state.tree) || [],
          onClose: () => setModal(null),
          onDone: (okMsg, code, parent) => {
            setModal(null)
            if (parent) setExpanded((prev) => ({ ...prev, [parent]: true }))
            if (code) { setSelected(code); revealInTree(code) }
            notify(okMsg)
          },
        }) : null,
        modal === 'aiAddCategory' ? h(AiAddCategoryDialog, {
          t, nodes: (state && state.tree) || [],
          onClose: () => setModal(null),
          onDone: (okMsg, code, parent, warnMsg) => {
            setModal(null)
            if (parent) setExpanded((prev) => ({ ...prev, [parent]: true }))
            if (code) { setSelected(code); revealInTree(code) }
            notify(okMsg, warnMsg)
          },
        }) : null,
        modal === 'classify' && target ? h(ClassifyDialog, {
          t, paper: target, leaves: (state && state.leaves) || [],
          onClose: () => setModal(null),
          onDone: (okMsg, code) => {
            const dest = code || 'inbox'
            setModal(null); setSelected(dest); revealInTree(dest); notify(okMsg)
          },
        }) : null,
        modal === 'note' && target ? h(NoteDialog, {
          t, paper: target,
          onClose: () => setModal(null),
          onDone: (okMsg) => { setModal(null); notify(okMsg) },
        }) : null,
        modal === 'pdf' && target ? h(PdfDialog, {
          t, paper: target,
          onClose: () => setModal(null),
          onNotice: (msg) => setNotice({ type: 'ok', text: msg }),
        }) : null,
        modal === 'aiClassify' && target ? h(AiClassifyDialog, {
          t, paper: target, leaves: (state && state.leaves) || [],
          onClose: () => setModal(null),
          onDone: (okMsg, code) => {
            const dest = code || 'inbox'
            setModal(null); setSelected(dest); revealInTree(dest); notify(okMsg)
          },
        }) : null,
        modal === 'cite' ? h(CiteDialog, {
          t, paper: target, papers: currentPapers, onClose: () => setModal(null),
          onNotice: (msg) => setNotice({ type: 'ok', text: msg }),
        }) : null,
        modal === 'glossary' ? h(GlossaryDialog, {
          t, onClose: () => setModal(null), onOpenPaper: openReadDeskByUid,
        }) : null,
        modal === 'sync' ? h(SyncDialog, {
          t, projects, initialProjectId: syncTargetId, status: syncStatus,
          onClose: () => setModal(null),
          onDone: (changed) => {
            rpc('sync_status', {}, 30000).then((s) => setSyncStatus(s || null)).catch(() => {})
            if (changed) load()
          },
        }) : null,
        modal === 'comments' && target ? h(CommentDialog, {
          t, paper: target, status: syncStatus,
          localProjectId: currentProject ? currentProject.id : undefined,
          onClose: () => setModal(null),
          onStatus: (s) => setSyncStatus(s),
          onNotice: (msg) => notify(msg),
        }) : null,
        modal === 'projectCreate' ? h(ProjectEditDialog, {
          t, project: null, onClose: () => setModal(null),
          onDone: (msg, pr) => { setModal(null); notify(msg); if (pr) setSelected('project:' + pr.id) },
        }) : null,
        modal === 'projectEdit' && target ? h(ProjectEditDialog, {
          t, project: target, onClose: () => setModal(null),
          onDone: (msg) => { setModal(null); notify(msg) },
        }) : null,
        modal === 'projectPick' && target ? h(ProjectPickDialog, {
          t, paper: target, projects, onClose: () => setModal(null),
          onDone: (msg) => { setModal(null); if (msg) notify(msg) },
        }) : null,
        modal === 'feedback' ? h(BetaFeedbackDialog, {
          t, onClose: () => setModal(null), info: betaInfo, stats,
        }) : null,
        modal === 'projectAddPapers' && target ? h(ProjectAddPapersDialog, {
          t, project: target, allPapers, onClose: () => setModal(null),
          onDone: (msg) => { setModal(null); if (msg) notify(msg) },
        }) : null,
        confirmDelete ? h('div', {
          className: 'bib-mask',
          onClick: (e) => { if (e.target === e.currentTarget) setConfirmDelete(null) },
        },
          h('div', { className: 'bib-dialog', onClick: (e) => e.stopPropagation() },
            h('h3', null, t('projectDelete')),
            h('p', { className: 'bib-hint' }, t('projectDeleteConfirm', { name: confirmDelete.name })),
            h('div', { className: 'bib-dialog-foot' },
              h('button', { type: 'button', className: 'bib-btn', onClick: () => setConfirmDelete(null) }, t('cancel')),
              h('button', { type: 'button', className: 'bib-btn primary', onClick: () => deleteProject(confirmDelete) }, t('projectDelete'))
            )
          )
        ) : null,
        paperToDelete ? h('div', {
          className: 'bib-mask',
          onClick: (e) => {
            if (e.target === e.currentTarget && !paperDeleting) {
              setPaperToDelete(null)
              setPaperDeleteErr('')
            }
          },
        },
          h('div', { className: 'bib-dialog', onClick: (e) => e.stopPropagation(), style: { maxWidth: 560 } },
            h('h3', null, t('paperDeleteTitle')),
            h('p', { style: { fontWeight: 600, wordBreak: 'break-word' } }, t('paperDeleteConfirm', { title: paperToDelete.title || paperToDelete.uid })),
            h('p', { className: 'bib-hint' }, t('paperDeleteDetail')),
            h('p', { className: 'bib-hint' }, t('paperDeleteTrashHint')),
            paperDeleteErr ? h('p', { className: 'bib-msg error' }, paperDeleteErr) : null,
            h('div', { className: 'bib-dialog-foot' },
              h('button', {
                type: 'button', className: 'bib-btn', disabled: paperDeleting,
                onClick: () => { setPaperToDelete(null); setPaperDeleteErr('') },
              }, t('cancel')),
              h('button', {
                type: 'button', className: 'bib-btn bib-danger', disabled: paperDeleting,
                onClick: () => deletePaper(paperToDelete),
              }, paperDeleting ? t('paperDeleteBusy') : t('paperDelete'))
            )
          )
        ) : null,
        readDesk ? h('div', { className: 'bib-reader-mask' },
          h('div', {
            className: 'bib-reader-window',
            style: Object.assign(
              readerBox ? { width: readerBox.w + 'px', height: readerBox.h + 'px' } : {},
              { transform: 'translate(' + readerOffset.x + 'px,' + readerOffset.y + 'px)' }
            ),
          },
            // 标题栏由阅读页自带，这里只保留细拖动条（拖动/调整大小/双击铺满仍可用），避免两行重复
            h('div', {
              className: 'bib-reader-bar bib-reader-dragbar',
              style: { cursor: 'move' },
              title: '按住此处拖动位置；拖动窗口四边/四角可自由调整大小；双击恢复铺满',
              onMouseDown: startReaderDrag,
              onDoubleClick: () => {
                setReaderBox(null)
                setReaderOffset({ x: 0, y: 0 })
              },
            }),
            h('iframe', { key: readDesk.uid, className: 'bib-reader-frame', src: readDesk.url, title: '精读台' }),
            ...['n', 's', 'e', 'w', 'nw', 'ne', 'sw', 'se'].map((dir) =>
              h('div', {
                key: dir,
                className: 'bib-resize-handle bib-resize-' + dir,
                onMouseDown: (e) => startReaderResize(e, dir),
              })
            )
          )
        ) : null
      )
    }

    return {
      inject: ['slots', 'locale', 'layout'],
      apply(ctx) {
        ctx.effect(() => ctx.locale.register(NS, { en: messages.en, zh: messages.zh }), 'bio-library: locale')
        const t = makeT(ctx.locale.bind(NS))

        // 页面切换服务不可用时自动回退到浮层，保证任何 DSH 版本都不会白屏或报错
        const canPage = !!(ctx.layout && typeof ctx.layout.selectPanel === 'function')
        const readerBridge = {
          current: null,
          canPage,
          listeners: new Set(),
          floatOpener: null,
          subscribe(fn) {
            this.listeners.add(fn)
            return () => this.listeners.delete(fn)
          },
          setCurrent(desk) {
            this.current = desk
            this.listeners.forEach((fn) => fn(desk))
          },
          open(paper, page) {
            const url = RPC_BASE + '/read/' + encodeURIComponent(paper.uid) +
              (page ? '?page=' + encodeURIComponent(String(page)) : '')
            const desk = { uid: paper.uid, title: paper.title || paper.uid, url }
            this.setCurrent(desk)
            if (canPage) {
              try {
                // 始终停留在 'biolit' 面板：左侧 BioLit 论文库保持灰框，
                // 从 DSH 对话返回论文库时仍会回到上次的精读台
                ctx.layout.selectPanel(PANEL_ID)
                return
              } catch (e) { /* 切页失败则回退浮层 */ }
            }
            if (this.floatOpener) this.floatOpener(desk)
          },
          close() {
            this.setCurrent(null)
            if (canPage) {
              try {
                ctx.layout.selectPanel(PANEL_ID)
                return
              } catch (e) { /* 切页失败则回退浮层 */ }
            }
            if (this.floatOpener) this.floatOpener(null)
          },
        }

        // 阅读页消息：返回论文库、以及把 Ctrl+滚轮缩放交给 DSH 顶层统一处理
        // 放在常驻层，保证切到精读台独立页面（论文库面板卸载）后仍有效
        ctx.effect(() => {
          const onMessage = (event) => {
            const data = event.data
            if (!data || typeof data !== 'object') return
            if (data.type === 'biolit-close-reader') readerBridge.close()
            if (data.type === 'biolit-worth-changed') {
              window.dispatchEvent(new CustomEvent('biolit-worth-changed', { detail: data }))
            }
            // 不再让阅读页关闭本地滚轮缩放：iframe 内的 wheel 不会冒泡到父窗口，
            // 由阅读页本地做小步连续缩放并阻止 Electron 整页缩放即可
          }
          window.addEventListener('message', onMessage)
          return () => window.removeEventListener('message', onMessage)
        }, 'bio-library: reader messages')

        // Ctrl/⌘+滚轮：必须在 DSH 最外层拦下，否则 Electron 整页缩放与 PDF 缩放叠加成「乱放大」
        ctx.effect(() => {
          let lastWheelAt = 0
          const onReaderWheel = (e) => {
            if (!(e.ctrlKey || e.metaKey)) return
            const box = document.querySelector('.bib-reader-page, .bib-reader-window')
            if (!box) return
            const frame = box.querySelector('iframe.bib-reader-frame')
            if (!frame || !frame.contentWindow) return
            const r = frame.getBoundingClientRect()
            if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) return
            e.preventDefault()
            e.stopPropagation()
            e.stopImmediatePropagation()
            const now = Date.now()
            if (now - lastWheelAt < 30) return
            lastWheelAt = now
            const dy = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaMode === 2 ? e.deltaY * 400 : e.deltaY
            if (!dy) return
            frame.contentWindow.postMessage({
              type: 'biolit-pdf-zoom',
              dir: dy < 0 ? 1 : -1,
              x: e.clientX - r.left,
              y: e.clientY - r.top,
            }, '*')
          }
          window.addEventListener('wheel', onReaderWheel, { passive: false, capture: true })
          return () => window.removeEventListener('wheel', onReaderWheel, { capture: true })
        }, 'bio-library: reader wheel intercept')

        // 仅浮层兜底时才需要离开确认；独立页面模式下不存在误关 DSH 的问题
        ctx.effect(() => {
          const onBeforeUnload = (e) => {
            if (!document.querySelector('.bib-reader-window')) return
            e.preventDefault()
            e.returnValue = ''
            return ''
          }
          window.addEventListener('beforeunload', onBeforeUnload)
          return () => window.removeEventListener('beforeunload', onBeforeUnload)
        }, 'bio-library: float close guard')

        ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
          name: 'sidebar.panellist',
          id: PANEL_ID,
          order: 20,
          locale: NS,
          label: () => t('panel'),
        }, BioLitIcon))
        // 一次注入同时注册两个 main 页面：
        // 连续两次 slots.inject('main') 会相互覆盖，导致论文库主面板消失、页面一片空白
        ctx.slots.inject('main', () => [
          ctx.slots.register({
            name: 'main',
            key: PANEL_ID,
            locale: NS,
            inject: () => ({ tr: t, readerBridge }),
          }, (props) => h(PanelErrorBoundary, null, h(BioLitPanel, props))),
          // 精读台独立页面（与 DSH 会话、论文库平级，占满中栏）
          ctx.slots.register({
            name: 'main',
            key: READER_PANEL_ID,
            locale: NS,
            inject: () => ({ readerBridge }),
          }, (props) => h(PanelErrorBoundary, null, h(ReaderPage, props))),
        ])
      },
    }
  },
})
