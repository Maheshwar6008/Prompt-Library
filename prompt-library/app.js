(function () {
  'use strict';

  // Storage keys and helpers
  const STORAGE_KEY = 'promptLibrary.items.v1';
  const EXPORT_VERSION = '1.0.0';
  const BACKUP_PREFIX = 'promptLibrary.backup.'; // backup key prefix
  // Security & Performance limits
  const MAX_PROMPTS = 1000;
  const MAX_PROMPT_CONTENT_LENGTH = 20000; // chars
  const MAX_NOTES_PER_PROMPT = 50;
  const MAX_NOTE_LENGTH = 500; // moved up for import validation
  let promptCache = null; // in-memory cache

  /* -------------------- METADATA SYSTEM -------------------- */
  /**
   * @typedef {Object} TokenEstimate
   * @property {number} min
   * @property {number} max
   * @property {'high'|'medium'|'low'} confidence
   */
  /**
   * @typedef {Object} MetadataObject
   * @property {string} model
   * @property {string} createdAt // ISO 8601
   * @property {string} updatedAt // ISO 8601
   * @property {TokenEstimate} tokenEstimate
   */

  // Heuristic: does the text look like code?
  function looksLikeCode(text) {
    if (!text) return false;
    const codePatterns = [/function\s+\w+/, /=>/, /console\.log/, /class\s+\w+/, /\{[^}]*\}/, /import\s+.+from/, /<\/?[A-Za-z][^>]*>/];
    return codePatterns.some(rx => rx.test(text));
  }

  // Validate ISO date: YYYY-MM-DDTHH:mm:ss.sssZ
  function isValidIsoDate(str) {
    return typeof str === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(str) && !isNaN(Date.parse(str));
  }

  /**
   * estimateTokens(text, isCode)
   * Base: min = 0.75 * words, max = 0.25 * chars; if code multiply both by 1.3
   */
  function estimateTokens(text, isCode) {
    if (typeof text !== 'string') throw new Error('estimateTokens: text must be a string');
    const trimmed = text.trim();
    const words = trimmed ? trimmed.split(/\s+/).filter(Boolean) : [];
    const wordCount = words.length;
    const charCount = text.length;
    let min = 0.75 * wordCount;
    let max = 0.25 * charCount;
    if (isCode) {
      min *= 1.3;
      max *= 1.3;
    }
    min = Math.max(0, Math.round(min));
    max = Math.max(min, Math.round(max));
    const total = max;
    let confidence = 'high';
    if (total >= 1000 && total <= 5000) confidence = 'medium';
    else if (total > 5000) confidence = 'low';
    return { min, max, confidence };
  }

  /**
   * trackModel(modelName, content)
   */
  function trackModel(modelName, content) {
    if (typeof modelName !== 'string' || !modelName.trim()) throw new Error('trackModel: modelName must be a non-empty string');
    if (modelName.length > 100) throw new Error('trackModel: modelName exceeds 100 characters');
    const createdAt = new Date().toISOString();
    const tokenEstimate = estimateTokens(String(content || ''), looksLikeCode(content));
    return { model: modelName.trim(), createdAt, updatedAt: createdAt, tokenEstimate };
  }

  /**
   * updateTimestamps(metadata)
   */
  function updateTimestamps(metadata) {
    if (!metadata || typeof metadata !== 'object') throw new Error('updateTimestamps: metadata object required');
    const { createdAt } = metadata;
    if (!isValidIsoDate(createdAt)) throw new Error('updateTimestamps: createdAt missing or invalid ISO date');
    const updatedAt = new Date().toISOString();
    if (Date.parse(updatedAt) < Date.parse(createdAt)) throw new Error('updateTimestamps: updatedAt must be >= createdAt');
    const next = { ...metadata, updatedAt };
    if (!isValidIsoDate(next.updatedAt)) throw new Error('updateTimestamps: produced invalid updatedAt ISO date');
    return next;
  }

  // Ensure metadata exists for older items
  function ensureMetadata(prompt) {
    if (!prompt.metadata) {
      try {
        const baseCreated = new Date(prompt.createdAt || Date.now()).toISOString();
        prompt.metadata = {
          model: 'unknown',
          createdAt: baseCreated,
          updatedAt: baseCreated,
          tokenEstimate: estimateTokens(String(prompt.content || ''), looksLikeCode(prompt.content))
        };
      } catch (e) {
        console.warn('ensureMetadata failed', e);
      }
    }
    return prompt.metadata;
  }

  // Expose to window for devtools usage
  window.PromptMeta = { trackModel, updateTimestamps, estimateTokens };

  /**
   * @typedef {Object} Prompt
   * @property {string} id - unique id
   * @property {string} title
   * @property {string} content
   * @property {number} createdAt - epoch ms
  * @property {number|null} [userRating] - 1-5 or null
   */

  /** Load prompts array from localStorage (cached) */
  function loadPrompts() {
    if (promptCache) return promptCache;
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) { promptCache = []; return promptCache; }
      const data = JSON.parse(raw);
      promptCache = Array.isArray(data) ? data : [];
      return promptCache;
    } catch (e) {
      console.error('Failed to parse stored prompts', e);
      promptCache = [];
      return promptCache;
    }
  }

  /** Validate list against limits */
  function withinPromptLimits(list) {
    if (!Array.isArray(list)) return false;
    if (list.length > MAX_PROMPTS) return false;
    for (const p of list) {
      if (typeof p.content === 'string' && p.content.length > MAX_PROMPT_CONTENT_LENGTH) return false;
      if (Array.isArray(p.notes) && p.notes.length > MAX_NOTES_PER_PROMPT) return false;
      if (Array.isArray(p.notes)) {
        for (const n of p.notes) {
          if (typeof n.content === 'string' && n.content.length > MAX_NOTE_LENGTH) return false;
        }
      }
    }
    return true;
  }

  /** Save prompts array to localStorage with limits & cache */
  function savePrompts(list) {
    if (!withinPromptLimits(list)) {
      console.warn('savePrompts: limit validation failed');
      return false;
    }
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(list));
      promptCache = list;
      return true;
    } catch (e) {
      console.error('Failed to persist prompts', e);
      return false;
    }
  }

  /** Safe parse helper */
  function safeParse(json) {
    try { return JSON.parse(json); } catch { return null; }
  }

  /** Collect statistics for export */
  function computeStats(items) {
    const total = items.length;
    const ratings = items.map(p => (p.userRating == null ? null : p.userRating)).filter(r => r != null);
    const avgRating = ratings.length ? +(ratings.reduce((a, b) => a + b, 0) / ratings.length).toFixed(2) : null;
    const modelCounts = items.reduce((acc, p) => {
      const model = (p.metadata && p.metadata.model) || 'unknown';
      acc[model] = (acc[model] || 0) + 1;
      return acc;
    }, {});
    let mostUsedModel = null;
    for (const [m, count] of Object.entries(modelCounts)) {
      if (!mostUsedModel || count > modelCounts[mostUsedModel]) mostUsedModel = m;
    }
    return { totalPrompts: total, averageRating: avgRating, mostUsedModel };
  }

  /** Validate integrity of prompt objects (basic structural checks) */
  function validatePromptObject(p) {
    if (!p || typeof p !== 'object') return false;
    if (typeof p.id !== 'string' || !p.id.trim()) return false;
    if (typeof p.title !== 'string') return false;
    if (typeof p.content !== 'string') return false;
    if (typeof p.createdAt !== 'number') return false;
    if (p.userRating != null && (typeof p.userRating !== 'number' || p.userRating < 1 || p.userRating > 5)) return false;
    // notes optional
    if (p.notes && !Array.isArray(p.notes)) return false;
    return true;
  }

  /** Build export object */
  function buildExportPayload() {
    const items = loadPrompts().map(it => ({ ...it }));
    // ensure metadata present
    items.forEach(it => ensureMetadata(it));
    const stats = computeStats(items);
    return {
      version: EXPORT_VERSION,
      exportedAt: new Date().toISOString(),
      stats,
      prompts: items
    };
  }

  /** Trigger JSON file download */
  function triggerDownload(filename, dataStr) {
    const blob = new Blob([dataStr], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    setTimeout(() => {
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
    }, 100);
  }

  /** Export prompts as JSON */
  function exportPrompts() {
    const payload = buildExportPayload();
    // integrity check
    const invalid = payload.prompts.filter(p => !validatePromptObject(p));
    if (invalid.length) {
      alert(`Export aborted: ${invalid.length} invalid prompt(s).`);
      return;
    }
    if (!withinPromptLimits(payload.prompts)) {
      alert('Export aborted: data exceeds defined limits.');
      return;
    }
    const json = JSON.stringify(payload, null, 2);
    const ts = new Date().toISOString().replace(/[:]/g, '-');
    const filename = `prompt-library-export-${ts}.json`;
    triggerDownload(filename, json);
  }

  /** Backup current state */
  function backupCurrent() {
    const raw = localStorage.getItem(STORAGE_KEY) || '[]';
    const key = BACKUP_PREFIX + Date.now();
    localStorage.setItem(key, raw);
    return key;
  }

  /** Restore backup */
  function restoreBackup(key) {
    const raw = localStorage.getItem(key);
    if (!raw) return false;
    localStorage.setItem(STORAGE_KEY, raw);
    try { promptCache = JSON.parse(raw) || []; } catch { promptCache = null; }
    return true;
  }

  /** Import workflow */
  function importPromptsFromFile(file) {
    if (!file) return;
    const reader = new FileReader();
    reader.onerror = () => alert('Failed to read file.');
    reader.onload = () => {
      let parsed = safeParse(reader.result);
      if (!parsed || typeof parsed !== 'object') {
        alert('Invalid JSON structure.');
        return;
      }
      // Basic schema validation
      if (parsed.version !== EXPORT_VERSION) {
        const proceed = confirm(`Version mismatch (file ${parsed.version || 'unknown'} vs expected ${EXPORT_VERSION}). Continue?`);
        if (!proceed) return;
      }
      if (!Array.isArray(parsed.prompts)) {
        alert('Invalid export: prompts array missing.');
        return;
      }
      const incoming = parsed.prompts;
      const invalidIncoming = incoming.filter(p => !validatePromptObject(p));
      if (invalidIncoming.length) {
        alert(`Import aborted: ${invalidIncoming.length} invalid prompt(s).`);
        return;
      }
      if (!withinPromptLimits(incoming)) {
        alert('Import aborted: prompts exceed size/content/note limits.');
        return;
      }

      const existing = loadPrompts();
      if (!existing.length) {
        // Straight replace when no existing
        savePrompts(incoming);
        render();
        alert(`Imported ${incoming.length} prompt(s).`);
        return;
      }

      // Ask merge or replace
      const modeReplace = confirm('Click OK to REPLACE existing prompts with imported data. Click Cancel to MERGE.');
      const backupKey = backupCurrent();

      try {
        if (modeReplace) {
            if (!withinPromptLimits(incoming)) {
              alert('Replace aborted: incoming exceeds limits.');
              return;
            }
            if (savePrompts(incoming)) {
              render();
              alert(`Replaced with ${incoming.length} prompt(s). Backup saved under key ${backupKey}.`);
            } else {
              alert('Replace failed during save (quota or limits).');
            }
        } else {
          // Merge handling duplicates
          const existingIds = new Set(existing.map(p => p.id));
          const duplicates = incoming.filter(p => existingIds.has(p.id));
          let strategy = 'skip';
          if (duplicates.length) {
            const choice = prompt(`Found ${duplicates.length} duplicate ID(s). Type one of: overwrite | skip | newids`, 'skip');
            if (choice === 'overwrite' || choice === 'newids') strategy = choice; else strategy = 'skip';
          }
          const merged = [...existing];
          for (const inc of incoming) {
            if (existingIds.has(inc.id)) {
              if (strategy === 'overwrite') {
                const idx = merged.findIndex(p => p.id === inc.id);
                if (idx !== -1) merged[idx] = inc;
              } else if (strategy === 'newids') {
                inc.id = uid();
                merged.push(inc);
              } else { /* skip */ }
            } else {
              merged.push(inc);
            }
          }
          if (!withinPromptLimits(merged)) {
            alert('Merge aborted: resulting library exceeds limits.');
            return;
          }
          if (savePrompts(merged)) {
            render();
            alert(`Merged ${incoming.length} prompt(s). Strategy: ${strategy}. Backup key ${backupKey}.`);
          } else {
            alert('Merge failed during save (quota or limits).');
          }
        }
      } catch (err) {
        console.error('Import failed, restoring backup', err);
        restoreBackup(backupKey);
        render();
        alert('Import failed. Previous data restored from backup. See console for details.');
      }
    };
    reader.readAsText(file);
  }

  /** Initialize import/export event bindings */
  function initImportExportUI() {
    const exportBtn = document.getElementById('exportBtn');
    const importBtn = document.getElementById('importBtn');
    const fileInput = document.getElementById('importFile');
    if (!exportBtn || !importBtn || !fileInput) return;
    exportBtn.addEventListener('click', exportPrompts);
    importBtn.addEventListener('click', () => fileInput.click());
    fileInput.addEventListener('change', (e) => {
      const f = e.target.files && e.target.files[0];
      if (!f) return;
      importPromptsFromFile(f);
      fileInput.value = ''; // reset so same file can be chosen again
    });
  }

  /** Simple uid */
  function uid() {
    if (window.crypto && crypto.randomUUID) return 'p_' + crypto.randomUUID();
    if (window.crypto && crypto.getRandomValues) {
      const buf = new Uint32Array(2);
      crypto.getRandomValues(buf);
      return 'p_' + Array.from(buf).map(n => n.toString(36)).join('').slice(0,12) + Date.now().toString(36);
    }
    return 'p_' + Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
  }

  /** Create a preview from content */
  function preview(text, wordCount = 12) {
    const words = String(text || '').trim().split(/\s+/).filter(Boolean);
    if (words.length <= wordCount) return words.join(' ');
    return words.slice(0, wordCount).join(' ') + '…';
  }

  // DOM elements
  const form = document.getElementById('promptForm');
  const titleInput = document.getElementById('promptTitle');
  const contentInput = document.getElementById('promptContent');
  const hint = document.getElementById('formHint');
  const listEl = document.getElementById('promptList');
  const emptyStateEl = document.getElementById('emptyState');
  const searchInput = document.getElementById('searchInput');
  const toastEl = document.getElementById('toast');

  // UI state
  let searchQuery = '';
  // Undo-delete state
  let pendingDeletion = null; // { item, timeoutId }

  /** Sync star elements inside a widget */
  function syncStars(widget, currentValue, hoverValue) {
    const display = hoverValue != null ? hoverValue : (currentValue || 0);
    widget.querySelectorAll('.star').forEach(star => {
      const val = parseInt(star.dataset.value, 10);
      star.textContent = val <= display ? '★' : '☆';
      star.setAttribute('aria-checked', String(currentValue === val));
    });
    widget.dataset.value = String(currentValue || '');
  }

  /** Create a star element */
  function createStar(promptId, starIndex, getCurrent) {
    const star = document.createElement('span');
    star.className = 'star';
    star.dataset.value = String(starIndex);
    star.setAttribute('role', 'radio');
    star.setAttribute('aria-label', `${starIndex} star${starIndex > 1 ? 's' : ''}`);
    star.textContent = '☆';

    // Mouse interactions
    star.addEventListener('mouseenter', (e) => {
      const widget = e.currentTarget.closest('.rating-widget');
      syncStars(widget, getCurrent(), starIndex);
    });
    star.addEventListener('mouseleave', (e) => {
      const widget = e.currentTarget.closest('.rating-widget');
      syncStars(widget, getCurrent(), null);
    });
    star.addEventListener('click', () => {
      const current = getCurrent();
      // Toggle off if clicking the same star
      setUserRating(promptId, current === starIndex ? null : starIndex);
    });

    return star;
  }

  /** Build rating widget for a prompt */
  function buildRatingWidget(item) {
    const widget = document.createElement('div');
    widget.className = 'rating-widget';
    widget.setAttribute('role', 'radiogroup');
    widget.setAttribute('aria-label', `Rate prompt ${item.title}`);
    widget.tabIndex = 0; // focusable for keyboard control

    const getCurrent = () => (item.userRating ?? null);

    // Stars 1..5
    for (let i = 1; i <= 5; i++) {
      widget.appendChild(createStar(item.id, i, getCurrent));
    }

    // Keyboard support on container
    widget.addEventListener('keydown', (e) => {
      const allowed = ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'];
      const isDigit = e.key >= '1' && e.key <= '5';
      if (!allowed.includes(e.key) && !isDigit && e.key !== 'Enter' && e.key !== 'Escape' && e.key !== ' ') return;

      e.preventDefault();
      const cur = item.userRating || 0;
      if (isDigit) {
        setUserRating(item.id, parseInt(e.key, 10));
      } else if (e.key === 'ArrowRight' || e.key === 'ArrowUp') {
        setUserRating(item.id, Math.min(5, cur + 1) || 1);
      } else if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') {
        setUserRating(item.id, Math.max(1, cur - 1) || 1);
      } else if (e.key === 'Home') {
        setUserRating(item.id, 1);
      } else if (e.key === 'End') {
        setUserRating(item.id, 5);
      } else if (e.key === 'Escape') {
        setUserRating(item.id, null);
      } else if (e.key === 'Enter' || e.key === ' ') {
        // Confirm current selection (no-op)
        syncStars(widget, item.userRating ?? null, null);
      }
    });

    syncStars(widget, item.userRating ?? null, null);
    return widget;
  }

  // (no-op) Card-specific live update helper removed; we re-render after changes for simplicity.

  /** Set user's rating for a prompt and persist */
  function setUserRating(promptId, stars) {
    if (stars != null && (typeof stars !== 'number' || stars < 1 || stars > 5)) return;
    const items = loadPrompts();
    const idx = items.findIndex(p => p.id === promptId);
    if (idx === -1) return;

    const nextVal = stars == null ? null : Math.round(stars);
    items[idx].userRating = nextVal;
    try { items[idx].metadata = updateTimestamps(ensureMetadata(items[idx])); } catch (e) { console.warn('metadata update failed', e); }
    savePrompts(items);

    // Re-render to refresh closures and reflect state across the list
    render();
  }

  /** Render the prompt cards */
  function render() {
    let items = loadPrompts().sort((a, b) => {
      const aCreated = (a.metadata && a.metadata.createdAt) ? Date.parse(a.metadata.createdAt) : a.createdAt;
      const bCreated = (b.metadata && b.metadata.createdAt) ? Date.parse(b.metadata.createdAt) : b.createdAt;
      return bCreated - aCreated;
    });

    // Apply search filter
    const q = searchQuery.trim().toLowerCase();
    if (q) {
      items = items.filter(it => {
        const title = (it.title || '').toLowerCase();
        const content = (it.content || '').toLowerCase();
        const model = (it.metadata && it.metadata.model ? String(it.metadata.model) : 'unknown').toLowerCase();
        return title.includes(q) || content.includes(q) || model.includes(q);
      });
    }

    listEl.innerHTML = '';
    listEl.setAttribute('aria-busy', 'true');

    if (!items.length) {
      emptyStateEl.hidden = false;
      listEl.setAttribute('aria-busy', 'false');
      return;
    }

    emptyStateEl.hidden = true;

    const frag = document.createDocumentFragment();
    for (const item of items) {
      ensureMetadata(item);
      const card = document.createElement('article');
      card.className = 'prompt-card';
      card.dataset.id = item.id;

      const h3 = document.createElement('h3');
      h3.className = 'prompt-title';
      h3.textContent = item.title || 'Untitled';

  const p = document.createElement('p');
  p.className = 'prompt-preview';
  p.textContent = preview(item.content);
  const metaSection = buildMetadataSection(item);

  // Rating widget
  const rating = buildRatingWidget(item);

  // Notes section
  const notes = buildNotesSection(item);

  const actions = document.createElement('div');
  actions.className = 'card-actions';
  const editBtn = document.createElement('button');
  editBtn.className = 'copy-btn';
  editBtn.type = 'button';
  editBtn.textContent = 'Edit';
  editBtn.addEventListener('click', () => showPromptEditor(item.id));
  const copyBtn = document.createElement('button');
  copyBtn.className = 'copy-btn';
  copyBtn.type = 'button';
  copyBtn.textContent = 'Copy';
  copyBtn.addEventListener('click', () => handleCopy(item));
  const delBtn = document.createElement('button');
  delBtn.className = 'delete-btn';
  delBtn.type = 'button';
  delBtn.textContent = 'Delete';
  delBtn.addEventListener('click', () => handleDelete(item.id));
  actions.appendChild(editBtn);
  actions.appendChild(copyBtn);
  actions.appendChild(delBtn);
      card.appendChild(h3);
  card.appendChild(p);
  card.appendChild(metaSection);
  card.appendChild(rating);
  card.appendChild(notes);
      card.appendChild(actions);

      frag.appendChild(card);
    }

    listEl.appendChild(frag);
    listEl.setAttribute('aria-busy', 'false');
  }

  /** Handle form submit */
  function handleSubmit(e) {
    e.preventDefault();
    const title = titleInput.value.trim();
    const content = contentInput.value.trim();
    const modelNameInput = document.getElementById('modelName');
    const modelName = modelNameInput ? modelNameInput.value.trim() : '';

    // Validation
    if (!title) {
      setHint('Please provide a title.', 'error');
      titleInput.focus();
      return;
    }
    if (!content) {
      setHint('Please provide prompt content.', 'error');
      contentInput.focus();
      return;
    }
    if (!modelName) {
      setHint('Please provide a model name.', 'error');
      if (modelNameInput) modelNameInput.focus();
      return;
    }
    // Enforce library limits before metadata tracking
    const existing = loadPrompts();
    if (existing.length >= MAX_PROMPTS) {
      setHint(`Limit reached: maximum ${MAX_PROMPTS} prompts. Delete some before adding new ones.`, 'error');
      return;
    }
    if (content.length > MAX_PROMPT_CONTENT_LENGTH) {
      setHint(`Content too long (>${MAX_PROMPT_CONTENT_LENGTH} chars).`, 'error');
      return;
    }
    let metadata;
    try {
      metadata = trackModel(modelName, content);
    } catch (err) {
      console.error(err);
      setHint(err.message || 'Metadata error', 'error');
      return;
    }
    const items = existing;
    const item = { id: uid(), title, content, createdAt: Date.now(), notes: [], metadata };
    items.push(item);
    if (!savePrompts(items)) {
      items.pop();
      setHint('Failed to save (quota or limits).', 'error');
      return;
    }

    // Reset form
    form.reset();
    titleInput.focus();
    setHint('Saved!', 'success');

    render();
  }

  /* -------------------- NOTES FEATURE -------------------- */
  // (legacy MAX_NOTE_LENGTH declaration removed; single source defined at top)

  /** Ensure prompt has notes array */
  function ensureNotesArray(prompt) {
    if (!prompt.notes) prompt.notes = [];
    return prompt.notes;
  }

  /** Build notes section for a prompt */
  function buildNotesSection(item) {
    ensureNotesArray(item);
    const section = document.createElement('div');
    section.className = 'notes-section';
    section.setAttribute('aria-label', 'Notes');

    const header = document.createElement('div');
    header.className = 'notes-header';
    const h4 = document.createElement('h4');
    const count = (item.notes || []).length;
    h4.innerHTML = `Notes <span class="notes-count-badge">${count}</span>`;
    const addBtn = document.createElement('button');
    addBtn.type = 'button';
    addBtn.className = 'add-note-btn';
    addBtn.textContent = 'Add Note';
    addBtn.dataset.promptId = item.id;
    const toggleBtn = document.createElement('button');
    toggleBtn.type = 'button';
    toggleBtn.className = 'notes-toggle';
    toggleBtn.textContent = 'Toggle';
    toggleBtn.dataset.promptId = item.id;
    header.appendChild(h4);
    header.appendChild(toggleBtn);
    header.appendChild(addBtn);

    const list = document.createElement('ul');
    list.className = 'notes-list';
    list.dataset.promptId = item.id;
    list.classList.add('collapsed');

    const notes = [...item.notes].sort((a, b) => b.createdAt - a.createdAt);
    for (const note of notes) {
      list.appendChild(buildNoteItem(item.id, note));
    }

    section.appendChild(header);
    section.appendChild(list);
    return section;
  }

  /** Build a single note list item */
  function buildNoteItem(promptId, note) {
    const li = document.createElement('li');
    li.className = 'note-item';
    li.dataset.noteId = note.id;
    li.dataset.promptId = promptId;

    const text = document.createElement('div');
    text.className = 'note-text';
    text.textContent = note.content;

    const meta = document.createElement('div');
    meta.className = 'note-meta';
    const created = new Date(note.createdAt).toLocaleString();
    let metaStr = `Created: ${created}`;
    if (note.updatedAt && note.updatedAt !== note.createdAt) {
      metaStr += ` • Updated: ${new Date(note.updatedAt).toLocaleString()}`;
    }
    meta.textContent = metaStr;

    const actions = document.createElement('div');
    actions.className = 'note-actions';
    const editBtn = document.createElement('button');
    editBtn.type = 'button';
    editBtn.className = 'edit-note-btn';
    editBtn.textContent = 'Edit';
    editBtn.dataset.promptId = promptId;
    editBtn.dataset.noteId = note.id;
    const delBtn = document.createElement('button');
    delBtn.type = 'button';
    delBtn.className = 'delete-note-btn';
    delBtn.textContent = 'Delete';
    delBtn.dataset.promptId = promptId;
    delBtn.dataset.noteId = note.id;
    actions.appendChild(editBtn);
    actions.appendChild(delBtn);

    li.appendChild(text);
    li.appendChild(meta);
    li.appendChild(actions);
    return li;
  }

  /** Create editor form (new or edit) */
  function createNoteEditor(promptId, existing) {
    const wrapper = document.createElement('div');
    wrapper.className = 'note-editor';
    wrapper.dataset.promptId = promptId;
    if (existing) wrapper.dataset.noteId = existing.id;

    const textarea = document.createElement('textarea');
    textarea.maxLength = MAX_NOTE_LENGTH;
    textarea.placeholder = 'Write a note…';
    textarea.value = existing ? existing.content : '';
    textarea.className = 'note-input';

    const counter = document.createElement('div');
    counter.className = 'char-counter';
    counter.textContent = `${MAX_NOTE_LENGTH - textarea.value.length} chars left`;

    const saveBtn = document.createElement('button');
    saveBtn.type = 'button';
    saveBtn.className = 'save-note-btn';
    saveBtn.textContent = existing ? 'Save' : 'Add';
    saveBtn.dataset.promptId = promptId;
    if (existing) saveBtn.dataset.noteId = existing.id;

    const cancelBtn = document.createElement('button');
    cancelBtn.type = 'button';
    cancelBtn.className = 'cancel-note-btn';
    cancelBtn.textContent = 'Cancel';
    cancelBtn.dataset.promptId = promptId;

    wrapper.appendChild(textarea);
    wrapper.appendChild(counter);
    const actionRow = document.createElement('div');
    actionRow.className = 'note-editor-actions';
    actionRow.appendChild(saveBtn);
    actionRow.appendChild(cancelBtn);
    wrapper.appendChild(actionRow);

    textarea.addEventListener('input', () => {
      const remaining = MAX_NOTE_LENGTH - textarea.value.length;
      counter.textContent = `${remaining} chars left`;
      counter.classList.toggle('warn', remaining < 50);
    });

    return wrapper;
  }

  /** Insert new note editor into a prompt's notes list */
  function showNewNoteEditor(promptId) {
    const card = document.querySelector(`.prompt-card[data-id='${promptId}']`);
    if (!card) return;
    const list = card.querySelector('.notes-list');
    if (!list) return;
    // Prevent multiple editors
    if (list.querySelector('.note-editor')) return;
    const editor = createNoteEditor(promptId, null);
    const li = document.createElement('li');
    li.className = 'note-item editing';
    li.appendChild(editor);
    list.insertBefore(li, list.firstChild);
    editor.querySelector('textarea').focus();
  }

  /** Replace existing note item with editor */
  function showEditNoteEditor(promptId, noteId) {
    const card = document.querySelector(`.prompt-card[data-id='${promptId}']`);
    if (!card) return;
    const list = card.querySelector('.notes-list');
    if (!list) return;
    const li = list.querySelector(`.note-item[data-note-id='${noteId}']`);
    if (!li) return;
    // Prevent duplicate editor
    if (li.querySelector('.note-editor')) return;
    const items = loadPrompts();
    const prompt = items.find(p => p.id === promptId);
    if (!prompt) return;
    ensureNotesArray(prompt);
    const note = prompt.notes.find(n => n.id === noteId);
    if (!note) return;
    li.innerHTML = '';
    li.classList.add('editing');
    li.appendChild(createNoteEditor(promptId, note));
    li.querySelector('textarea').focus();
  }

  /** Add note */
  function addNote(promptId, content) {
    const text = (content || '').trim();
    if (!text) return false;
    const items = loadPrompts();
    const idx = items.findIndex(p => p.id === promptId);
    if (idx === -1) return false;
    ensureNotesArray(items[idx]);
    if (items[idx].notes.length >= MAX_NOTES_PER_PROMPT) {
      alert(`Max notes (${MAX_NOTES_PER_PROMPT}) reached for this prompt.`);
      return false;
    }
    if (text.length > MAX_NOTE_LENGTH) {
      alert(`Note too long (>${MAX_NOTE_LENGTH} chars).`);
      return false;
    }
    items[idx].notes.push({ id: uid(), content: text, createdAt: Date.now(), updatedAt: Date.now() });
    try { items[idx].metadata = updateTimestamps(ensureMetadata(items[idx])); } catch (e) { console.warn('metadata update failed', e); }
    if (!savePrompts(items)) { console.warn('Save failed (quota or limits)'); return false; }
    render();
    return true;
  }

  /** Update note */
  function updateNote(promptId, noteId, content) {
    const text = (content || '').trim();
    if (!text) return false;
    if (text.length > MAX_NOTE_LENGTH) {
      alert(`Note too long (>${MAX_NOTE_LENGTH} chars).`);
      return false;
    }
    const items = loadPrompts();
    const prompt = items.find(p => p.id === promptId);
    if (!prompt) return false;
    ensureNotesArray(prompt);
    const note = prompt.notes.find(n => n.id === noteId);
    if (!note) return false;
    note.content = text;
    note.updatedAt = Date.now();
    try { prompt.metadata = updateTimestamps(ensureMetadata(prompt)); } catch (e) { console.warn('metadata update failed', e); }
    if (!savePrompts(items)) { console.warn('Update failed (quota or limits)'); return false; }
    render();
    return true;
  }

  /** Delete note */
  function deleteNote(promptId, noteId) {
    const items = loadPrompts();
    const prompt = items.find(p => p.id === promptId);
    if (!prompt) return;
    ensureNotesArray(prompt);
    prompt.notes = prompt.notes.filter(n => n.id !== noteId);
    try { prompt.metadata = updateTimestamps(ensureMetadata(prompt)); } catch (e) { console.warn('metadata update failed', e); }
    try { savePrompts(items); } catch (e) { console.warn('Delete failed', e); }
    render();
  }

  /** Handle delegated clicks in prompt list */
  function handleNotesDelegatedClick(e) {
    const t = e.target;
    if (!(t instanceof HTMLElement)) return;
    if (t.classList.contains('add-note-btn')) {
      showNewNoteEditor(t.dataset.promptId);
    } else if (t.classList.contains('notes-toggle')) {
      const card = t.closest('.prompt-card');
      if (!card) return;
      const list = card.querySelector('.notes-list');
      if (!list) return;
      list.classList.toggle('collapsed');
    } else if (t.classList.contains('edit-note-btn')) {
      showEditNoteEditor(t.dataset.promptId, t.dataset.noteId);
    } else if (t.classList.contains('delete-note-btn')) {
      deleteNote(t.dataset.promptId, t.dataset.noteId);
    } else if (t.classList.contains('save-note-btn')) {
      const wrapper = t.closest('.note-editor');
      const textarea = wrapper.querySelector('textarea');
      const promptId = t.dataset.promptId;
      const noteId = t.dataset.noteId;
      const ok = noteId ? updateNote(promptId, noteId, textarea.value) : addNote(promptId, textarea.value);
      if (!ok) {
        textarea.focus();
      }
    } else if (t.classList.contains('cancel-note-btn')) {
      render(); // discard edits
    }
  }

  /* -------------------- PROMPT INLINE EDITOR -------------------- */
  function showPromptEditor(promptId) {
    const card = document.querySelector(`.prompt-card[data-id='${promptId}']`);
    if (!card) return;
    if (card.querySelector('.prompt-inline-editor')) return; // already open
    const items = loadPrompts();
    const item = items.find(p => p.id === promptId);
    if (!item) return;
    const editor = document.createElement('div');
    editor.className = 'prompt-inline-editor';
    editor.dataset.promptId = promptId;
    const titleField = document.createElement('input');
    titleField.type = 'text';
    titleField.value = item.title || '';
    titleField.maxLength = 120;
    const contentField = document.createElement('textarea');
    contentField.rows = 6;
    contentField.maxLength = MAX_PROMPT_CONTENT_LENGTH;
    contentField.value = item.content || '';
    const counter = document.createElement('div');
    counter.className = 'char-counter';
    counter.textContent = `${MAX_PROMPT_CONTENT_LENGTH - contentField.value.length} chars left`;
    const actions = document.createElement('div');
    actions.className = 'prompt-inline-editor-actions';
    const saveBtn = document.createElement('button');
    saveBtn.type = 'button';
    saveBtn.className = 'save-prompt-btn';
    saveBtn.textContent = 'Save';
    saveBtn.dataset.promptId = promptId;
    const cancelBtn = document.createElement('button');
    cancelBtn.type = 'button';
    cancelBtn.className = 'cancel-prompt-btn';
    cancelBtn.textContent = 'Cancel';
    cancelBtn.dataset.promptId = promptId;
    actions.appendChild(saveBtn);
    actions.appendChild(cancelBtn);
    editor.appendChild(titleField);
    editor.appendChild(contentField);
    editor.appendChild(counter);
    editor.appendChild(actions);
    const previewEl = card.querySelector('.prompt-preview');
    if (previewEl) previewEl.after(editor); else card.appendChild(editor);
    contentField.addEventListener('input', () => {
      const remaining = MAX_PROMPT_CONTENT_LENGTH - contentField.value.length;
      counter.textContent = `${remaining} chars left`;
      counter.classList.toggle('warn', remaining < 100);
    });
    editor.addEventListener('keydown', ev => { if (ev.key === 'Escape') render(); });
  }

  function applyPromptEdits(promptId, title, content) {
    const t = String(title || '').trim();
    const c = String(content || '').trim();
    if (!t || !c) return false;
    if (c.length > MAX_PROMPT_CONTENT_LENGTH) return false;
    const items = loadPrompts();
    const idx = items.findIndex(p => p.id === promptId);
    if (idx === -1) return false;
    items[idx].title = t;
    items[idx].content = c;
    try {
      const m = ensureMetadata(items[idx]);
      m.tokenEstimate = estimateTokens(c, looksLikeCode(c));
      items[idx].metadata = updateTimestamps(m);
    } catch (e) { console.warn('metadata update failed', e); }
    if (!savePrompts(items)) return false;
    render();
    return true;
  }

  listEl.addEventListener('click', (e) => {
    const t = e.target;
    if (!(t instanceof HTMLElement)) return;
    if (t.classList.contains('save-prompt-btn')) {
      const wrapper = t.closest('.prompt-inline-editor');
      if (!wrapper) return;
      const titleField = wrapper.querySelector('input');
      const contentField = wrapper.querySelector('textarea');
      applyPromptEdits(t.dataset.promptId, titleField.value, contentField.value);
    } else if (t.classList.contains('cancel-prompt-btn')) {
      render();
    }
  });

  listEl.addEventListener('click', handleNotesDelegatedClick);

  /** Handle delete by id (with Undo toast) */
  function handleDelete(id) {
    // clear previous pending deletion
    if (pendingDeletion && pendingDeletion.timeoutId) {
      clearTimeout(pendingDeletion.timeoutId);
      pendingDeletion = null;
    }
    const items = loadPrompts();
    const idx = items.findIndex(x => x.id === id);
    if (idx === -1) return;
    const [removed] = items.splice(idx, 1);
    if (!savePrompts(items)) {
      alert('Delete failed (quota or limits unexpected).');
      return;
    }
    render();
    const timeoutId = setTimeout(() => { pendingDeletion = null; hideToast(); }, 5000);
    pendingDeletion = { item: removed, timeoutId };
    showToast('Prompt deleted', 'Undo', () => {
      if (!pendingDeletion) return;
      const current = loadPrompts();
      current.push(pendingDeletion.item);
      savePrompts(current);
      render();
      pendingDeletion = null;
    });
  }

  /* -------------------- METADATA RENDERING -------------------- */
  function buildMetadataSection(item) {
    const m = ensureMetadata(item);
    const wrap = document.createElement('div');
    wrap.className = 'metadata-section';
    const modelEl = document.createElement('div');
    modelEl.className = 'meta-row model-name';
    modelEl.textContent = `Model: ${m.model}`;
    const createdHuman = new Date(m.createdAt).toLocaleString();
    const updatedHuman = new Date(m.updatedAt).toLocaleString();
    const tsEl = document.createElement('div');
    tsEl.className = 'meta-row timestamps';
    tsEl.textContent = `Created: ${createdHuman} • Updated: ${updatedHuman}`;
    const tokenEl = document.createElement('div');
    tokenEl.className = 'meta-row tokens';
    tokenEl.textContent = `Tokens: ${m.tokenEstimate.min} - ${m.tokenEstimate.max}`;
    tokenEl.classList.add(`confidence-${m.tokenEstimate.confidence}`);
    const confSpan = document.createElement('span');
    confSpan.className = 'confidence-label';
    confSpan.textContent = m.tokenEstimate.confidence.toUpperCase();
    tokenEl.appendChild(document.createTextNode(' '));
    tokenEl.appendChild(confSpan);
    wrap.appendChild(modelEl);
    wrap.appendChild(tsEl);
    wrap.appendChild(tokenEl);
    return wrap;
  }

  function setHint(message, type) {
    hint.textContent = message || '';
    hint.classList.toggle('error', type === 'error');
    hint.classList.toggle('success', type === 'success');
  }

  /* -------------------- SEARCH -------------------- */
  if (searchInput) {
    searchInput.addEventListener('input', () => {
      searchQuery = searchInput.value || '';
      render();
    });
  }

  /* -------------------- TOAST & CLIPBOARD -------------------- */
  function hideToast() { if (toastEl) toastEl.hidden = true; }
  function showToast(message, actionLabel, action) {
    if (!toastEl) return;
    toastEl.innerHTML = '';
    const msg = document.createElement('div');
    msg.className = 'toast-message';
    msg.textContent = message;
    toastEl.appendChild(msg);
    if (action && actionLabel) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'toast-action';
      btn.textContent = actionLabel;
      btn.addEventListener('click', () => { action(); hideToast(); });
      toastEl.appendChild(btn);
    }
    toastEl.hidden = false;
    if (!action) setTimeout(() => hideToast(), 3500);
  }

  async function handleCopy(item) {
    const text = String(item.content || '');
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(text);
      } else {
        const ta = document.createElement('textarea');
        ta.value = text;
        ta.style.position = 'fixed';
        ta.style.left = '-9999px';
        document.body.appendChild(ta);
        ta.focus();
        ta.select();
        document.execCommand('copy');
        document.body.removeChild(ta);
      }
      showToast('Prompt copied to clipboard');
    } catch (err) {
      console.error('Copy failed', err);
      showToast('Copy failed');
    }
  }

  // Event listeners
  form.addEventListener('submit', handleSubmit);

  // Initial load
  render();
  initImportExportUI();
  // Freeze exposed meta helpers to reduce tampering risk
  if (window.PromptMeta && Object.freeze) {
    try { Object.freeze(window.PromptMeta); } catch {}
  }
})();
