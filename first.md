GitHub Copilot

下面给出一个面向 VS Code 的 note 插件设计建议，按优先级和实现考量分组，便于逐步迭代。

核心功能（必备）
- 新建/打开笔记：支持 Markdown（.md）为首选格式，自动保存到工作区或指定笔记目录。
- 侧边栏笔记树视图：TreeDataProvider，按文件夹/笔记本/标签显示，支持拖拽重命名/移动。
- 快速命令面板（Quick Pick）：新建笔记、搜索笔记、打开最近笔记、收藏笔记。
- 全文检索：基于内容和元数据（标题、标签、代码块）快速搜索，支持模糊匹配。
- 标签与元数据：YAML frontmatter 或 JSON metadata，支持多标签和创建时间/修改时间。
- 预览与编辑同步：Markdown 编辑器和内置预览（或使用内置 markdown-preview），支持代码块高亮和渲染数学公式。
- 快捷键：常用操作（新建、搜索、切换侧栏、插入模板）提供默认快捷键并可配置。
- Snippets/模板：常用笔记模板（会议记录、TODO、每日笔记）快速插入。

用户体验与集成（高优先）
- 与编辑器无缝集成：支持在任意文件中将选中内容快速保存为笔记（命令），或将片段插入笔记。
- 笔记链接/wikilinks：[[Note Title]] 风格内部链接，点击跳转并可自动创建目标笔记。
- 双向链接与引用视图：显示反向链接（哪些笔记引用当前笔记）。
- 快速笔记面板（Peek/QuickOpen）：用 Ctrl/Cmd+P 类似流式打开笔记。
- 多窗格/拆分视图支持：并排显示编辑与预览或两个笔记。

同步与备份（可选但重要）
- 存储适配器：文件系统（工作区）、SQLite/LevelDB、或基于 Git 的存储（将笔记提交到仓库）。
- 云同步选项：支持 GitHub Gist、OneDrive、Dropbox、自定义 WebDAV/REST（注意隐私与权限）。
- 本地加密：可选字段级或文件级加密，使用 VS Code SecretStorage 存放密钥。

协作与分享（高级）
- 导出/分享：导出为 PDF/HTML、复制为链接、生成可分享 Gist。
- 协作注释：简单评论/讨论（需后端），或与 GitHub Issues/PR 集成做讨论记录。

可扩展性与自定义
- 自定义元数据字段与自定义视图。
- 插件 API/命令暴露：允许其他扩展调用快速创建笔记命令或读写笔记元数据。
- 主题/样式自定义：为预览提供可配置 CSS 主题。

实现细节与建议
- 数据格式：Markdown + YAML frontmatter（title, tags, created, modified, id, alias）。
- 索引策略：监听文件系统变化 + 定期重建全文索引（可用 lunr.js 或 ripgrep 调用）。
- VS Code API：TreeDataProvider, WebviewPanel（复杂 UI）、workspace.fs, window.createTreeView, commands.registerCommand, workspace.onDidChangeTextDocument, SecretStorage, Memento（持久化设置）。
- 性能：大笔记库时采用延迟索引与分页加载，避免阻塞主线程（使用 Worker 或外部进程）。
- 安全与隐私：明确说明同步选项会把笔记上传到云端，提供本地优先选项；敏感数据提示与加密。

建议的默认命令列表（便于实现）
- note.createNew
- note.openRecent
- note.search
- note.toggleSidebar
- note.insertTemplate
- note.exportPdf
- note.syncNow
- note.toggleFavorite

测试与发布
- 单元测试：逻辑层（索引、标签解析、frontmatter 解析）用 Mocha + Sinon。
- 集成测试：模拟 workspace 文件变化，验证 Tree 视图和命令行为。
- 国际化：提供简体中文和英文（最少两种语言）。

最小可行产品（MVP）路线（建议迭代）
1. 文件系统存储的 Markdown 笔记、新建/打开/删除、侧边栏树视图、快速搜索。
2. 标签/frontmatter、预览渲染、快捷键与模板。
3. wikilinks、反向链接、导出功能。
4. 同步/备份与加密、协作功能。