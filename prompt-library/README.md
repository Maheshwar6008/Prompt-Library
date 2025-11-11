# Prompt Library

A simple, offline prompt library built with vanilla **HTML**, **CSS**, and **JavaScript**. Save, preview, and delete prompts locally (stored privately in your browser via `localStorage`).

## Features
- Add a prompt with a title and full content
- Automatic validation for empty fields
- Saved prompts displayed as cards with a short preview
- Delete any prompt (immediately updates and removes from localStorage)
- Dark developer theme UI
- Local export/import with integrity checks and safety limits
- Per-prompt notes and ratings

## Usage
1. Open `index.html` in a browser (double‑click or drag into a window).
2. Fill in a Title and Content, then click "Save Prompt".
3. Saved prompts appear in the "Saved Prompts" section.
4. Click "Delete" on a card to remove it.

## Data Persistence
All data lives in `localStorage` under key:
```
promptLibrary.items.v1
```
Clearing browser storage or using a different browser/profile resets the library.

### Safety & Limit Guarantees
To protect performance and avoid unbounded growth, the app enforces:

- Max prompts: **1000**
- Max prompt content length: **20,000 characters**
- Max notes per prompt: **50**
- Max note length: **500 characters**

Imports that exceed these limits are rejected (or merges aborted). Exports also validate limits. If localStorage quota is exceeded, save operations fail gracefully with an error hint/alert.

## Customization
- Adjust color theme via CSS variables at the top of `styles.css`.
- Modify preview word count in `app.js` (`preview()` function parameter `wordCount`).
- Change limits by editing constants near the top of `app.js` (search for `MAX_PROMPTS`).

## License
This simple example is provided freely for learning and personal use.
