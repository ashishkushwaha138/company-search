# 🔍 Company Search — Indian Corporate Directory Lookup

### 🌐 Live Demo: **[ashishkushwaha138.github.io/company-search](https://ashishkushwaha138.github.io/company-search/)**

![HTML5](https://img.shields.io/badge/HTML5-vanilla-orange) ![CSS3](https://img.shields.io/badge/CSS3-dark%20%2F%20light-blue) ![JavaScript](https://img.shields.io/badge/JavaScript-zero--dependency-yellow) ![GitHub Pages](https://img.shields.io/badge/deployed-GitHub%20Pages-green)

A fast, typo-tolerant search engine for a directory of **600 Indian companies** — search by **current name**, **former name**, or **company number (CIN)**, even with spelling mistakes. Built with zero dependencies: no framework, no build step, no API calls. Everything runs in the browser.

**Dataset at a glance:** 600 companies · 339 Active · 10 states · 308 companies share an exact name with another company, so every result card clearly shows CIN, state, status, incorporation date and paid-up capital to tell look-alikes apart.

---

## 💼 Internship Project

This project was built by **[Ashish Kushwaha](https://github.com/ashishkushwaha138)** (BCA in AI & ML, Lamrin Tech Skills University, Punjab) for the **AI Builder Internship project round at [FileSure India](https://careers.filesure.in)** — a remote, paid internship where candidates build a real product in ~3 hours using AI tools, and are assessed on AI steering, system architecture, functionality, presentation and design.

**The brief:** build a publicly deployed company-search page over a supplied list of 600 companies that handles misspelled names, former names and near-duplicate companies, with state/status filters, a clear no-match state, and graceful handling of empty, symbol, Hindi and very long input — on phone and laptop.

**How it was built:** AI-assisted development with human steering at every step. Real examples of steering in this repo: catching a short-query bug where searching `R` returned 591 results and fixing the matching rule to return 26; rejecting a plain first UI and directing a premium redesign with autocomplete, detail panel and dark mode; choosing the dark modern look from design options. The full, unedited AI conversations are in the [`ai-chats/`](ai-chats/) folder.

**Submitted:** 31 December 2026 · **Live page:** https://ashishkushwaha138.github.io/company-search/

---

## ✨ Highlights

- **Typo-tolerant fuzzy search** — `Chndika Textles` still finds Chandika Textiles (Damerau-Levenshtein matching)
- **Former-name search** — `Everline Foods` finds Quillon Agro, with a "Formerly:" callout
- **CIN lookup** — full, partial (`UP2023`) and lowercase company numbers all work
- **Duplicate-safe results** — identical names distinguished by CIN, state, status, date and capital
- **Live autocomplete**, quick status chips, state/status filters, 5 sort options, recent searches
- **Company detail modal** with similar companies, dark/light themes, full keyboard support
- **Honest no-match state** — `Reliance Industries` returns 0 with guidance, never a fake result
- **Works offline** and straight from `file://`, responsive from 320px to desktop

## 🛠️ Tech Stack

| Layer | Choice | Why |
| --- | --- | --- |
| Frontend | Vanilla HTML, CSS, JavaScript | Zero dependencies, instant load, runs anywhere |
| Data | `companies.csv` parsed in-browser (RFC 4180 parser + embedded fallback) | No backend needed for 600 rows |
| Search | Normalization + tiered ranking + Damerau-Levenshtein fuzzy matching | Exact → starts-with → contains → similar spelling |
| Hosting | GitHub Pages | Free, public, no sign-in |
| Built with | Google Antigravity + Muse (AI-assisted, human-steered) | See [`ai-chats/`](ai-chats/) for full transcripts |

## ▶️ Try These Searches

| Search | What it shows |
| --- | --- |
| `R` | 26 prefix matches (the fixed short-query bug — was 591) |
| `Chandika Textiles Private Limited` | 5 same-name companies, told apart by CIN/state/status |
| `Chndika Textles` | Typo tolerance |
| `Everline Foods` | Former-name match → Quillon Agro |
| `UP2023` | Partial CIN match |
| `Reliance Industries` | Honest 0-result state |

---

## Project Structure

| File | Purpose |
| --- | --- |
| `index.html` | Gradient hero header with live stats, theme toggle, combobox autocomplete search, quick status chips, filter/sort bar, result states, and company detail modal |
| `styles.css` | Polished Light & Dark themes (WCAG AA+), responsive `320px–1440px+` layout, company avatars, match/status badges, hover lift, and card fade-in animations |
| `app.js` | CSV parser, normalization, short-query prefix guard, Damerau-Levenshtein fuzzy matcher, ranking/sorting engine, autocomplete, recent searches, detail modal, keyboard shortcuts, and embedded CSV fallback |
| `companies.csv` | Unchanged dataset of 600 sample Indian companies (`company_number, name, old_name, state, incorporated, status, paid_up_capital_inr`) |
| `README.md` | Feature overview, ranking logic, keyboard support, demo test searches, local usage, and GitHub Pages deployment |

---

## Features

- **Gradient hero with live stats**: deep slate-navy gradient header displaying live totals directly from the CSV (`Total companies`, `Active`, `States`).
- **Prominent search with live autocomplete**: dropdown showing top `6` matching companies as you type (mouse click or `↑`/`↓` + `Enter` to pick, `Esc` to close).
- **Smart short-query handling**: for `1–2` character queries (like `R`, `Ch`, or `U6`), only names, former names, and CINs that **start with** the query match — fixing noisy substring floods (`R` returns `26` prefix matches instead of `591`). From `3` characters onward, full ranked matching applies.
- **Quick status chips with live counts**: `All`, `Active`, `Strike Off`, `Amalgamated`, and `Under Liquidation` chips update dynamically with the current search + State filter and stay synced with the Status dropdown.
- **Filters, sorting & reset**: State dropdown (populated from the CSV), Status dropdown, Sort dropdown (`Best match`, `Name A–Z`, `Newest`, `Oldest`, `Highest capital`), and a **Reset** button.
- **Rich result cards**: deterministic initial avatar, highlighted company name button, match-type badge (`Exact`, `Starts with`, `Contains`, `Similar spelling`, `Former name`, `CIN`), colour-coded status badge, `Formerly: <old_name>` callout when applicable, state, formatted date (`22 Jul 2023`), Indian capital (`₹ lakh` / `₹ crore`), monospace CIN with Copy button, hover lift, and smooth fade-in animation.
- **Company detail modal**: click any card (or its company name button) to open all fields neatly laid out — including company age, exact rupee capital, former name, match reason, and a **Similar companies** list sharing the same first name word (plus a one-click `Search all "<word>"` button).
- **Persistent Dark Mode**: toggle in the hero header saved in `localStorage` (`company-search-theme`), respecting `prefers-color-scheme` on first visit with zero flash of the wrong theme.
- **Recent searches**: saved locally in `localStorage` (`company-search-recent`), shown as up to `6` clickable chips under the search box with a **Clear** button.
- **Works offline & via `file://`**: inline SVG favicon, RFC 4180 CSV parser with required-header validation, and automatic fallback to the byte-identical `EMBEDDED_CSV` inside `app.js`.

---

## Keyboard Support

| Key | Where | Behaviour |
| --- | --- | --- |
| `/` | Anywhere outside an `<input>`, `<textarea>`, `<select>`, or `contentEditable` element | Focuses the search box and selects any existing text without typing `/` (ignored during IME composition or with `Ctrl`/`Cmd`/`Alt`). |
| `↑` / `↓` + `Enter` | Autocomplete dropdown | Highlights suggestions in the live dropdown and picks the selected option on `Enter`. |
| `Esc` | Global layered handling | 1) If the **detail modal** is open, closes it and restores focus to the card button that opened it. 2) Else if the **autocomplete dropdown** is open, closes it (keeping query & filters). 3) Else inside the **search box**, clears **only** the query (keeping filters & focus). |
| `Tab` / `Shift+Tab` | Page & Modal | Logical order through Skip link → Theme toggle → Search → Clear → Recent chips → Status chips → State → Status → Sort → Reset → Example/Suggestion chips → Card title buttons → Copy CIN buttons → Show more. Traps focus inside the detail modal while open. |
| `Enter` / `Space` | Buttons & chips | Activates focused buttons, chips, cards, and modal rows normally. |
| `↑` / `↓` (plus type-ahead) | State, Status & Sort dropdowns | Selects options natively with arrow keys. |

**Screen-reader support:** result count changes are announced politely through a hidden live region (`#sr-announcer`), debounced by `450 ms` while typing and immediate on discrete actions. Clicking **Show more** appends newly revealed cards and moves focus to the first new card title button so focus is never lost.

---

## How Search Ranking Works

Both queries and records are **normalized** (lowercase, punctuation replaced with spaces, multiple spaces collapsed). Low-weight filler words (`private`, `pvt`, `limited`, `ltd`, `india`) are stripped to form a **core name** so `Chandika Textiles` directly finds `Chandika Textiles Private Limited`.

- **1–2 character queries:** exact or **starts-with** matches only across `name`, `old_name`, and `company_number`.
- **3+ character queries:** ranked strictly in this order:
  1. **Exact** (Tier 4) — exact full name, exact CIN, or exact core name (preferring matches covering more of the full query words before penalizing extra filler words).
  2. **Starts with** (Tier 3) — name or CIN begins with the query.
  3. **Contains** (Tier 2) — substring match anywhere, or all query words present in any order.
  4. **Similar spelling / Fuzzy** (Tier 1) — Damerau-Levenshtein edit distance (insert, delete, substitute, adjacent swap) with adaptive limits (`0` edits for 1–2 chars, `1` for 3–5, `2` for 6–8, `3` for 9+), plus merged single-word checks like `chandikatextiles` and tight fuzzy CIN checks.

---

## Demo test searches

Use these verified searches (all matching real rows in `companies.csv`) to record a clean demo:

| # | Type in search box | Filters | Expected top result (Name · CIN) | Total results | Feature demonstrated |
| --- | --- | --- | --- | --- | --- |
| 1 | `R` | None | `Rangoliya Foods Limited` · `U30070KA2021PLC150416` | 26 | Short-query prefix fix (26 starts-with matches, not 591) |
| 2 | `Chandika Textiles Private Limited` | None | `Chandika Textiles Private Limited` · `U48131KA2018PTC181652` | 5 | Exact full-name match (`Exact` badge, `Active`) |
| 3 | `Bluepeak` | None | `Bluepeak Agro Limited` · `U75012KL1992PLC179597` | 25 | Partial name prefix (`Starts with` badge, `Amalgamated`) |
| 4 | `Chndika Textles` | None | `Chandika Textiles India Private Limited` · `U39395MH1999PTC101781` | 5 | Typo-tolerant fuzzy search (`Similar spelling` badge) |
| 5 | `Everline Foods Pvt Ltd` | None | `Quillon Agro India Private Limited` · `U91543WB1991PTC100411` | 1 | Former-name match (`Former name` badge + `Formerly:` callout) |
| 6 | `U91543WB1991PTC100411` | None | `Quillon Agro India Private Limited` · `U91543WB1991PTC100411` | 1 | Exact full CIN lookup (`CIN` badge) |
| 7 | `UP2023` | None | `Chandika Textiles Private Limited` · `U63241UP2023PTC100000` | 3 | Partial CIN substring match (`CIN` badge) |
| 8 | `Chandika` | State: `Maharashtra` | `Chandika Textiles India Private Limited` · `U39395MH1999PTC101781` | 1 | Search combined with State filter (`20` → `1`) |
| 9 | `Chandika Textiles` | Status: `Strike Off` | `Chandika Textiles Private Limited` · `U63241UP2023PTC100000` | 1 | Search combined with Status filter / chip (`5` → `1`) |
| 10 | `Chandika Robotics` | None | None — 5 clickable **Did you mean?** chips | 0 | No-match state with spelling/name suggestions |
| 11 | `Reliance Industries` | None | None — suggestions stay hidden | 0 | Well-known company absent from sample dataset |

---

## Run Locally & Deploy on GitHub Pages

- **Double-click:** Open `index.html` directly in any modern browser (uses the embedded fallback automatically on `file://`).
- **Local HTTP server:** Run `python3 -m http.server 8000` and open `http://localhost:8000`.
- **GitHub Pages:** Push all 5 files (`index.html`, `styles.css`, `app.js`, `companies.csv`, `README.md`) to the root of `main`, then enable **Settings → Pages → Deploy from branch (`main` / root)**.

---

## Dataset Note

`companies.csv` is a **synthetic sample dataset** of 600 companies for demonstration and does not reflect live government filings.

---

## 🗺️ Roadmap

- [ ] Server-side search API for lakh-scale real company data
- [ ] Hindi (Devanagari) name search with transliteration
- [ ] Export results to CSV / shareable search links
- [ ] Company comparison view for same-name companies

## 👨‍💻 Author

**Ashish Kushwaha** — BCA in AI & ML, Lamrin Tech Skills University, Punjab
[GitHub](https://github.com/ashishkushwaha138) · [LinkedIn](https://www.linkedin.com/in/ashish138)

## 📄 License

MIT — free to use, learn from and build upon. Dataset is synthetic sample data for demonstration.
