/*
 Minimal Berry Note VS Code extension (JavaScript)
 Features:
 - stores notes in workspaceFolder/.notes
 - shows notes in Explorer view "Notes"
 - commands: note.createNew, note.openNote, note.refresh, note.toggleSidebar
*/
'use strict';

const vscode = require('vscode');
const path = require('path');
const fs = require('fs');

function getNonce() {
  let text = '';
  const possible = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  for (let i = 0; i < 32; i++) {
    text += possible.charAt(Math.floor(Math.random() * possible.length));
  }
  return text;
}

function sanitizeFileName(name) {
  return name.replace(/[\\/:*?"<>|]+/g, '-').replace(/\s+/g, '-').toLowerCase();
}

class NotesProvider {
  constructor(context) {
    this.context = context;
    this._meta = null; // loaded metadata for notebooks
    this._panel = null; // webview panel reference
  }

  refresh() {
    if (this._panel) {
      this.updateWebview();
    }
  }

  async updateWebview() {
    if (!this._panel) return;
    const notesDir = await this.ensureNotesDir();
    if (!notesDir) {
      // No workspace opened
      this._panel.webview.html = getSidebarHtml(this._panel.webview, []);
      return;
    }
    const notebooks = await this.getNotebookStructure(notesDir);
    this._panel.webview.html = getSidebarHtml(this._panel.webview, notebooks);
  }

  async getNotesRoot() {
    const folders = vscode.workspace.workspaceFolders;
    if (!folders || folders.length === 0) {
      return null;
    }
    return folders[0].uri.fsPath;
  }

  async ensureNotesDir() {
    const root = await this.getNotesRoot();
    if (!root) return null;
    const notesDir = path.join(root, '.notes');
    if (!fs.existsSync(notesDir)) {
      fs.mkdirSync(notesDir, { recursive: true });
    }
    await this._loadMeta(notesDir);
    return notesDir;
  }

  async _metaPath(notesDir) {
    return path.join(notesDir, '.meta.json');
  }

  async _loadMeta(notesDir) {
    try {
      const metaFile = await this._metaPath(notesDir);
      if (fs.existsSync(metaFile)) {
        const raw = fs.readFileSync(metaFile, 'utf8');
        this._meta = JSON.parse(raw || '{}');
      } else {
        this._meta = {};
      }
    } catch (e) {
      this._meta = {};
    }
  }

  async _saveMeta(notesDir) {
    try {
      const metaFile = await this._metaPath(notesDir);
      fs.writeFileSync(metaFile, JSON.stringify(this._meta || {}, null, 2), 'utf8');
    } catch (e) {
      // ignore write errors
    }
  }

  async listNotes(dir) {
    const entries = [];
    try {
      const items = fs.readdirSync(dir, { withFileTypes: true });
      for (const it of items) {
        const full = path.join(dir, it.name);
        if (it.isDirectory()) {
          entries.push({ type: 'folder', label: it.name, path: full });
        } else if (it.isFile() && it.name.endsWith('.md')) {
          entries.push({ type: 'file', label: it.name, path: full });
        }
      }
      // sort folders then files
      entries.sort((a,b) => {
        if (a.type === b.type) return a.label.localeCompare(b.label, undefined, { sensitivity: 'base' });
        return a.type === 'folder' ? -1 : 1;
      });
    } catch (err) {
      // ignore
    }
    return entries;
  }

  // count markdown files recursively in a folder
  countNotes(dir) {
    let count = 0;
    try {
      const items = fs.readdirSync(dir, { withFileTypes: true });
      for (const it of items) {
        const full = path.join(dir, it.name);
        if (it.isDirectory()) {
          count += this.countNotes(full);
        } else if (it.isFile() && it.name.endsWith('.md')) {
          count++;
        }
      }
    } catch (e) {
      // ignore
    }
    return count;
  }

  async getChildren(element) {
    // Top level: show notebooks (folders under .notes)
    if (!element) {
      try {
        const notesDir = await this.ensureNotesDir();
        if (!notesDir) return [];
        // list only folders (notebooks)
        const items = fs.readdirSync(notesDir, { withFileTypes: true });
        const notebooks = [];
        for (const it of items) {
          const full = path.join(notesDir, it.name);
          if (it.isDirectory()) {
            notebooks.push({ type: 'notebook', label: it.name, path: full });
          }
        }
        // if no notebooks but there are md files in notesDir, show a 'Root' notebook
        const mdFiles = (fs.existsSync(notesDir) ? fs.readdirSync(notesDir) : []).filter(n => n.endsWith('.md'));
        if (notebooks.length === 0 && mdFiles.length > 0) {
          notebooks.push({ type: 'notebook', label: 'Root', path: notesDir });
        }
        notebooks.sort((a,b) => a.label.localeCompare(b.label, undefined, { sensitivity: 'base' }));
        return notebooks.map(n => ({ ...n, parent: notesDir }));
      } catch (err) {
        console.error('NotesProvider.getChildren (top):', err && err.stack ? err.stack : err);
        return [];
      }
    }

    // If element is a notebook, show sections (subfolders) and pages (md files)
    if (element.type === 'notebook' || element.type === 'folder' ) {
      const children = await this.listNotes(element.path);
      // convert to section/page types: folders -> section, files -> page
      const result = children.map(c => ({ ...c, parent: element.path, type: c.type === 'folder' ? 'section' : 'page' }));
      return result;
    }

    // If element is a section, list pages inside
    if (element.type === 'section') {
      const children = await this.listNotes(element.path);
      return children.map(c => ({ ...c, parent: element.path }));
    }

    return [];
  }

  getTreeItem(element) {
    if (!element || !element.label) return new vscode.TreeItem('');
    // Folder -> notebook style
    if (element.type === 'notebook') {
      const count = this.countNotes(element.path);
      const emoji = (this._meta && this._meta[element.label] && this._meta[element.label].emoji) || '';
      const display = (emoji ? `${emoji} ` : '') + element.label;
      const ti = new vscode.TreeItem(display, vscode.TreeItemCollapsibleState.Collapsed);
      ti.contextValue = 'notesNotebook';
      ti.resourceUri = vscode.Uri.file(element.path);
      ti.description = count > 0 ? `${count} notes` : '';
      ti.tooltip = element.path;
      ti.iconPath = new vscode.ThemeIcon('book');
      return ti;
    }

    if (element.type === 'section') {
      const name = element.label;
      const ti = new vscode.TreeItem(name, vscode.TreeItemCollapsibleState.Collapsed);
      ti.contextValue = 'notesSection';
      ti.resourceUri = vscode.Uri.file(element.path);
      ti.description = '';
      ti.tooltip = element.path;
      ti.iconPath = new vscode.ThemeIcon('symbol-structure');
      return ti;
    }

    // File -> note style (hide extension, show modified time)
  const nameNoExt = path.basename(element.path, '.md');
  const ti = new vscode.TreeItem(nameNoExt, vscode.TreeItemCollapsibleState.None);
    ti.command = {
      command: 'note.openNote',
      title: 'Open Note',
      arguments: [vscode.Uri.file(element.path)]
    };
    ti.contextValue = 'notesFile';
    ti.resourceUri = vscode.Uri.file(element.path);
    ti.tooltip = element.path;
    try {
      const stat = fs.statSync(element.path);
      ti.description = new Date(stat.mtime).toLocaleString();
    } catch (e) {
      ti.description = '';
    }
    ti.iconPath = new vscode.ThemeIcon('file');
    return ti;
  }

  async createNote(title) {
    const notesDir = await this.ensureNotesDir();
    if (!notesDir) {
      vscode.window.showErrorMessage('Open a workspace folder first to create notes.');
      return;
    }
    const slug = sanitizeFileName(title || 'untitled');
    let filePath = path.join(notesDir, `${slug}.md`);
    let i = 1;
    while (fs.existsSync(filePath)) {
      filePath = path.join(notesDir, `${slug}-${i}.md`);
      i++;
    }
    const now = new Date().toISOString();
    const content = `---\ntitle: ${title}\ncreated: ${now}\nmodified: ${now}\n---\n\n# ${title}\n\n`;
    fs.writeFileSync(filePath, content, { encoding: 'utf8' });
    this.refresh();
    const doc = await vscode.workspace.openTextDocument(filePath);
    await vscode.window.showTextDocument(doc);
  }

  async createNotebook(name) {
    const notesDir = await this.ensureNotesDir();
    if (!notesDir) {
      vscode.window.showErrorMessage('Open a workspace folder first to create notebooks.');
      return;
    }
    const slug = sanitizeFileName(name || 'notebook');
    let folderPath = path.join(notesDir, slug);
    let i = 1;
    while (fs.existsSync(folderPath)) {
      folderPath = path.join(notesDir, `${slug}-${i}`);
      i++;
    }
    fs.mkdirSync(folderPath, { recursive: true });
    // create an index note
    const now = new Date().toISOString();
    const indexFile = path.join(folderPath, 'README.md');
    const content = `---\ntitle: ${name}\ncreated: ${now}\nmodified: ${now}\n---\n\n# ${name}\n\n`;
    fs.writeFileSync(indexFile, content, { encoding: 'utf8' });
    this.refresh();
    const doc = await vscode.workspace.openTextDocument(indexFile);
    await vscode.window.showTextDocument(doc);
  }

  async pickNotebook() {
    const notesDir = await this.ensureNotesDir();
    if (!notesDir) {
      vscode.window.showErrorMessage('Open a workspace folder first.');
      return null;
    }
    const items = fs.readdirSync(notesDir, { withFileTypes: true });
    const folders = items.filter(it => it.isDirectory()).map(it => ({ label: it.name, path: path.join(notesDir, it.name) }));
    if (folders.length === 0) {
      vscode.window.showInformationMessage('No notebooks found. Create one with Note: Create Notebook.');
      return null;
    }
    const pick = await vscode.window.showQuickPick(folders.map(f => ({ label: f.label, description: f.path, path: f.path })), { placeHolder: 'Select a notebook' });
    if (!pick) return null;
    return pick.path;
  }

  async createNoteInNotebook(title, notebookPath) {
    const notesDir = await this.ensureNotesDir();
    if (!notesDir) {
      vscode.window.showErrorMessage('Open a workspace folder first to create notes.');
      return;
    }
    let folder = notebookPath;
    if (!folder) {
      folder = await this.pickNotebook();
      if (!folder) return;
    }
    const slug = sanitizeFileName(title || 'untitled');
    let filePath = path.join(folder, `${slug}.md`);
    let i = 1;
    while (fs.existsSync(filePath)) {
      filePath = path.join(folder, `${slug}-${i}.md`);
      i++;
    }
    const now = new Date().toISOString();
    const content = `---\ntitle: ${title}\ncreated: ${now}\nmodified: ${now}\n---\n\n# ${title}\n\n`;
    fs.writeFileSync(filePath, content, { encoding: 'utf8' });
    this.refresh();
    const doc = await vscode.workspace.openTextDocument(filePath);
    await vscode.window.showTextDocument(doc);
  }

  async pickAndOpenNote() {
    const root = await this.getNotesRoot();
    if (!root) {
      vscode.window.showErrorMessage('Open a workspace folder first to open notes.');
      return;
    }
    const notesDir = path.join(root, '.notes');
    if (!fs.existsSync(notesDir)) {
      vscode.window.showInformationMessage('No notes yet. Create one with Note: Create New Note.');
      return;
    }
    const list = await this._gatherAllNotes(notesDir);
    if (list.length === 0) {
      vscode.window.showInformationMessage('No notes found.');
      return;
    }
    const pick = await vscode.window.showQuickPick(list.map(f => ({ label: f.name, description: f.relPath, full: f.path })), { placeHolder: 'Select a note to open' });
    if (pick && pick.full) {
      const doc = await vscode.workspace.openTextDocument(pick.full);
      await vscode.window.showTextDocument(doc);
    }
  }

  async _gatherAllNotes(dir, rootDir) {
    rootDir = rootDir || dir;
    const results = [];
    const items = fs.readdirSync(dir, { withFileTypes: true });
    for (const it of items) {
      const full = path.join(dir, it.name);
      if (it.isDirectory()) {
        results.push(...await this._gatherAllNotes(full, rootDir));
      } else if (it.isFile() && it.name.endsWith('.md')) {
        results.push({ name: it.name, path: full, relPath: path.relative(rootDir, full) });
      }
    }
    return results;
  }

  // Return structured notebook -> sections -> pages data for dashboard
  async getNotebookStructure() {
    const notesDir = await this.ensureNotesDir();
    if (!notesDir) return [];
    const meta = this._meta || {};
    const items = fs.readdirSync(notesDir, { withFileTypes: true });
    const notebooks = [];

    // gather folders as notebooks
    for (const it of items) {
      const full = path.join(notesDir, it.name);
      if (it.isDirectory()) {
        const nb = { name: it.name, path: full, emoji: (meta[it.name] && meta[it.name].emoji) || '', sections: [], pages: [] };
        // list sections (subfolders) and pages in this notebook
        const sub = fs.readdirSync(full, { withFileTypes: true });
        for (const s of sub) {
          const sfull = path.join(full, s.name);
          if (s.isDirectory()) {
            const pages = [];
            const subItems = fs.readdirSync(sfull, { withFileTypes: true });
            for (const p of subItems) {
              if (p.isFile() && p.name.endsWith('.md')) {
                const pfull = path.join(sfull, p.name);
                const stat = fs.statSync(pfull);
                pages.push({ name: path.basename(p.name, '.md'), path: pfull, mtime: stat.mtimeMs });
              }
            }
            nb.sections.push({ name: s.name, path: sfull, pages });
          } else if (s.isFile() && s.name.endsWith('.md')) {
            const pfull = path.join(full, s.name);
            const stat = fs.statSync(pfull);
            nb.pages.push({ name: path.basename(s.name, '.md'), path: pfull, mtime: stat.mtimeMs });
          }
        }
        notebooks.push(nb);
      }
    }

    // also include root-level md files as a Root notebook if present
    const rootMd = items.filter(it => it.isFile() && it.name.endsWith('.md'));
    if (rootMd.length > 0) {
      const pages = rootMd.map(p => {
        const pfull = path.join(notesDir, p.name);
        const stat = fs.statSync(pfull);
        return { name: path.basename(p.name, '.md'), path: pfull, mtime: stat.mtimeMs };
      });
      notebooks.unshift({ name: 'Root', path: notesDir, emoji: '', sections: [], pages });
    }

    // sort notebooks
    notebooks.sort((a,b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
    return notebooks;
  }

  async setNotebookColor(notebookName) {
    const notesDir = await this.ensureNotesDir();
    if (!notesDir) return;

    const choices = [
      { label: '紫色', emoji: '🟣' },
      { label: '蓝色', emoji: '🔵' },
      { label: '绿色', emoji: '🟢' },
      { label: '黄色', emoji: '🟡' },
      { label: '橙色', emoji: '🟠' },
      { label: '红色', emoji: '🔴' },
      { label: '灰色(清除)', emoji: '' }
    ];
    const pick = await vscode.window.showQuickPick(choices.map(c => ({ label: c.emoji ? `${c.emoji} ${c.label}` : c.label, emoji: c.emoji })), { placeHolder: `Choose color for ${notebookName}` });
    if (!pick) return;
    // load meta, set emoji
    await this._loadMeta(notesDir);
    this._meta = this._meta || {};
    this._meta[notebookName] = this._meta[notebookName] || {};
    this._meta[notebookName].emoji = pick.emoji || '';
    await this._saveMeta(notesDir);
  }

  // WebviewViewProvider method
  async resolveWebviewView(webviewView, context, token) {
    this._panel = webviewView;
    webviewView.webview.options = {
      enableScripts: true,
      localResourceRoots: []
    };

    // Set initial empty content
    webviewView.webview.html = '<html><body>Loading...</body></html>';

    // Load content immediately
    await this.updateWebview();

    // Handle messages from webview
    webviewView.webview.onDidReceiveMessage(async (message) => {
      switch (message.command) {
        case 'openNote':
          try {
            const noteUri = vscode.Uri.file(message.path);
            await vscode.commands.executeCommand('vscode.open', noteUri);
          } catch (error) {
            vscode.window.showErrorMessage(`Failed to open note: ${error.message}`);
          }
          break;
        case 'createNote':
          await this.createNoteInNotebook(message.title, message.notebookPath);
          this.refresh();
          break;
        case 'createSection':
          const sectionPath = path.join(message.notebookPath, message.sectionName);
          if (!fs.existsSync(sectionPath)) {
            fs.mkdirSync(sectionPath, { recursive: true });
          }
          this.refresh();
          break;
        case 'setNotebookColor':
          await this.setNotebookColor(message.notebookName);
          this.refresh();
          // Show success message
          vscode.window.showInformationMessage(`Color updated for notebook "${message.notebookName}"`);
          break;
      }
    }, undefined, this.context.subscriptions);

    // Handle visibility changes - reload content when visible
    webviewView.onDidChangeVisibility(() => {
      if (webviewView.visible) {
        this.updateWebview();
      }
    }, undefined, this.context.subscriptions);

    // Handle disposal
    webviewView.onDidDispose(() => {
      this._panel = null;
    }, undefined, this.context.subscriptions);
  }
}

/** @param {vscode.ExtensionContext} context */
function activate(context) {
  const provider = new NotesProvider(context);
  context.subscriptions.push(vscode.window.registerWebviewViewProvider('notesView', provider));

  // Notes Dashboard removed

  context.subscriptions.push(
    vscode.commands.registerCommand('note.refresh', () => provider.refresh()),
    vscode.commands.registerCommand('note.createNotebook', async () => {
      const name = await vscode.window.showInputBox({ prompt: 'Notebook name' });
      if (typeof name === 'undefined' || !name) return;
      await provider.createNotebook(name);
    }),
    vscode.commands.registerCommand('note.createNoteInNotebook', async (element) => {
      // If called from a tree item, try to use its path when it's a folder
      if (element && element.type === 'folder' && element.path) {
        const title = await vscode.window.showInputBox({ prompt: 'Note title' });
        if (typeof title === 'undefined' || !title) return;
        await provider.createNoteInNotebook(title, element.path);
        return;
      }
      const title = await vscode.window.showInputBox({ prompt: 'Note title' });
      if (typeof title === 'undefined' || !title) return;
      await provider.createNoteInNotebook(title);
    }),
    vscode.commands.registerCommand('note.createNew', async () => {
      const title = await vscode.window.showInputBox({ prompt: 'Note title' });
      if (typeof title === 'undefined') return;
      await provider.createNote(title || 'Untitled');
    }),
    vscode.commands.registerCommand('note.openNote', async (uri) => {
      if (uri && uri.fsPath) {
        const doc = await vscode.workspace.openTextDocument(uri.fsPath);
        await vscode.window.showTextDocument(doc);
        return;
      }
      await provider.pickAndOpenNote();
    }),
    vscode.commands.registerCommand('note.toggleSidebar', async () => {
      // Reveal the explorer view (Notes is contributed under explorer)
      await vscode.commands.executeCommand('workbench.view.explorer');
      // Optionally focus the view
      try { await vscode.commands.executeCommand('workbench.files.action.focusFilesExplorer'); } catch (e) { }
    }),
    vscode.commands.registerCommand('note.openDashboard', async () => {
      const notesDir = await provider.ensureNotesDir();
      if (!notesDir) {
        vscode.window.showErrorMessage('Open a workspace folder first.');
        return;
      }

      const panel = vscode.window.createWebviewPanel(
        'noteDashboard',
        'Notes Dashboard',
        vscode.ViewColumn.One,
        {
          enableScripts: true,
          localResourceRoots: [vscode.Uri.file(notesDir)]
        }
      );

      const notebooks = await provider.getNotebookStructure(notesDir);

      panel.webview.html = getDashboardHtml(panel.webview, notebooks);

      // Handle messages from the webview
      panel.webview.onDidReceiveMessage(async (message) => {
        switch (message.command) {
          case 'openNote':
            const noteUri = vscode.Uri.file(message.path);
            await vscode.commands.executeCommand('vscode.open', noteUri);
            break;
          case 'createNote':
            await provider.createNoteInNotebook(message.notebook, message.section);
            provider.refresh();
            // Refresh the dashboard
            const updatedNotebooks = await provider.getNotebookStructure(notesDir);
            panel.webview.html = getDashboardHtml(panel.webview, updatedNotebooks);
            break;
          case 'createSection':
            const sectionPath = path.join(notesDir, message.notebook, message.sectionName);
            if (!fs.existsSync(sectionPath)) {
              fs.mkdirSync(sectionPath, { recursive: true });
            }
            provider.refresh();
            const updatedNotebooks2 = await provider.getNotebookStructure(notesDir);
            panel.webview.html = getDashboardHtml(panel.webview, updatedNotebooks2);
            break;
        }
      });
    })
  );

  // command: set notebook color (emoji)
  context.subscriptions.push(vscode.commands.registerCommand('note.setNotebookColor', async (element) => {
    // element may be a notebook tree item or undefined
    const notesDir = await provider.ensureNotesDir();
    if (!notesDir) {
      vscode.window.showErrorMessage('Open a workspace folder first.');
      return;
    }
    let notebookName = null;
    if (element && (element.type === 'notebook' || element.type === 'folder')) {
      notebookName = element.label;
      // strip emoji prefix if present
      notebookName = notebookName.replace(/^\p{Emoji_Presentation}?\s*/u, '');
    }
    // choose notebook if not provided
    if (!notebookName) {
      const items = fs.readdirSync(notesDir, { withFileTypes: true }).filter(it => it.isDirectory()).map(it => it.name);
      if (items.length === 0) {
        vscode.window.showInformationMessage('No notebooks found. Create one first.');
        return;
      }
      const pick = await vscode.window.showQuickPick(items, { placeHolder: 'Select notebook to color' });
      if (!pick) return;
      notebookName = pick;
    }

    const choices = [
      { label: '紫色', emoji: '🟣' },
      { label: '蓝色', emoji: '🔵' },
      { label: '绿色', emoji: '🟢' },
      { label: '黄色', emoji: '🟡' },
      { label: '橙色', emoji: '🟠' },
      { label: '红色', emoji: '🔴' },
      { label: '灰色(清除)', emoji: '' }
    ];
    const pick = await vscode.window.showQuickPick(choices.map(c => ({ label: c.emoji ? `${c.emoji} ${c.label}` : c.label, emoji: c.emoji })), { placeHolder: `Choose color for ${notebookName}` });
    if (!pick) return;
    // load meta, set emoji
    await provider._loadMeta(notesDir);
    provider._meta = provider._meta || {};
    provider._meta[notebookName] = provider._meta[notebookName] || {};
    provider._meta[notebookName].emoji = pick.emoji || '';
    await provider._saveMeta(notesDir);
    provider.refresh();
  }));
}

function deactivate() {}

function getDashboardHtml(webview, notebooks) {
  const nonce = getNonce();

  return `<!DOCTYPE html>
<html lang="en">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title>Notes Dashboard</title>
    <style>
        body {
            font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
            margin: 0;
            padding: 20px;
            background-color: #f5f5f5;
        }
        .notebook-grid {
            display: grid;
            grid-template-columns: repeat(auto-fill, minmax(300px, 1fr));
            gap: 20px;
        }
        .notebook-card {
            background: white;
            border-radius: 8px;
            box-shadow: 0 2px 8px rgba(0,0,0,0.1);
            overflow: hidden;
            transition: transform 0.2s;
        }
        .notebook-card:hover {
            transform: translateY(-2px);
            box-shadow: 0 4px 16px rgba(0,0,0,0.15);
        }
        .notebook-header {
            padding: 16px;
            background: linear-gradient(135deg, #667eea 0%, #764ba2 100%);
            color: white;
            display: flex;
            align-items: center;
            gap: 12px;
        }
        .notebook-emoji {
            font-size: 24px;
        }
        .notebook-title {
            font-size: 18px;
            font-weight: 600;
            margin: 0;
        }
        .notebook-content {
            padding: 16px;
        }
        .section {
            margin-bottom: 16px;
        }
        .section-title {
            font-size: 14px;
            font-weight: 600;
            color: #666;
            margin-bottom: 8px;
            display: flex;
            align-items: center;
            gap: 8px;
        }
        .section-title::before {
            content: '';
            width: 4px;
            height: 4px;
            background: #666;
            border-radius: 50%;
        }
        .page-list {
            display: flex;
            flex-direction: column;
            gap: 4px;
        }
        .page-item {
            padding: 8px 12px;
            border-radius: 4px;
            background: #f8f9fa;
            cursor: pointer;
            transition: background-color 0.2s;
            font-size: 14px;
            color: #333;
            text-decoration: none;
            display: block;
        }
        .page-item:hover {
            background: #e9ecef;
        }
        .empty-section {
            color: #999;
            font-style: italic;
            padding: 8px 12px;
        }
        .add-buttons {
            margin-top: 16px;
            display: flex;
            gap: 8px;
        }
        .add-btn {
            padding: 6px 12px;
            border: 1px solid #ddd;
            background: white;
            border-radius: 4px;
            cursor: pointer;
            font-size: 12px;
            transition: background-color 0.2s;
        }
        .add-btn:hover {
            background: #f8f9fa;
        }
        .no-notebooks {
            text-align: center;
            color: #666;
            font-size: 18px;
            margin-top: 100px;
        }
    </style>
</head>
<body>
    <div id="dashboard">
        ${notebooks.length === 0 ? '<div class="no-notebooks">No notebooks found. Create one using the sidebar.</div>' : ''}
        <div class="notebook-grid">
            ${notebooks.map(notebook => `
                <div class="notebook-card">
                    <div class="notebook-header">
                        <span class="notebook-emoji">${notebook.emoji || '📓'}</span>
                        <h3 class="notebook-title">${notebook.name}</h3>
                    </div>
                    <div class="notebook-content">
                        ${notebook.sections.map(section => `
                            <div class="section">
                                <div class="section-title">${section.name}</div>
                                <div class="page-list">
                                    ${section.pages.length === 0 ? 
                                        '<div class="empty-section">No pages yet</div>' :
                                        section.pages.map(page => `
                                            <div class="page-item" onclick='openNote(${JSON.stringify(page.path)})'>${page.name}</div>
                                        `).join('')
                                    }
                                </div>
                            </div>
                        `).join('')}
            <div class="add-buttons">
              <button class="add-btn" data-action="add-page" data-notebook=${JSON.stringify(notebook.name)} data-section=${JSON.stringify(notebook.sections[0]?.name || "General")}>+ Add Page</button>
              <button class="add-btn" data-action="add-section" data-notebook=${JSON.stringify(notebook.name)}>+ Add Section</button>
            </div>
                    </div>
                </div>
            `).join('')}
        </div>
    </div>

    <script nonce="${nonce}">
        const vscode = acquireVsCodeApi();

        function openNote(path) {
            vscode.postMessage({
                command: 'openNote',
                path: path
            });
        }

        function createNote(notebook, section) {
            vscode.postMessage({
                command: 'createNote',
                notebook: notebook,
                section: section
            });
        }

        function createSection(notebook) {
            const sectionName = prompt('Enter section name:');
            if (sectionName) {
                vscode.postMessage({
                    command: 'createSection',
                    notebook: notebook,
                    sectionName: sectionName
                });
            }
        }
    </script>
</body>
</html>`;
}

function getSidebarHtml(webview, notebooks) {
  const nonce = getNonce();

  return `<!DOCTYPE html>
<html lang="en">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title>Notes Sidebar</title>
    <style>
        body {
            font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
            margin: 0;
            padding: 8px;
            background-color: var(--vscode-sideBar-background);
            color: var(--vscode-sideBar-foreground);
            font-size: 13px;
            line-height: 1.4;
        }
        .notebook {
            margin-bottom: 12px;
            border-radius: 6px;
            overflow: hidden;
            background-color: var(--vscode-sideBar-background);
            border: 1px solid var(--vscode-widget-border);
        }
        .notebook:hover {
            background-color: var(--vscode-list-hoverBackground);
        }
        .notebook-header {
            padding: 8px 12px;
            background: linear-gradient(135deg, #667eea 0%, #764ba2 100%);
            color: white;
            display: flex;
            align-items: center;
            gap: 8px;
            cursor: pointer;
            font-weight: 600;
            position: relative;
        }
        .notebook-emoji {
            font-size: 16px;
        }
        .notebook-title {
            flex: 1;
            font-size: 14px;
        }
        .notebook-toggle {
            font-size: 12px;
            opacity: 0.8;
        }
        .header-actions {
            display: flex;
            gap: 2px;
            opacity: 0;
            transition: opacity 0.2s;
        }
        .notebook:hover .header-actions {
            opacity: 1;
        }
        .header-action-btn {
            padding: 2px 6px;
            border: none;
            background: rgba(255,255,255,0.2);
            color: white;
            border-radius: 3px;
            cursor: pointer;
            font-size: 10px;
            transition: background-color 0.1s;
        }
        .header-action-btn:hover {
            background: rgba(255,255,255,0.3);
        }
        .notebook-content {
            padding: 4px 0;
        }
        .section {
            margin: 2px 0;
        }
        .section-header {
            padding: 4px 12px 4px 24px;
            cursor: pointer;
            display: flex;
            align-items: center;
            gap: 6px;
            font-weight: 500;
            color: var(--vscode-sideBarTitle-foreground);
        }
        .section-toggle {
            font-size: 10px;
            opacity: 0.7;
        }
        .page-list {
            margin-left: 12px;
        }
        .page-item {
            padding: 2px 12px 2px 36px;
            cursor: pointer;
            display: flex;
            align-items: center;
            gap: 6px;
            border-radius: 3px;
            font-size: 12px;
            color: var(--vscode-sideBar-foreground);
            text-decoration: none;
            transition: background-color 0.1s;
        }
        .page-item:hover {
            background-color: var(--vscode-list-hoverBackground);
        }
        .page-icon {
            font-size: 11px;
            opacity: 0.7;
        }
        .page-title {
            flex: 1;
            overflow: hidden;
            text-overflow: ellipsis;
            white-space: nowrap;
        }
        .page-time {
            font-size: 10px;
            opacity: 0.6;
            margin-left: auto;
        }
        .empty-section {
            padding: 4px 12px 4px 36px;
            color: var(--vscode-descriptionForeground);
            font-style: italic;
            font-size: 11px;
        }
        .no-notebooks {
            text-align: center;
            color: var(--vscode-descriptionForeground);
            font-size: 13px;
            padding: 40px 20px;
        }
        .collapsed .notebook-content,
        .collapsed .page-list {
            display: none;
        }
    </style>
</head>
<body>
    <div id="sidebar">
        ${notebooks.length === 0 ? '<div class="no-notebooks">No notebooks found.<br>Create one using commands.</div>' : ''}
        ${notebooks.map((notebook, nbIndex) => `
            <div class="notebook" data-notebook="${notebook.name}">
                <div class="notebook-header" onclick="toggleNotebook(${nbIndex})">
                    <span class="notebook-emoji">${notebook.emoji || '📓'}</span>
                    <span class="notebook-title">${notebook.name}</span>
                    <div class="header-actions">
                        <button class="header-action-btn" data-action="create-note" data-notebook=${JSON.stringify(notebook.name)} data-path=${JSON.stringify(notebook.path)} title="Add Note">📄</button>
                        <button class="header-action-btn" data-action="create-section" data-notebook=${JSON.stringify(notebook.name)} data-path=${JSON.stringify(notebook.path)} title="Add Section">📁</button>
                        <button class="header-action-btn" data-action="set-color" data-notebook=${JSON.stringify(notebook.name)} title="Set Color">🎨</button>
                    </div>
                    <span class="notebook-toggle">▼</span>
                </div>
                <div class="notebook-content">
                    ${notebook.sections.map((section, secIndex) => `
                        <div class="section" data-section="${section.name}">
                            <div class="section-header" onclick="toggleSection(${nbIndex}, ${secIndex})">
                                <span class="section-toggle">▼</span>
                                <span>${section.name}</span>
                            </div>
                            <div class="page-list">
                                ${section.pages.length === 0 ?
                                    '<div class="empty-section">No pages</div>' :
                                    section.pages.map(page => `
                                        <div class="page-item" onclick='openNote(${JSON.stringify(page.path)})'>
                                            <span class="page-icon">📄</span>
                                            <span class="page-title">${page.name}.md</span>
                                            <span class="page-time">${new Date(page.mtime).toLocaleDateString()}</span>
                                        </div>
                                    `).join('')
                                }
                            </div>
                        </div>
                    `).join('')}
                    ${notebook.pages.map(page => `
                        <div class="page-item" onclick='openNote(${JSON.stringify(page.path)})'>
                            <span class="page-icon">📄</span>
                            <span class="page-title">${page.name}.md</span>
                            <span class="page-time">${new Date(page.mtime).toLocaleDateString()}</span>
                        </div>
                    `).join('')}
                </div>
            </div>
        `).join('')}
    </div>

    <script nonce="${nonce}">
        const vscode = acquireVsCodeApi();

        function openNote(path) {
            vscode.postMessage({
                command: 'openNote',
                path: path
            });
        }

        function createNote(notebookName, notebookPath) {
            const title = prompt('Enter note title:');
            if (title) {
                vscode.postMessage({
                    command: 'createNote',
                    title: title,
                    notebookPath: notebookPath
                });
            }
        }

        function createSection(notebookName, notebookPath) {
            const sectionName = prompt('Enter section name:');
            if (sectionName) {
                vscode.postMessage({
                    command: 'createSection',
                    notebookName: notebookName,
                    notebookPath: notebookPath,
                    sectionName: sectionName
                });
            }
        }

        function setColor(notebookName) {
            vscode.postMessage({
                command: 'setNotebookColor',
                notebookName: notebookName
            });
        }

    // Attach button handlers for header actions and dashboard add buttons
    (function attachHandlers(){
      try {
        // header action buttons (in sidebar)
        document.querySelectorAll('.header-action-btn').forEach(btn => {
          btn.addEventListener('click', (e) => {
            e.stopPropagation();
            const action = btn.dataset.action;
            const nb = btn.dataset.notebook;
            const p = btn.dataset.path;
            if (action === 'create-note') {
              createNote(nb, p);
            } else if (action === 'create-section') {
              createSection(nb, p);
            } else if (action === 'set-color') {
              setColor(nb);
            }
          });
        });

        // dashboard add buttons
        document.querySelectorAll('.add-btn').forEach(btn => {
          btn.addEventListener('click', (e) => {
            e.stopPropagation();
            const action = btn.dataset.action;
            const nb = btn.dataset.notebook;
            const sec = btn.dataset.section;
            if (action === 'add-page') {
              createNote(nb, sec);
            } else if (action === 'add-section') {
              createSection(nb);
            }
          });
        });
      } catch (err) {
        // ignore errors in attaching handlers
        console.error('attachHandlers error', err);
      }
    })();

        function toggleNotebook(index) {
            const notebook = document.querySelectorAll('.notebook')[index];
            notebook.classList.toggle('collapsed');
            const toggle = notebook.querySelector('.notebook-toggle');
            toggle.textContent = notebook.classList.contains('collapsed') ? '▶' : '▼';
        }

        function toggleSection(nbIndex, secIndex) {
            const sections = document.querySelectorAll('.section');
            let count = 0;
            for (let i = 0; i < sections.length; i++) {
                const section = sections[i];
                const notebook = section.closest('.notebook');
                if (notebook === document.querySelectorAll('.notebook')[nbIndex]) {
                    if (count === secIndex) {
                        section.classList.toggle('collapsed');
                        const toggle = section.querySelector('.section-toggle');
                        toggle.textContent = section.classList.contains('collapsed') ? '▶' : '▼';
                        break;
                    }
                    count++;
                }
            }
        }
    </script>
</body>
</html>`;
}

module.exports = { activate, deactivate };
