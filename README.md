# Company Search

> **Dark modern redesign (29 Dec 2026):** Ashish chose "Dark modern look — dark theme, glow, animations" over the earlier light fintech look. Dark is now the default theme (deep dark background, indigo/sky glow accents, glassy cards, staggered entrance animations, hover lift + glow); the theme toggle still switches to the original light palette. Only the visual layer changed — search, filters, autocomplete, detail panel and all other functionality are untouched. Verified stats from `companies.csv`: **600 companies, 339 Active, 10 states**.

A modern, zero-dependency **Company Search** web app built in vanilla HTML, CSS, and JavaScript. It searches a directory of 600 Indian companies by **current name**, **former name (`old_name`)**, and **company number (CIN)** — with live autocomplete, typo tolerance, quick status chips, sorting, recent searches, a company detail modal with similar companies, and a persistent dark mode.

There is **no framework, no build step, no external API call, no external font/image request, no sign-in, and no tracking**. Everything runs locally in the browser and deploys directly to GitHub Pages.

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
