/**
 * Company Search — Client-Side Search Engine & UI
 * Pure vanilla JavaScript (no frameworks, no build step, no external requests).
 *
 * Key sections:
 *  1. Configuration & constants (ranking tiers, match labels, limits, storage keys)
 *  2. CSV parser (RFC 4180 compatible, header validation, prototype-safe)
 *  3. Normalization & avatar helpers
 *  4. Fuzzy matching (Damerau-Levenshtein edit distance)
 *  5. Search, short-query guard (1-2 chars prefix-only), ranking & sorting
 *  6. "Did you mean?" suggestions
 *  7. Formatting helpers (dates, company age, Indian ₹ lakh/crore capital)
 *  8. Safe DOM-based text highlighting (zero XSS risk)
 *  9. UI controller: hero stats, dark mode, autocomplete, recent searches,
 *     status chips with live counts, sort, detail modal with similar companies,
 *     keyboard shortcuts (/ and layered Esc), focus retention & SR announcer
 * 10. Embedded CSV fallback (byte-identical copy for file:// usage)
 */

(function () {
  "use strict";

  /* ------------------------------------------------------------------------
   * 1. Configuration & Constants
   * ------------------------------------------------------------------------ */

  const LOW_WEIGHT_WORDS = new Set([
    "private",
    "pvt",
    "limited",
    "ltd",
    "india",
  ]);

  // Strict ranking order: Exact > Starts-with > Contains > Similar spelling (Fuzzy)
  const MATCH_TIER = {
    EXACT: 4,
    STARTS_WITH: 3,
    CONTAINS: 2,
    FUZZY: 1,
  };

  const TIER_BADGE_LABEL = {
    [MATCH_TIER.EXACT]: "Exact",
    [MATCH_TIER.STARTS_WITH]: "Starts with",
    [MATCH_TIER.CONTAINS]: "Contains",
    [MATCH_TIER.FUZZY]: "Similar spelling",
  };

  const TIER_DETAIL = {
    [MATCH_TIER.EXACT]: "Exact match",
    [MATCH_TIER.STARTS_WITH]: "Starts with",
    [MATCH_TIER.CONTAINS]: "Contains",
    [MATCH_TIER.FUZZY]: "Similar spelling",
  };

  const FIELD_DETAIL = {
    name: "current name",
    old_name: "former name",
    company_number: "CIN",
  };

  const FIELD_PRIORITY = {
    name: 3,
    company_number: 2,
    old_name: 1,
  };

  const STATUS_LIST = [
    "Active",
    "Strike Off",
    "Amalgamated",
    "Under Liquidation",
  ];

  const STATUS_CLASS_MAP = {
    Active: "status-active",
    "Strike Off": "status-strike-off",
    Amalgamated: "status-amalgamated",
    "Under Liquidation": "status-under-liquidation",
  };

  const STATUS_DOT_COLOR_MAP = {
    Active: "dot-active",
    "Strike Off": "dot-strike-off",
    Amalgamated: "dot-amalgamated",
    "Under Liquidation": "dot-under-liquidation",
  };

  const SORT_LABELS = {
    best: "",
    "name-asc": "Sorted: Name A–Z",
    newest: "Sorted: Newest first",
    oldest: "Sorted: Oldest first",
    "capital-desc": "Sorted: Highest capital",
  };

  const DEBOUNCE_MS = 140;
  const ANNOUNCE_DEBOUNCE_MS = 450;
  const RESULTS_PAGE_SIZE = 50;
  const AUTOCOMPLETE_LIMIT = 6;
  const RECENT_SEARCHES_MAX = 6;
  const SIMILAR_COMPANIES_LIMIT = 5;
  const MAX_QUERY_LENGTH = 120;

  const THEME_STORAGE_KEY = "company-search-theme";
  const RECENT_STORAGE_KEY = "company-search-recent";

  const MONTHS_SHORT = [
    "Jan", "Feb", "Mar", "Apr", "May", "Jun",
    "Jul", "Aug", "Sep", "Oct", "Nov", "Dec",
  ];

  /* ------------------------------------------------------------------------
   * 2. CSV Parser (RFC 4180 compatible)
   *    Handles BOM, quoted fields, escaped quotes (""), CRLF/LF,
   *    mid-field unquoted quotes, and validates required headers.
   * ------------------------------------------------------------------------ */

  function parseCsv(csvText) {
    if (!csvText || typeof csvText !== "string") return [];

    const text = csvText.replace(/^\uFEFF/, "");
    const rows = [];
    let row = [];
    let field = "";
    let inQuotes = false;

    for (let i = 0; i < text.length; i++) {
      const ch = text[i];
      const next = text[i + 1];

      if (inQuotes) {
        if (ch === '"' && next === '"') {
          field += '"';
          i++;
        } else if (ch === '"') {
          inQuotes = false;
        } else {
          field += ch;
        }
      } else if (ch === '"' && field.trim() === "") {
        inQuotes = true;
      } else if (ch === ",") {
        row.push(field.trim());
        field = "";
      } else if (ch === "\n" || ch === "\r") {
        if (ch === "\r" && next === "\n") i++;
        row.push(field.trim());
        if (row.some((cell) => cell !== "")) {
          rows.push(row);
        }
        row = [];
        field = "";
      } else {
        field += ch;
      }
    }

    if (field !== "" || row.length > 0) {
      row.push(field.trim());
      if (row.some((cell) => cell !== "")) {
        rows.push(row);
      }
    }

    if (rows.length < 2) return [];

    const headers = rows[0].map((h) => h.toLowerCase());
    const requiredHeaders = ["company_number", "name", "state", "status"];
    if (!requiredHeaders.every((col) => headers.includes(col))) {
      return [];
    }

    return rows.slice(1).map((values) => {
      const raw = Object.create(null);
      headers.forEach((header, idx) => {
        raw[header] = values[idx] !== undefined ? values[idx] : "";
      });
      return prepareCompanyRecord(raw);
    });
  }

  /* ------------------------------------------------------------------------
   * 3. Normalization & Avatar Helpers
   * ------------------------------------------------------------------------ */

  function foldAccents(value) {
    const str = String(value || "");
    return typeof str.normalize === "function"
      ? str.normalize("NFD").replace(/[\u0300-\u036f]/g, "")
      : str;
  }

  function normalizeText(value) {
    return foldAccents(value)
      .toLowerCase()
      .replace(/[^a-z0-9\s]+/g, " ")
      .replace(/\s+/g, " ")
      .trim();
  }

  function normalizeCode(value) {
    return foldAccents(value)
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "");
  }

  function getTokens(normalizedStr) {
    return normalizedStr ? normalizedStr.split(" ").filter(Boolean) : [];
  }

  function stripLowWeightWords(normalizedStr) {
    return getTokens(normalizedStr)
      .filter((word) => !LOW_WEIGHT_WORDS.has(word))
      .join(" ");
  }

  function getCompanyInitials(company) {
    const tokens = company._nameCoreTokens && company._nameCoreTokens.length > 0
      ? company._nameCoreTokens
      : company._nameAllTokens || [];
    if (tokens.length >= 2) {
      return (tokens[0][0] + tokens[1][0]).toUpperCase();
    }
    if (tokens.length === 1) {
      return tokens[0].slice(0, 2).toUpperCase();
    }
    return "CO";
  }

  function getAvatarClass(company) {
    const key = company._firstWord || company._nameNorm || company.name;
    let hash = 0;
    for (let i = 0; i < key.length; i++) {
      hash = (hash * 31 + key.charCodeAt(i)) >>> 0;
    }
    return `av-${hash % 6}`;
  }

  function prepareCompanyRecord(raw) {
    const companyNumber = String(raw.company_number || "").trim();
    const name = String(raw.name || "").trim();
    const oldName = String(raw.old_name || "").trim();
    const state = String(raw.state || "").trim();
    const incorporated = String(raw.incorporated || "").trim();
    const status = String(raw.status || "").trim();
    const capitalCleaned = String(raw.paid_up_capital_inr || "").replace(/[,\s]+/g, "");
    const capitalRaw = capitalCleaned === "" ? NaN : Number(capitalCleaned);
    const paidUpCapital = Number.isFinite(capitalRaw) ? capitalRaw : 0;

    const nameNorm = normalizeText(name);
    const nameCore = stripLowWeightWords(nameNorm) || nameNorm;
    const nameCoreTokens = getTokens(nameCore);
    const nameAllTokens = getTokens(nameNorm);

    const oldNameNorm = normalizeText(oldName);
    const oldNameCore = oldNameNorm
      ? stripLowWeightWords(oldNameNorm) || oldNameNorm
      : "";

    return {
      company_number: companyNumber,
      name,
      old_name: oldName,
      state,
      incorporated,
      status,
      paid_up_capital_inr: paidUpCapital,
      _cinNorm: normalizeCode(companyNumber),
      _nameNorm: nameNorm,
      _nameCore: nameCore,
      _nameCoreTokens: nameCoreTokens,
      _nameAllTokens: nameAllTokens,
      _nameCompact: nameCore.replace(/\s+/g, ""),
      _firstWord: nameCoreTokens[0] || nameAllTokens[0] || "",
      _oldNorm: oldNameNorm,
      _oldCore: oldNameCore,
      _oldCoreTokens: getTokens(oldNameCore),
      _oldAllTokens: getTokens(oldNameNorm),
      _oldCompact: oldNameCore.replace(/\s+/g, ""),
    };
  }

  /* ------------------------------------------------------------------------
   * 4. Fuzzy Matching — Damerau-Levenshtein Edit Distance
   *    Counts minimum single-character edits: insert, delete, substitute,
   *    and adjacent letter swap ("bule" <-> "blue" = 1 edit).
   * ------------------------------------------------------------------------ */

  function damerauLevenshtein(a, b, maxDistance) {
    if (a === b) return 0;
    const lenA = a.length;
    const lenB = b.length;
    if (lenA === 0) return lenB;
    if (lenB === 0) return lenA;

    if (maxDistance !== undefined && Math.abs(lenA - lenB) > maxDistance) {
      return maxDistance + 1;
    }

    let prevPrev = new Array(lenB + 1);
    let prev = new Array(lenB + 1);
    let curr = new Array(lenB + 1);

    for (let j = 0; j <= lenB; j++) {
      prev[j] = j;
    }

    for (let i = 1; i <= lenA; i++) {
      curr[0] = i;
      let rowMin = curr[0];

      for (let j = 1; j <= lenB; j++) {
        const cost = a[i - 1] === b[j - 1] ? 0 : 1;
        let best = Math.min(
          prev[j] + 1,
          curr[j - 1] + 1,
          prev[j - 1] + cost
        );

        if (
          i > 1 &&
          j > 1 &&
          a[i - 1] === b[j - 2] &&
          a[i - 2] === b[j - 1]
        ) {
          best = Math.min(best, prevPrev[j - 2] + 1);
        }

        curr[j] = best;
        if (best < rowMin) rowMin = best;
      }

      if (maxDistance !== undefined && rowMin > maxDistance) {
        return maxDistance + 1;
      }

      const temp = prevPrev;
      prevPrev = prev;
      prev = curr;
      curr = temp;
    }

    return prev[lenB];
  }

  function getMaxEditsForWord(length) {
    if (length <= 2) return 0;
    if (length <= 5) return 1;
    if (length <= 8) return 2;
    return 3;
  }

  function similarityScore(distance, lenA, lenB) {
    const maxLen = Math.max(lenA, lenB);
    if (maxLen === 0) return 1;
    return Math.max(0, 1 - distance / maxLen);
  }

  /* ------------------------------------------------------------------------
   * 5. Search, Short-Query Guard (1-2 chars), Ranking & Sorting
   *    - For 1-2 character queries (e.g. "R", "Ch", "U6"):
   *      ONLY match names, old_names, and CINs that START with the query.
   *      No contains, no all-tokens, no fuzzy matching.
   *    - For 3+ characters: full Exact > Starts with > Contains > Fuzzy.
   * ------------------------------------------------------------------------ */

  function scoreNameField(fieldNorm, fieldCore, fieldCoreTokens, fieldAllTokens, fieldCompact, q, fieldKey) {
    if (!fieldNorm) return null;

    const useCore = q.core.length > 0;
    const qPrimary = useCore ? q.core : q.norm;
    const targetPrimary = useCore ? fieldCore : fieldNorm;
    const qTokens = useCore ? q.coreTokens : q.allTokens;
    const targetTokens = useCore ? fieldCoreTokens : fieldAllTokens;

    // 1) EXACT MATCH (Tier 4)
    if (fieldNorm === q.norm) {
      return {
        tier: MATCH_TIER.EXACT,
        subScore: 1.0,
        field: fieldKey,
        matchMode: "full-exact",
        matchedTokens: q.allTokens,
        lengthDelta: 0,
      };
    }

    if (useCore && fieldCore === q.core) {
      const targetWordSet = new Set(fieldAllTokens);
      const matchedFullTokens = q.allTokens.filter((t) => targetWordSet.has(t)).length;
      const fullTokenRatio = q.allTokens.length > 0 ? matchedFullTokens / q.allTokens.length : 1;
      const fullPrefixBonus = fieldNorm.startsWith(q.norm) ? 0.02 : 0;
      const extraWords = Math.max(0, fieldAllTokens.length - q.allTokens.length);
      return {
        tier: MATCH_TIER.EXACT,
        subScore: 0.90 + fullTokenRatio * 0.06 + fullPrefixBonus - Math.min(extraWords * 0.008, 0.04),
        field: fieldKey,
        matchMode: "core-exact",
        matchedTokens: q.allTokens.filter((t) => targetWordSet.has(t) || !LOW_WEIGHT_WORDS.has(t)),
        lengthDelta: Math.abs(fieldNorm.length - q.norm.length),
      };
    }

    // 2) STARTS-WITH MATCH (Tier 3)
    if (fieldNorm.startsWith(q.norm)) {
      return {
        tier: MATCH_TIER.STARTS_WITH,
        subScore: 0.98 - Math.min((fieldNorm.length - q.norm.length) * 0.002, 0.1),
        field: fieldKey,
        matchMode: "starts-with",
        matchedTokens: q.allTokens,
        lengthDelta: fieldNorm.length - q.norm.length,
        isPrefixOnly: q.norm.length <= 2,
      };
    }

    if (useCore && fieldCore.startsWith(q.core)) {
      return {
        tier: MATCH_TIER.STARTS_WITH,
        subScore: 0.92 - Math.min((fieldCore.length - q.core.length) * 0.002, 0.1),
        field: fieldKey,
        matchMode: "starts-with",
        matchedTokens: q.coreTokens,
        lengthDelta: Math.max(0, fieldCore.length - q.core.length),
        isPrefixOnly: q.core.length <= 2,
      };
    }

    // Short-query rule: for 1-2 character queries, only prefix matches are allowed.
    // Prevents single letters like "R" from matching 591 names containing "r".
    if (q.norm.length <= 2) {
      return null;
    }

    // 3) CONTAINS MATCH (Tier 2) — 3+ character queries only
    if (fieldNorm.includes(q.norm)) {
      return {
        tier: MATCH_TIER.CONTAINS,
        subScore: 0.96 - Math.min((fieldNorm.length - q.norm.length) * 0.002, 0.1),
        field: fieldKey,
        matchMode: "contains",
        matchedTokens: q.allTokens,
        lengthDelta: fieldNorm.length - q.norm.length,
      };
    }

    if (useCore && fieldCore.includes(q.core)) {
      return {
        tier: MATCH_TIER.CONTAINS,
        subScore: 0.90 - Math.min((fieldCore.length - q.core.length) * 0.002, 0.1),
        field: fieldKey,
        matchMode: "contains",
        matchedTokens: q.coreTokens,
        lengthDelta: Math.max(0, fieldCore.length - q.core.length),
      };
    }

    if (qTokens.length > 1) {
      const allFound = qTokens.every((qt) =>
        targetTokens.some((tt) => tt.includes(qt))
      );
      if (allFound) {
        return {
          tier: MATCH_TIER.CONTAINS,
          subScore: 0.85,
          field: fieldKey,
          matchMode: "all-tokens",
          matchedTokens: qTokens,
          lengthDelta: Math.abs(targetPrimary.length - qPrimary.length),
        };
      }
    }

    // 4) FUZZY MATCH (Tier 1) — 3+ character queries only
    if (qTokens.length === 1 && q.compact.length >= 6 && fieldCompact.length >= 4) {
      const compactMax = Math.min(3, Math.floor(q.compact.length * 0.25));
      const compactDist = damerauLevenshtein(q.compact, fieldCompact, compactMax);
      if (compactDist <= compactMax) {
        const sim = similarityScore(compactDist, q.compact.length, fieldCompact.length);
        if (sim >= 0.72) {
          return {
            tier: MATCH_TIER.FUZZY,
            subScore: sim,
            field: fieldKey,
            matchMode: "fuzzy",
            matchedTokens: targetTokens,
            lengthDelta: Math.abs(fieldCompact.length - q.compact.length),
          };
        }
      }
    }

    if (qTokens.length === 0 || targetTokens.length === 0) return null;

    let simTotal = 0;
    const matchedTargetWords = [];

    for (const qt of qTokens) {
      const exactHit = targetTokens.find((tt) => tt === qt);
      if (exactHit) {
        simTotal += 1.0;
        matchedTargetWords.push(exactHit);
        continue;
      }

      const prefixHit = qt.length >= 3 ? targetTokens.find((tt) => tt.startsWith(qt)) : null;
      if (prefixHit) {
        simTotal += 0.94;
        matchedTargetWords.push(prefixHit);
        continue;
      }

      const allowedEdits = getMaxEditsForWord(qt.length);
      if (allowedEdits === 0) return null;

      let bestSim = 0;
      let bestWord = null;

      for (const tt of targetTokens) {
        const dist = damerauLevenshtein(qt, tt, allowedEdits);
        if (dist <= allowedEdits) {
          const sim = similarityScore(dist, qt.length, tt.length);
          if (sim > bestSim) {
            bestSim = sim;
            bestWord = tt;
          }
        }
      }

      if (!bestWord || bestSim < 0.60) return null;

      simTotal += bestSim;
      matchedTargetWords.push(bestWord);
    }

    const avgSim = simTotal / qTokens.length;
    if (avgSim < 0.66) return null;

    const phraseMax = Math.max(2, Math.floor(Math.max(qPrimary.length, targetPrimary.length) * 0.35));
    const phraseDist = damerauLevenshtein(qPrimary, targetPrimary, phraseMax);
    const phraseSim =
      phraseDist <= phraseMax
        ? similarityScore(phraseDist, qPrimary.length, targetPrimary.length)
        : 0;

    return {
      tier: MATCH_TIER.FUZZY,
      subScore: Math.min(0.99, avgSim * 0.8 + phraseSim * 0.2),
      field: fieldKey,
      matchMode: "fuzzy",
      matchedTokens: Array.from(new Set(matchedTargetWords)),
      lengthDelta: Math.abs(targetPrimary.length - qPrimary.length),
    };
  }

  function scoreCompanyNumber(cinNorm, qCode) {
    if (!cinNorm || !qCode) return null;

    if (cinNorm === qCode) {
      return {
        tier: MATCH_TIER.EXACT,
        subScore: 1.0,
        field: "company_number",
        matchMode: "cin-exact",
        matchedCode: qCode,
        lengthDelta: 0,
      };
    }

    if (cinNorm.startsWith(qCode)) {
      return {
        tier: MATCH_TIER.STARTS_WITH,
        subScore: 0.98 - Math.min((cinNorm.length - qCode.length) * 0.004, 0.1),
        field: "company_number",
        matchMode: "cin-prefix",
        matchedCode: qCode,
        lengthDelta: cinNorm.length - qCode.length,
      };
    }

    // Short-query rule: 1-2 character queries only match CINs starting with the query.
    if (qCode.length <= 2) {
      return null;
    }

    if (cinNorm.includes(qCode)) {
      return {
        tier: MATCH_TIER.CONTAINS,
        subScore: 0.94,
        field: "company_number",
        matchMode: "cin-contains",
        matchedCode: qCode,
        lengthDelta: cinNorm.length - qCode.length,
      };
    }

    if (qCode.length >= 8 && /\d/.test(qCode)) {
      const maxEdits = qCode.length >= 16 ? 2 : 1;
      const dist = damerauLevenshtein(qCode, cinNorm, maxEdits);
      if (dist <= maxEdits) {
        const sim = similarityScore(dist, qCode.length, cinNorm.length);
        if (sim >= 0.85) {
          return {
            tier: MATCH_TIER.FUZZY,
            subScore: sim,
            field: "company_number",
            matchMode: "cin-fuzzy",
            matchedCode: cinNorm,
            lengthDelta: Math.abs(cinNorm.length - qCode.length),
          };
        }
      }
    }

    return null;
  }

  function pickBetterMatch(a, b) {
    if (!a) return b;
    if (!b) return a;
    if (b.tier !== a.tier) return b.tier > a.tier ? b : a;
    if (Math.abs(b.subScore - a.subScore) > 0.001) {
      return b.subScore > a.subScore ? b : a;
    }
    const prioDiff = FIELD_PRIORITY[b.field] - FIELD_PRIORITY[a.field];
    if (prioDiff !== 0) return prioDiff > 0 ? b : a;
    return b.lengthDelta < a.lengthDelta ? b : a;
  }

  function prepareQuery(rawInput) {
    const trimmed = String(rawInput || "").trim();
    const wasTruncated = trimmed.length > MAX_QUERY_LENGTH;
    const safeInput = wasTruncated ? trimmed.slice(0, MAX_QUERY_LENGTH) : trimmed;

    const norm = normalizeText(safeInput);
    const core = stripLowWeightWords(norm);
    const code = normalizeCode(safeInput);
    const hasSearchableChars = norm.length > 0 || code.length > 0;
    const hasNonLatinText = !hasSearchableChars && /[\p{L}\p{N}]/u.test(safeInput);

    return {
      raw: trimmed,
      safeInput,
      wasTruncated,
      norm,
      core,
      code,
      isShortQuery: norm.length > 0 && norm.length <= 2,
      allTokens: getTokens(norm),
      coreTokens: getTokens(core),
      compact: (core || norm).replace(/\s+/g, ""),
      hasSearchableChars,
      hasNonLatinText,
    };
  }

  function compareBestMatch(a, b) {
    if (b.match.tier !== a.match.tier) {
      return b.match.tier - a.match.tier;
    }
    if (Math.abs(b.match.subScore - a.match.subScore) > 0.001) {
      return b.match.subScore - a.match.subScore;
    }
    const prioDiff = FIELD_PRIORITY[b.match.field] - FIELD_PRIORITY[a.match.field];
    if (prioDiff !== 0) return prioDiff;
    if (a.match.lengthDelta !== b.match.lengthDelta) {
      return a.match.lengthDelta - b.match.lengthDelta;
    }
    const nameCmp = a.company.name.localeCompare(b.company.name);
    if (nameCmp !== 0) return nameCmp;
    return a.company.company_number.localeCompare(b.company.company_number);
  }

  function sortResults(items, sortMode, hasSearchQuery) {
    const copy = items.slice();
    if (sortMode === "name-asc") {
      return copy.sort(
        (a, b) =>
          a.company.name.localeCompare(b.company.name) ||
          a.company.company_number.localeCompare(b.company.company_number)
      );
    }
    if (sortMode === "newest") {
      return copy.sort(
        (a, b) =>
          b.company.incorporated.localeCompare(a.company.incorporated) ||
          a.company.name.localeCompare(b.company.name)
      );
    }
    if (sortMode === "oldest") {
      return copy.sort(
        (a, b) =>
          a.company.incorporated.localeCompare(b.company.incorporated) ||
          a.company.name.localeCompare(b.company.name)
      );
    }
    if (sortMode === "capital-desc") {
      return copy.sort(
        (a, b) =>
          b.company.paid_up_capital_inr - a.company.paid_up_capital_inr ||
          a.company.name.localeCompare(b.company.name)
      );
    }
    // Default: "best"
    if (hasSearchQuery) {
      return copy.sort(compareBestMatch);
    }
    return copy.sort(
      (a, b) =>
        a.company.name.localeCompare(b.company.name) ||
        a.company.company_number.localeCompare(b.company.company_number)
    );
  }

  /**
   * Main search function.
   * Returns { query, results, statusCounts, totalWithoutFilters }.
   * statusCounts reflects matches for the current search + selected state
   * (so quick status chips always display accurate live counts).
   */
  function searchCompanies(companies, rawQuery, filters = {}) {
    const query = prepareQuery(rawQuery);
    const stateFilter = filters.state || "";
    const statusFilter = filters.status || "";
    const sortMode = filters.sort || "best";

    const statusCounts = {
      "": 0,
      Active: 0,
      "Strike Off": 0,
      Amalgamated: 0,
      "Under Liquidation": 0,
    };

    if (!query.raw) {
      const stateMatched = stateFilter
        ? companies.filter((c) => c.state === stateFilter)
        : companies;

      stateMatched.forEach((c) => {
        statusCounts[""]++;
        if (Object.prototype.hasOwnProperty.call(statusCounts, c.status)) {
          statusCounts[c.status]++;
        }
      });

      const filtered = stateMatched
        .filter((c) => !statusFilter || c.status === statusFilter)
        .map((company) => ({ company, match: null }));

      return {
        query,
        results: sortResults(filtered, sortMode, false),
        statusCounts,
        totalWithoutFilters: companies.length,
      };
    }

    if (!query.hasSearchableChars) {
      return { query, results: [], statusCounts, totalWithoutFilters: 0 };
    }

    const filteredMatches = [];
    let totalWithoutFilters = 0;

    for (const company of companies) {
      const nameMatch = scoreNameField(
        company._nameNorm,
        company._nameCore,
        company._nameCoreTokens,
        company._nameAllTokens,
        company._nameCompact,
        query,
        "name"
      );

      const oldMatch = company._oldNorm
        ? scoreNameField(
            company._oldNorm,
            company._oldCore,
            company._oldCoreTokens,
            company._oldAllTokens,
            company._oldCompact,
            query,
            "old_name"
          )
        : null;

      const cinMatch = scoreCompanyNumber(company._cinNorm, query.code);

      let best = pickBetterMatch(nameMatch, oldMatch);
      best = pickBetterMatch(best, cinMatch);

      if (!best) continue;

      totalWithoutFilters++;

      if (!stateFilter || company.state === stateFilter) {
        statusCounts[""]++;
        if (Object.prototype.hasOwnProperty.call(statusCounts, company.status)) {
          statusCounts[company.status]++;
        }
        if (!statusFilter || company.status === statusFilter) {
          filteredMatches.push({ company, match: best });
        }
      }
    }

    return {
      query,
      results: sortResults(filteredMatches, sortMode, true),
      statusCounts,
      totalWithoutFilters,
    };
  }

  function getSimilarCompanies(companies, targetCompany, limit = SIMILAR_COMPANIES_LIMIT) {
    const firstWord = targetCompany._firstWord;
    if (!firstWord) return { list: [], total: 0, firstWord: "" };

    const matches = companies
      .filter(
        (c) =>
          c.company_number !== targetCompany.company_number &&
          c._firstWord === firstWord
      )
      .sort((a, b) => a.name.localeCompare(b.name) || a.company_number.localeCompare(b.company_number));

    return {
      list: matches.slice(0, limit),
      total: matches.length,
      firstWord,
    };
  }

  function getMatchBadgeMeta(match) {
    if (!match) return null;
    if (match.field === "old_name") {
      return {
        label: "Former name",
        className: "match-badge match-former",
        title: `${TIER_DETAIL[match.tier]} via former name`,
      };
    }
    if (match.field === "company_number") {
      return {
        label: "CIN",
        className: "match-badge match-cin",
        title: `${TIER_DETAIL[match.tier]} via CIN`,
      };
    }
    const label = TIER_BADGE_LABEL[match.tier] || "Match";
    return {
      label,
      className: match.tier === MATCH_TIER.FUZZY ? "match-badge match-fuzzy" : "match-badge",
      title: `${TIER_DETAIL[match.tier]} in ${FIELD_DETAIL[match.field]}`,
    };
  }

  /* ------------------------------------------------------------------------
   * 6. "Did you mean?" Suggestions
   * ------------------------------------------------------------------------ */

  function getDidYouMeanSuggestions(companies, rawQuery, limit = 5) {
    const query = prepareQuery(rawQuery);
    if (!query.hasSearchableChars || query.isShortQuery) return [];

    const qPhrase = query.core || query.norm;
    const qFirst = query.coreTokens[0] || query.allTokens[0] || qPhrase;
    if (!qPhrase) return [];

    const candidateMap = new Map();

    const consider = (displayText, coreText, coreTokens) => {
      if (!coreText) return;
      const key = coreText.toLowerCase();
      if (candidateMap.has(key) && candidateMap.get(key).display.length <= displayText.length) {
        return;
      }

      const phraseDist = damerauLevenshtein(qPhrase, coreText);
      let score = similarityScore(phraseDist, qPhrase.length, coreText.length);

      for (const word of coreTokens) {
        const wd = damerauLevenshtein(qFirst, word);
        const ws = similarityScore(wd, qFirst.length, word.length);
        if (ws > score) score = ws;
      }

      if (score >= 0.50) {
        const existing = candidateMap.get(key);
        if (!existing || score > existing.score) {
          candidateMap.set(key, { display: displayText, score });
        }
      }
    };

    for (const c of companies) {
      consider(c.name, c._nameCore, c._nameCoreTokens);
      if (c.old_name) {
        consider(c.old_name, c._oldCore, c._oldCoreTokens);
      }
    }

    return Array.from(candidateMap.values())
      .sort((a, b) => b.score - a.score || a.display.localeCompare(b.display))
      .slice(0, limit)
      .map((item) => item.display);
  }

  /* ------------------------------------------------------------------------
   * 7. Formatting Helpers
   * ------------------------------------------------------------------------ */

  function parseIsoDateUtc(isoDate) {
    const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(isoDate || "").trim());
    if (!match) return null;
    const year = Number(match[1]);
    const monthIndex = Number(match[2]) - 1;
    const day = Number(match[3]);
    if (monthIndex < 0 || monthIndex > 11 || day < 1 || day > 31) return null;
    const check = new Date(Date.UTC(year, monthIndex, day));
    if (
      check.getUTCFullYear() !== year ||
      check.getUTCMonth() !== monthIndex ||
      check.getUTCDate() !== day
    ) {
      return null;
    }
    return { year, monthIndex, day, date: check };
  }

  function formatIncorporatedDate(isoDate) {
    const parsed = parseIsoDateUtc(isoDate);
    if (!parsed) return isoDate || "—";
    return `${parsed.day} ${MONTHS_SHORT[parsed.monthIndex]} ${parsed.year}`;
  }

  function formatCompanyAge(isoDate) {
    const parsed = parseIsoDateUtc(isoDate);
    if (!parsed) return "";
    const now = new Date();
    let years = now.getUTCFullYear() - parsed.year;
    if (
      now.getUTCMonth() < parsed.monthIndex ||
      (now.getUTCMonth() === parsed.monthIndex && now.getUTCDate() < parsed.day)
    ) {
      years--;
    }
    if (years < 0) return "";
    if (years === 0) return "Less than 1 year old";
    return years === 1 ? "1 year old" : `${years} years old`;
  }

  function trimDecimals(value, decimals = 2) {
    return value.toFixed(decimals).replace(/\.?0+$/, "");
  }

  function formatIndianCapital(amount) {
    const num = Number(amount);
    if (!Number.isFinite(num) || num <= 0) return "—";
    if (num >= 10000000) {
      return `₹${trimDecimals(num / 10000000, 2)} crore`;
    }
    if (num >= 100000) {
      return `₹${trimDecimals(num / 100000, 2)} lakh`;
    }
    return `₹${num.toLocaleString("en-IN")}`;
  }

  function formatExactRupees(amount) {
    const num = Number(amount);
    if (!Number.isFinite(num)) return "";
    return `₹${num.toLocaleString("en-IN")}`;
  }

  /* ------------------------------------------------------------------------
   * 8. Safe DOM-based Highlighting (Zero XSS Risk)
   * ------------------------------------------------------------------------ */

  function mergeRanges(ranges) {
    if (ranges.length <= 1) return ranges;
    const sorted = ranges.slice().sort((a, b) => a[0] - b[0]);
    const merged = [sorted[0].slice()];
    for (let i = 1; i < sorted.length; i++) {
      const last = merged[merged.length - 1];
      const curr = sorted[i];
      if (curr[0] <= last[1]) {
        last[1] = Math.max(last[1], curr[1]);
      } else {
        merged.push(curr.slice());
      }
    }
    return merged;
  }

  function appendHighlightedText(container, text, matchTokensOrPhrase, options = {}) {
    const isCode = Boolean(options.isCode);
    const prefixOnly = Boolean(options.prefixOnly);
    const source = String(text || "");
    if (!source || !matchTokensOrPhrase) {
      container.textContent = source;
      return;
    }

    const lower = source.toLowerCase();
    let ranges = [];

    if (isCode) {
      const needle = String(matchTokensOrPhrase).toLowerCase();
      if (needle) {
        if (prefixOnly) {
          if (lower.startsWith(needle)) ranges.push([0, needle.length]);
        } else {
          let pos = 0;
          while ((pos = lower.indexOf(needle, pos)) !== -1) {
            ranges.push([pos, pos + needle.length]);
            pos += needle.length;
          }
        }
      }
    } else {
      const tokens = Array.isArray(matchTokensOrPhrase)
        ? matchTokensOrPhrase
        : [matchTokensOrPhrase];

      if (prefixOnly) {
        const prefix = String(tokens.join(" ")).trim().toLowerCase();
        if (prefix && lower.startsWith(prefix)) {
          ranges.push([0, prefix.length]);
        }
      } else {
        tokens.forEach((rawToken) => {
          const token = String(rawToken || "").trim().toLowerCase();
          if (!token) return;
          let pos = 0;
          while ((pos = lower.indexOf(token, pos)) !== -1) {
            ranges.push([pos, pos + token.length]);
            pos += token.length;
          }
        });
      }
    }

    ranges = mergeRanges(ranges);

    if (ranges.length === 0) {
      container.textContent = source;
      return;
    }

    let cursor = 0;
    for (const [start, end] of ranges) {
      if (start > cursor) {
        container.appendChild(document.createTextNode(source.slice(cursor, start)));
      }
      const mark = document.createElement("mark");
      mark.className = "hl";
      mark.textContent = source.slice(start, end);
      container.appendChild(mark);
      cursor = end;
    }
    if (cursor < source.length) {
      container.appendChild(document.createTextNode(source.slice(cursor)));
    }
  }

  function getHighlightTargets(match, query) {
    if (!match) return { target: null, prefixOnly: false };
    if (match.field === "company_number") {
      if (match.matchMode === "cin-fuzzy") return { target: null, prefixOnly: false };
      return {
        target: match.matchedCode || query.code,
        prefixOnly: query.code.length <= 2,
      };
    }
    if (match.matchMode === "fuzzy") {
      return { target: match.matchedTokens, prefixOnly: false };
    }
    const target =
      match.matchedTokens && match.matchedTokens.length > 0
        ? match.matchedTokens
        : query.coreTokens.length > 0
        ? query.coreTokens
        : query.allTokens;
    return { target, prefixOnly: Boolean(match.isPrefixOnly) };
  }

  /* ------------------------------------------------------------------------
   * 9. UI Controller (runs only in browser)
   * ------------------------------------------------------------------------ */

  function safeStorageGet(key) {
    try {
      return window.localStorage.getItem(key);
    } catch (_e) {
      return null;
    }
  }

  function safeStorageSet(key, value) {
    try {
      window.localStorage.setItem(key, value);
    } catch (_e) {}
  }

  function safeStorageRemove(key) {
    try {
      window.localStorage.removeItem(key);
    } catch (_e) {}
  }

  function initApp() {
    const els = {
      themeToggleBtn: document.getElementById("theme-toggle-btn"),
      themeToggleLabel: document.getElementById("theme-toggle-label"),
      statTotal: document.getElementById("stat-total"),
      statActive: document.getElementById("stat-active"),
      statStates: document.getElementById("stat-states"),
      searchForm: document.getElementById("search-form"),
      searchCombobox: document.getElementById("search-combobox"),
      searchInput: document.getElementById("search-input"),
      clearSearchBtn: document.getElementById("clear-search-btn"),
      searchKbd: document.getElementById("search-kbd"),
      autocompleteList: document.getElementById("autocomplete-list"),
      recentBar: document.getElementById("recent-searches-bar"),
      recentList: document.getElementById("recent-searches-list"),
      clearRecentBtn: document.getElementById("clear-recent-btn"),
      inputNotice: document.getElementById("input-notice"),
      statusChips: Array.from(document.querySelectorAll(".status-chip")),
      chipCounts: {
        "": document.getElementById("chip-count-all"),
        Active: document.getElementById("chip-count-active"),
        "Strike Off": document.getElementById("chip-count-strike-off"),
        Amalgamated: document.getElementById("chip-count-amalgamated"),
        "Under Liquidation": document.getElementById("chip-count-under-liquidation"),
      },
      stateFilter: document.getElementById("state-filter"),
      statusFilter: document.getElementById("status-filter"),
      sortSelect: document.getElementById("sort-select"),
      resetFiltersBtn: document.getElementById("reset-filters-btn"),
      resultsToolbar: document.getElementById("results-toolbar"),
      resultsCount: document.getElementById("results-count"),
      srAnnouncer: document.getElementById("sr-announcer"),
      rankingLegend: document.getElementById("ranking-legend"),
      startState: document.getElementById("start-state"),
      noResultsState: document.getElementById("no-results-state"),
      noResultsMessage: document.getElementById("no-results-message"),
      filterRelaxBox: document.getElementById("filter-relax-box"),
      filterRelaxText: document.getElementById("filter-relax-text"),
      relaxFiltersBtn: document.getElementById("relax-filters-btn"),
      didYouMeanWrap: document.getElementById("did-you-mean-wrap"),
      didYouMeanList: document.getElementById("did-you-mean-list"),
      errorState: document.getElementById("error-state"),
      errorMessage: document.getElementById("error-message"),
      resultsSection: document.getElementById("results-section"),
      resultsList: document.getElementById("results-list"),
      loadMoreWrap: document.getElementById("load-more-wrap"),
      loadMoreBtn: document.getElementById("load-more-btn"),
      modalBackdrop: document.getElementById("detail-modal-backdrop"),
      modalDialog: document.getElementById("detail-modal"),
      modalAvatar: document.getElementById("detail-avatar"),
      modalTitle: document.getElementById("detail-title"),
      modalBadges: document.getElementById("detail-badges"),
      modalCloseBtn: document.getElementById("detail-close-btn"),
      modalFormerly: document.getElementById("detail-formerly"),
      modalFormerlyValue: document.getElementById("detail-formerly-value"),
      modalFields: document.getElementById("detail-fields"),
      modalSimilarWrap: document.getElementById("detail-similar-wrap"),
      modalSimilarHeading: document.getElementById("detail-similar-heading"),
      modalSimilarList: document.getElementById("detail-similar-list"),
      modalSearchSimilarBtn: document.getElementById("detail-search-similar-btn"),
      toast: document.getElementById("toast"),
    };

    const appState = {
      companies: [],
      lastResults: [],
      lastQuery: prepareQuery(""),
      visibleLimit: RESULTS_PAGE_SIZE,
      debounceTimer: null,
      announceTimer: null,
      lastAnnouncement: "",
      toastTimer: null,
      dataSourceLabel: "",
      // Autocomplete state
      acItems: [],
      acIndex: -1,
      acOpen: false,
      // Modal state
      modalOpen: false,
      modalOpener: null,
      // Recent searches
      recentSearches: loadRecentSearches(),
    };

    /* -- Theme Toggle -- */
    function applyTheme(theme) {
      const isDark = theme === "dark";
      if (isDark) {
        document.documentElement.setAttribute("data-theme", "dark");
      } else {
        document.documentElement.removeAttribute("data-theme");
      }
      els.themeToggleBtn.setAttribute("aria-pressed", String(isDark));
      els.themeToggleBtn.setAttribute(
        "aria-label",
        isDark ? "Switch to light mode" : "Switch to dark mode"
      );
      els.themeToggleLabel.textContent = isDark ? "Light" : "Dark";
    }

    function initTheme() {
      const current = document.documentElement.getAttribute("data-theme") === "dark" ? "dark" : "light";
      applyTheme(current);
      els.themeToggleBtn.addEventListener("click", () => {
        const next = document.documentElement.getAttribute("data-theme") === "dark" ? "light" : "dark";
        applyTheme(next);
        safeStorageSet(THEME_STORAGE_KEY, next);
      });
    }

    /* -- Recent Searches -- */
    function loadRecentSearches() {
      const raw = safeStorageGet(RECENT_STORAGE_KEY);
      if (!raw) return [];
      try {
        const parsed = JSON.parse(raw);
        if (!Array.isArray(parsed)) return [];
        return parsed
          .filter((item) => typeof item === "string" && item.trim().length > 0)
          .slice(0, RECENT_SEARCHES_MAX);
      } catch (_e) {
        return [];
      }
    }

    function saveRecentSearch(rawQuery) {
      const cleaned = String(rawQuery || "").replace(/\s+/g, " ").trim();
      if (cleaned.length < 2) return;
      const capped = cleaned.length > MAX_QUERY_LENGTH ? cleaned.slice(0, MAX_QUERY_LENGTH) : cleaned;
      if (!prepareQuery(capped).hasSearchableChars) return;
      const lower = capped.toLowerCase();
      appState.recentSearches = [
        capped,
        ...appState.recentSearches.filter((q) => q.toLowerCase() !== lower),
      ].slice(0, RECENT_SEARCHES_MAX);
      safeStorageSet(RECENT_STORAGE_KEY, JSON.stringify(appState.recentSearches));
      renderRecentSearches();
    }

    function renderRecentSearches() {
      els.recentList.textContent = "";
      if (!appState.recentSearches.length) {
        els.recentBar.hidden = true;
        return;
      }
      els.recentBar.hidden = false;
      appState.recentSearches.forEach((term) => {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "recent-chip";
        btn.textContent = term;
        btn.title = `Search "${term}"`;
        btn.addEventListener("click", () => {
          els.searchInput.value = term;
          closeAutocomplete();
          saveRecentSearch(term);
          clearTimeout(appState.debounceTimer);
          runSearchAndRender(true, { announceImmediate: true });
          els.searchInput.focus();
        });
        els.recentList.appendChild(btn);
      });
    }

    /* -- Polite Debounced Screen Reader Announcer -- */
    function announceStatus(message, immediate = false) {
      if (!els.srAnnouncer) return;
      clearTimeout(appState.announceTimer);

      const commit = () => {
        if (message === appState.lastAnnouncement) return;
        appState.lastAnnouncement = message;
        els.srAnnouncer.textContent = "";
        requestAnimationFrame(() => {
          els.srAnnouncer.textContent = message;
        });
      };

      if (immediate) {
        commit();
      } else {
        appState.announceTimer = setTimeout(commit, ANNOUNCE_DEBOUNCE_MS);
      }
    }

    function showToast(message) {
      els.toast.textContent = message;
      els.toast.hidden = false;
      clearTimeout(appState.toastTimer);
      appState.toastTimer = setTimeout(() => {
        els.toast.hidden = true;
      }, 1800);
    }

    /* -- Copy CIN -- */
    function copyCin(cin) {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard
          .writeText(cin)
          .then(() => showToast(`Copied ${cin}`))
          .catch(() => fallbackCopy(cin));
      } else {
        fallbackCopy(cin);
      }
    }

    function fallbackCopy(text) {
      const previousFocus = document.activeElement;
      const textarea = document.createElement("textarea");
      textarea.value = text;
      textarea.setAttribute("readonly", "");
      textarea.style.position = "fixed";
      textarea.style.opacity = "0";
      document.body.appendChild(textarea);
      textarea.select();
      try {
        document.execCommand("copy");
        showToast(`Copied ${text}`);
      } catch (_err) {
        showToast("Could not copy automatically");
      }
      document.body.removeChild(textarea);
      if (previousFocus && previousFocus.isConnected && typeof previousFocus.focus === "function") {
        previousFocus.focus();
      }
    }

    function createCopyIcon() {
      const ns = "http://www.w3.org/2000/svg";
      const svg = document.createElementNS(ns, "svg");
      svg.setAttribute("width", "14");
      svg.setAttribute("height", "14");
      svg.setAttribute("viewBox", "0 0 24 24");
      svg.setAttribute("fill", "none");
      svg.setAttribute("stroke", "currentColor");
      svg.setAttribute("stroke-width", "2");
      svg.setAttribute("stroke-linecap", "round");
      svg.setAttribute("stroke-linejoin", "round");
      svg.setAttribute("aria-hidden", "true");

      const rect = document.createElementNS(ns, "rect");
      rect.setAttribute("x", "9");
      rect.setAttribute("y", "9");
      rect.setAttribute("width", "13");
      rect.setAttribute("height", "13");
      rect.setAttribute("rx", "2");
      const path = document.createElementNS(ns, "path");
      path.setAttribute("d", "M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1");

      svg.appendChild(rect);
      svg.appendChild(path);
      return svg;
    }

    /* -- Hero Stats & Filter Sync -- */
    function updateHeroStats(companies) {
      const total = companies.length;
      const activeCount = companies.filter((c) => c.status === "Active").length;
      const stateCount = new Set(companies.map((c) => c.state).filter(Boolean)).size;
      els.statTotal.textContent = total.toLocaleString("en-IN");
      els.statActive.textContent = activeCount.toLocaleString("en-IN");
      els.statStates.textContent = stateCount.toLocaleString("en-IN");
    }

    function updateStatusChips(statusCounts, activeStatus) {
      ["", ...STATUS_LIST].forEach((statusKey) => {
        const countEl = els.chipCounts[statusKey];
        if (countEl) {
          countEl.textContent = String(statusCounts[statusKey] || 0);
        }
      });
      els.statusChips.forEach((chip) => {
        const isSelected = (chip.getAttribute("data-status") || "") === activeStatus;
        chip.classList.toggle("is-active", isSelected);
        chip.setAttribute("aria-pressed", String(isSelected));
      });
    }

    function updateInputControls() {
      const hasQuery = els.searchInput.value.length > 0;
      els.clearSearchBtn.hidden = !hasQuery;
      els.searchKbd.hidden = hasQuery;

      const hasFilters = Boolean(
        els.stateFilter.value ||
        els.statusFilter.value ||
        els.sortSelect.value !== "best"
      );
      els.resetFiltersBtn.disabled = !hasFilters && !hasQuery;
    }

    function populateStateFilter(companies) {
      const uniqueStates = Array.from(
        new Set(companies.map((c) => c.state).filter(Boolean))
      ).sort((a, b) => a.localeCompare(b));

      const fragment = document.createDocumentFragment();
      uniqueStates.forEach((stateName) => {
        const opt = document.createElement("option");
        opt.value = stateName;
        opt.textContent = stateName;
        fragment.appendChild(opt);
      });
      els.stateFilter.appendChild(fragment);
    }

    /* -- Autocomplete Dropdown -- */
    function closeAutocomplete() {
      appState.acOpen = false;
      appState.acIndex = -1;
      els.autocompleteList.hidden = true;
      els.searchInput.setAttribute("aria-expanded", "false");
      els.searchInput.removeAttribute("aria-activedescendant");
    }

    function updateAutocompleteSelection() {
      const items = els.autocompleteList.querySelectorAll(".autocomplete-item");
      items.forEach((el, idx) => {
        const selected = idx === appState.acIndex;
        el.classList.toggle("is-selected", selected);
        el.setAttribute("aria-selected", String(selected));
        if (selected) {
          els.searchInput.setAttribute("aria-activedescendant", el.id);
          el.scrollIntoView({ block: "nearest" });
        }
      });
      if (appState.acIndex < 0) {
        els.searchInput.removeAttribute("aria-activedescendant");
      }
    }

    function pickAutocompleteItem(entry) {
      if (!entry) return;
      const value = entry.match && entry.match.field === "old_name"
        ? entry.company.old_name
        : entry.match && entry.match.field === "company_number"
        ? entry.company.company_number
        : entry.company.name;

      els.searchInput.value = value;
      closeAutocomplete();
      saveRecentSearch(value);
      clearTimeout(appState.debounceTimer);
      runSearchAndRender(true, { announceImmediate: true, showAutocomplete: false });
      els.searchInput.focus();
    }

    function renderAutocomplete(results, query) {
      if (
        document.activeElement !== els.searchInput ||
        !query.raw ||
        !query.hasSearchableChars ||
        results.length === 0
      ) {
        closeAutocomplete();
        return;
      }

      const items = results.slice(0, AUTOCOMPLETE_LIMIT);
      appState.acItems = items;
      appState.acIndex = -1;

      const fragment = document.createDocumentFragment();
      items.forEach((entry, idx) => {
        const { company, match } = entry;
        const li = document.createElement("li");
        li.id = `ac-opt-${idx}`;
        li.className = "autocomplete-item";
        li.setAttribute("role", "option");
        li.setAttribute("aria-selected", "false");

        const main = document.createElement("div");
        main.className = "ac-main";

        const nameEl = document.createElement("div");
        nameEl.className = "ac-name";
        if (match && match.field === "name") {
          const hl = getHighlightTargets(match, query);
          appendHighlightedText(nameEl, company.name, hl.target, {
            isCode: false,
            prefixOnly: hl.prefixOnly,
          });
        } else {
          nameEl.textContent = company.name;
        }
        main.appendChild(nameEl);

        const sub = document.createElement("div");
        sub.className = "ac-sub";
        const cinSpan = document.createElement("span");
        cinSpan.className = "ac-cin";
        cinSpan.textContent = company.company_number;
        sub.appendChild(cinSpan);

        const stateSpan = document.createElement("span");
        stateSpan.textContent = `· ${company.state}`;
        sub.appendChild(stateSpan);

        if (match && match.field === "old_name" && company.old_name) {
          const oldSpan = document.createElement("span");
          oldSpan.textContent = `· Formerly ${company.old_name}`;
          sub.appendChild(oldSpan);
        }
        main.appendChild(sub);

        const meta = document.createElement("div");
        meta.className = "ac-meta";
        const dot = document.createElement("span");
        dot.className = `ac-dot ${STATUS_DOT_COLOR_MAP[company.status] || ""}`;
        dot.setAttribute("aria-hidden", "true");
        meta.appendChild(dot);

        const tagSpan = document.createElement("span");
        const badgeMeta = getMatchBadgeMeta(match);
        tagSpan.textContent = badgeMeta ? badgeMeta.label : company.status;
        meta.appendChild(tagSpan);

        li.appendChild(main);
        li.appendChild(meta);

        // Use mousedown so click works before input blur closes the list
        li.addEventListener("mousedown", (event) => {
          event.preventDefault();
          pickAutocompleteItem(entry);
        });

        fragment.appendChild(li);
      });

      els.autocompleteList.textContent = "";
      els.autocompleteList.appendChild(fragment);
      els.autocompleteList.hidden = false;
      els.searchInput.setAttribute("aria-expanded", "true");
      appState.acOpen = true;
    }

    /* -- Company Detail Modal -- */
    function createStatusBadgeEl(status) {
      const statusBadge = document.createElement("span");
      const statusClass = STATUS_CLASS_MAP[status] || "status-unknown";
      statusBadge.className = `status-badge ${statusClass}`;

      const dot = document.createElement("span");
      dot.className = "status-dot";
      dot.setAttribute("aria-hidden", "true");
      statusBadge.appendChild(dot);

      const text = document.createElement("span");
      text.textContent = status;
      statusBadge.appendChild(text);
      return statusBadge;
    }

    function openDetailModal(entry, openerEl) {
      const { company, match } = entry;
      if (!appState.modalOpen) {
        appState.modalOpener = openerEl || document.activeElement;
      }

      closeAutocomplete();
      if (match && appState.lastQuery.raw.length >= 3) {
        saveRecentSearch(appState.lastQuery.raw);
      }

      els.modalAvatar.className = `company-avatar avatar-lg ${getAvatarClass(company)}`;
      els.modalAvatar.textContent = getCompanyInitials(company);
      els.modalTitle.textContent = company.name;

      els.modalBadges.textContent = "";
      els.modalBadges.appendChild(createStatusBadgeEl(company.status));
      if (match) {
        const badgeMeta = getMatchBadgeMeta(match);
        const pill = document.createElement("span");
        pill.className = badgeMeta.className;
        pill.textContent = badgeMeta.label;
        pill.title = badgeMeta.title;
        els.modalBadges.appendChild(pill);
      }

      if (company.old_name) {
        els.modalFormerly.hidden = false;
        els.modalFormerlyValue.textContent = company.old_name;
      } else {
        els.modalFormerly.hidden = true;
      }

      // Structured fields
      els.modalFields.textContent = "";
      const addField = (label, valueNodeOrText, wide = false, subText = "") => {
        const box = document.createElement("div");
        box.className = wide ? "detail-field detail-field-wide" : "detail-field";
        const dt = document.createElement("dt");
        dt.textContent = label;
        const dd = document.createElement("dd");
        if (typeof valueNodeOrText === "string") {
          dd.textContent = valueNodeOrText;
        } else {
          dd.appendChild(valueNodeOrText);
        }
        if (subText) {
          const sub = document.createElement("span");
          sub.className = "detail-sub";
          sub.textContent = subText;
          dd.appendChild(sub);
        }
        box.appendChild(dt);
        box.appendChild(dd);
        els.modalFields.appendChild(box);
      };

      const cinRow = document.createElement("span");
      cinRow.className = "cin-value";
      const cinText = document.createElement("span");
      cinText.className = "cin-code";
      cinText.textContent = company.company_number;
      const cinCopyBtn = document.createElement("button");
      cinCopyBtn.type = "button";
      cinCopyBtn.className = "copy-cin-btn";
      cinCopyBtn.setAttribute("aria-label", `Copy company number ${company.company_number}`);
      cinCopyBtn.title = "Copy CIN";
      cinCopyBtn.appendChild(createCopyIcon());
      cinCopyBtn.addEventListener("click", () => copyCin(company.company_number));
      cinRow.appendChild(cinText);
      cinRow.appendChild(cinCopyBtn);

      addField("Company number (CIN)", cinRow, true);
      addField("Registered state", company.state || "—");
      addField(
        "Incorporated",
        formatIncorporatedDate(company.incorporated),
        false,
        formatCompanyAge(company.incorporated)
      );
      addField(
        "Paid-up capital",
        formatIndianCapital(company.paid_up_capital_inr),
        false,
        formatExactRupees(company.paid_up_capital_inr)
      );
      addField("Status", company.status || "—");
      if (match) {
        addField(
          "Matched via",
          `${TIER_DETAIL[match.tier]} in ${FIELD_DETAIL[match.field]}`,
          true
        );
      }

      // Similar companies sharing the same first name word
      const similar = getSimilarCompanies(appState.companies, company, SIMILAR_COMPANIES_LIMIT);
      els.modalSimilarList.textContent = "";
      if (similar.list.length > 0) {
        els.modalSimilarWrap.hidden = false;
        const capWord = similar.firstWord.charAt(0).toUpperCase() + similar.firstWord.slice(1);
        els.modalSimilarHeading.textContent = `Similar companies (${similar.total} more starting with "${capWord}")`;
        els.modalSearchSimilarBtn.textContent = `Search all "${capWord}"`;
        els.modalSearchSimilarBtn.onclick = () => {
          closeDetailModal(false);
          els.searchInput.value = capWord;
          els.stateFilter.value = "";
          els.statusFilter.value = "";
          saveRecentSearch(capWord);
          clearTimeout(appState.debounceTimer);
          runSearchAndRender(true, { announceImmediate: true, showAutocomplete: false });
          els.searchInput.focus();
        };

        similar.list.forEach((other) => {
          const btn = document.createElement("button");
          btn.type = "button";
          btn.className = "similar-row";

          const main = document.createElement("div");
          main.className = "similar-row-main";
          const nm = document.createElement("div");
          nm.className = "similar-row-name";
          nm.textContent = other.name;
          const meta = document.createElement("div");
          meta.className = "similar-row-meta";
          meta.textContent = `${other.company_number} · ${other.state}`;
          main.appendChild(nm);
          main.appendChild(meta);

          btn.appendChild(main);
          btn.appendChild(createStatusBadgeEl(other.status));
          btn.addEventListener("click", () => {
            openDetailModal({ company: other, match: null }, appState.modalOpener);
          });
          els.modalSimilarList.appendChild(btn);
        });
      } else {
        els.modalSimilarWrap.hidden = true;
      }

      appState.modalOpen = true;
      els.modalBackdrop.hidden = false;
      document.body.classList.add("modal-open");
      els.modalDialog.scrollTop = 0;
      els.modalCloseBtn.focus();
    }

    function closeDetailModal(restoreFocus = true) {
      if (!appState.modalOpen) return;
      appState.modalOpen = false;
      els.modalBackdrop.hidden = true;
      document.body.classList.remove("modal-open");
      if (
        restoreFocus &&
        appState.modalOpener &&
        appState.modalOpener.isConnected &&
        typeof appState.modalOpener.focus === "function"
      ) {
        appState.modalOpener.focus();
      }
      appState.modalOpener = null;
    }

    function trapModalFocus(event) {
      if (event.key !== "Tab" || !appState.modalOpen) return;
      const focusable = Array.from(
        els.modalDialog.querySelectorAll(
          'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
        )
      ).filter((el) => el.offsetParent !== null);
      if (!focusable.length) return;
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    }

    /* -- Card Rendering -- */
    function createCompanyCard(entry, query, animIndex) {
      const { company, match } = entry;
      const card = document.createElement("article");
      card.className = "company-card";
      if (animIndex < 10) {
        card.style.animationDelay = `${animIndex * 28}ms`;
      } else {
        card.style.animation = "none";
      }

      const header = document.createElement("div");
      header.className = "card-header";

      const identity = document.createElement("div");
      identity.className = "card-identity";

      const avatar = document.createElement("div");
      avatar.className = `company-avatar ${getAvatarClass(company)}`;
      avatar.setAttribute("aria-hidden", "true");
      avatar.textContent = getCompanyInitials(company);
      identity.appendChild(avatar);

      const titleBlock = document.createElement("div");
      titleBlock.className = "card-title-block";

      const heading = document.createElement("h2");
      heading.className = "company-name";

      const nameBtn = document.createElement("button");
      nameBtn.type = "button";
      nameBtn.className = "company-name-btn";
      if (match && match.field === "name") {
        const hl = getHighlightTargets(match, query);
        appendHighlightedText(nameBtn, company.name, hl.target, {
          isCode: false,
          prefixOnly: hl.prefixOnly,
        });
      } else {
        nameBtn.textContent = company.name;
      }
      nameBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        openDetailModal(entry, nameBtn);
      });
      heading.appendChild(nameBtn);
      titleBlock.appendChild(heading);

      if (company.old_name) {
        const isOldNameMatch = Boolean(match && match.field === "old_name");
        const former = document.createElement("div");
        former.className = isOldNameMatch ? "formerly-line is-match" : "formerly-line";

        const label = document.createElement("span");
        label.className = "formerly-label";
        label.textContent = "Formerly:";
        former.appendChild(label);

        const formerText = document.createElement("span");
        if (isOldNameMatch) {
          const hl = getHighlightTargets(match, query);
          appendHighlightedText(formerText, company.old_name, hl.target, {
            isCode: false,
            prefixOnly: hl.prefixOnly,
          });
        } else {
          formerText.textContent = company.old_name;
        }
        former.appendChild(formerText);
        titleBlock.appendChild(former);
      }

      identity.appendChild(titleBlock);
      header.appendChild(identity);

      const badges = document.createElement("div");
      badges.className = "card-badges";

      if (match) {
        const badgeMeta = getMatchBadgeMeta(match);
        const matchPill = document.createElement("span");
        matchPill.className = badgeMeta.className;
        matchPill.textContent = badgeMeta.label;
        matchPill.title = badgeMeta.title;
        badges.appendChild(matchPill);
      }

      badges.appendChild(createStatusBadgeEl(company.status));
      header.appendChild(badges);
      card.appendChild(header);

      const dl = document.createElement("dl");
      dl.className = "card-meta";

      const cinItem = document.createElement("div");
      cinItem.className = "meta-item";
      const cinDt = document.createElement("dt");
      cinDt.textContent = "Company number";
      const cinDd = document.createElement("dd");
      cinDd.className = "cin-value";

      const cinSpan = document.createElement("span");
      cinSpan.className = "cin-code";
      if (match && match.field === "company_number") {
        const hl = getHighlightTargets(match, query);
        appendHighlightedText(cinSpan, company.company_number, hl.target, {
          isCode: true,
          prefixOnly: hl.prefixOnly,
        });
      } else {
        cinSpan.textContent = company.company_number;
      }

      const copyBtn = document.createElement("button");
      copyBtn.type = "button";
      copyBtn.className = "copy-cin-btn";
      copyBtn.setAttribute("aria-label", `Copy company number ${company.company_number}`);
      copyBtn.title = "Copy CIN";
      copyBtn.appendChild(createCopyIcon());
      copyBtn.addEventListener("click", (event) => {
        event.stopPropagation();
        copyCin(company.company_number);
      });

      cinDd.appendChild(cinSpan);
      cinDd.appendChild(copyBtn);
      cinItem.appendChild(cinDt);
      cinItem.appendChild(cinDd);

      const stateItem = document.createElement("div");
      stateItem.className = "meta-item";
      const stateDt = document.createElement("dt");
      stateDt.textContent = "State";
      const stateDd = document.createElement("dd");
      stateDd.textContent = company.state;
      stateItem.appendChild(stateDt);
      stateItem.appendChild(stateDd);

      const incItem = document.createElement("div");
      incItem.className = "meta-item";
      const incDt = document.createElement("dt");
      incDt.textContent = "Incorporated";
      const incDd = document.createElement("dd");
      incDd.textContent = formatIncorporatedDate(company.incorporated);
      incItem.appendChild(incDt);
      incItem.appendChild(incDd);

      const capItem = document.createElement("div");
      capItem.className = "meta-item";
      const capDt = document.createElement("dt");
      capDt.textContent = "Paid-up capital";
      const capDd = document.createElement("dd");
      capDd.className = "capital-value";
      capDd.textContent = formatIndianCapital(company.paid_up_capital_inr);
      capDd.title = formatExactRupees(company.paid_up_capital_inr);
      capItem.appendChild(capDt);
      capItem.appendChild(capDd);

      dl.appendChild(cinItem);
      dl.appendChild(stateItem);
      dl.appendChild(incItem);
      dl.appendChild(capItem);
      card.appendChild(dl);

      // Clicking anywhere on the card (outside buttons) opens the detail modal
      card.addEventListener("click", (event) => {
        if (event.target.closest("button")) return;
        openDetailModal(entry, nameBtn);
      });

      return card;
    }

    function renderResultsList(appendFromIndex = null) {
      const total = appState.lastResults.length;
      const toShowCount = Math.min(total, appState.visibleLimit);
      let firstNewHeading = null;

      if (appendFromIndex !== null && appendFromIndex > 0 && appendFromIndex < toShowCount) {
        const fragment = document.createDocumentFragment();
        appState.lastResults.slice(appendFromIndex, toShowCount).forEach((entry, idx) => {
          const card = createCompanyCard(entry, appState.lastQuery, idx);
          if (idx === 0) {
            firstNewHeading = card.querySelector(".company-name-btn");
          }
          fragment.appendChild(card);
        });
        els.resultsList.appendChild(fragment);
      } else {
        const fragment = document.createDocumentFragment();
        appState.lastResults.slice(0, toShowCount).forEach((entry, idx) => {
          fragment.appendChild(createCompanyCard(entry, appState.lastQuery, idx));
        });
        els.resultsList.textContent = "";
        els.resultsList.appendChild(fragment);
      }

      const remaining = total - toShowCount;
      if (remaining > 0) {
        els.loadMoreWrap.hidden = false;
        els.loadMoreBtn.textContent = `Show more (${remaining} remaining)`;
      } else {
        els.loadMoreWrap.hidden = true;
      }

      if (firstNewHeading) {
        firstNewHeading.focus();
      }
    }

    function formatActiveFilterSummary(stateVal, statusVal) {
      const parts = [];
      if (stateVal) parts.push(stateVal);
      if (statusVal) parts.push(statusVal);
      return parts.join(" · ");
    }

    function runSearchAndRender(resetPagination = true, options = {}) {
      const announceImmediate = Boolean(options.announceImmediate);
      const appendFromIndex = typeof options.appendFromIndex === "number" ? options.appendFromIndex : null;
      const skipAnnouncement = Boolean(options.skipAnnouncement);
      const showAutocomplete = Boolean(options.showAutocomplete);

      if (resetPagination) {
        appState.visibleLimit = RESULTS_PAGE_SIZE;
      }

      const rawQuery = els.searchInput.value;
      const stateVal = els.stateFilter.value;
      const statusVal = els.statusFilter.value;
      const sortVal = els.sortSelect.value;
      const hasFilters = Boolean(stateVal || statusVal);

      updateInputControls();

      const { query, results, statusCounts, totalWithoutFilters } = searchCompanies(
        appState.companies,
        rawQuery,
        { state: stateVal, status: statusVal, sort: sortVal }
      );

      appState.lastResults = results;
      appState.lastQuery = query;
      updateStatusChips(statusCounts, statusVal);

      if (showAutocomplete) {
        renderAutocomplete(results, query);
      } else {
        closeAutocomplete();
      }

      if (query.wasTruncated) {
        els.inputNotice.textContent = `Your search is very long (${query.raw.length} characters). Showing results using the first ${MAX_QUERY_LENGTH} characters.`;
        els.inputNotice.hidden = false;
      } else {
        els.inputNotice.hidden = true;
      }

      // Case 1: Empty search box AND no active filters -> starter screen
      if (!query.raw && !hasFilters) {
        els.startState.hidden = false;
        els.noResultsState.hidden = true;
        els.resultsSection.hidden = true;
        els.resultsToolbar.hidden = true;
        if (!skipAnnouncement) {
          announceStatus("Search cleared. Showing starter examples.", announceImmediate);
        }
        return;
      }

      // Case 2: Zero results
      if (results.length === 0) {
        els.startState.hidden = true;
        els.resultsSection.hidden = true;
        els.resultsToolbar.hidden = false;
        els.resultsCount.textContent = "0 results";
        els.rankingLegend.hidden = true;
        els.noResultsState.hidden = false;

        const displayQuery =
          query.raw.length > 60 ? `${query.raw.slice(0, 60)}…` : query.raw;

        els.noResultsMessage.textContent = "";
        if (!query.hasSearchableChars) {
          if (query.hasNonLatinText) {
            els.noResultsMessage.appendChild(document.createTextNode('No matches found for "'));
            const strong = document.createElement("strong");
            strong.textContent = displayQuery;
            els.noResultsMessage.appendChild(strong);
            els.noResultsMessage.appendChild(
              document.createTextNode('" — this sample dataset uses English (Latin) company names.')
            );
          } else {
            els.noResultsMessage.textContent =
              "Please enter at least one English letter or number to search.";
          }
        } else if (hasFilters) {
          els.noResultsMessage.appendChild(document.createTextNode('No companies match "'));
          const strong = document.createElement("strong");
          strong.textContent = displayQuery;
          els.noResultsMessage.appendChild(strong);
          els.noResultsMessage.appendChild(
            document.createTextNode(`" with the selected filters (${formatActiveFilterSummary(stateVal, statusVal)}).`)
          );
        } else {
          els.noResultsMessage.appendChild(document.createTextNode('We couldn’t find any company matching "'));
          const strong = document.createElement("strong");
          strong.textContent = displayQuery;
          els.noResultsMessage.appendChild(strong);
          els.noResultsMessage.appendChild(document.createTextNode('".'));
        }

        if (hasFilters && totalWithoutFilters > 0) {
          els.filterRelaxBox.hidden = false;
          const noun = totalWithoutFilters === 1 ? "company matches" : "companies match";
          els.filterRelaxText.textContent = `${totalWithoutFilters} ${noun} this search when State and Status filters are cleared.`;
        } else {
          els.filterRelaxBox.hidden = true;
        }

        const suggestions = getDidYouMeanSuggestions(appState.companies, query.safeInput, 5);
        els.didYouMeanList.textContent = "";
        if (suggestions.length > 0) {
          els.didYouMeanWrap.hidden = false;
          suggestions.forEach((suggestion) => {
            const btn = document.createElement("button");
            btn.type = "button";
            btn.className = "dym-chip";
            btn.textContent = suggestion;
            btn.addEventListener("click", () => {
              els.searchInput.value = suggestion;
              saveRecentSearch(suggestion);
              runSearchAndRender(true, { announceImmediate: true, showAutocomplete: false });
              els.searchInput.focus();
            });
            els.didYouMeanList.appendChild(btn);
          });
        } else {
          els.didYouMeanWrap.hidden = true;
        }

        if (!skipAnnouncement) {
          const extra =
            hasFilters && totalWithoutFilters > 0
              ? ` ${totalWithoutFilters} match without filters.`
              : suggestions.length > 0
              ? ` ${suggestions.length} suggestions available.`
              : "";
          announceStatus(`0 results.${extra}`, announceImmediate);
        }
        return;
      }

      // Case 3: Render matching results
      els.startState.hidden = true;
      els.noResultsState.hidden = true;
      els.resultsSection.hidden = false;
      els.resultsToolbar.hidden = false;

      if (sortVal !== "best") {
        els.rankingLegend.hidden = false;
        els.rankingLegend.textContent = SORT_LABELS[sortVal] || "";
      } else if (query.raw && query.isShortQuery) {
        els.rankingLegend.hidden = false;
        els.rankingLegend.textContent = "Short query: starts-with matches only";
      } else if (query.raw) {
        els.rankingLegend.hidden = false;
        els.rankingLegend.textContent = "Ranked: Exact > Starts with > Contains > Similar spelling";
      } else {
        els.rankingLegend.hidden = true;
      }

      const showingCount = Math.min(results.length, appState.visibleLimit);
      const countNoun = results.length === 1 ? "company" : "companies";

      els.resultsCount.textContent = "";
      if (results.length > showingCount) {
        els.resultsCount.appendChild(document.createTextNode("Showing "));
        const s1 = document.createElement("strong");
        s1.textContent = String(showingCount);
        els.resultsCount.appendChild(s1);
        els.resultsCount.appendChild(document.createTextNode(" of "));
      }
      const strongTotal = document.createElement("strong");
      strongTotal.textContent = String(results.length);
      els.resultsCount.appendChild(strongTotal);
      els.resultsCount.appendChild(document.createTextNode(` ${countNoun}`));

      const filterSummary = hasFilters ? formatActiveFilterSummary(stateVal, statusVal) : "";
      if (filterSummary) {
        els.resultsCount.appendChild(document.createTextNode(` · ${filterSummary}`));
      }

      renderResultsList(appendFromIndex);

      if (!skipAnnouncement) {
        const spokenCount =
          results.length > showingCount
            ? `Showing ${showingCount} of ${results.length} ${countNoun}`
            : `${results.length} ${countNoun} found`;
        const spokenFilter = filterSummary ? `, filtered by ${filterSummary}` : "";
        announceStatus(`${spokenCount}${spokenFilter}.`, announceImmediate);
      }
    }

    function scheduleSearch() {
      clearTimeout(appState.debounceTimer);
      appState.debounceTimer = setTimeout(() => {
        runSearchAndRender(true, { announceImmediate: false, showAutocomplete: true });
      }, DEBOUNCE_MS);
    }

    function bindEvents() {
      els.searchForm.addEventListener("submit", (event) => {
        event.preventDefault();
        if (appState.acOpen && appState.acIndex >= 0 && appState.acItems[appState.acIndex]) {
          pickAutocompleteItem(appState.acItems[appState.acIndex]);
          return;
        }
        closeAutocomplete();
        saveRecentSearch(els.searchInput.value);
        clearTimeout(appState.debounceTimer);
        runSearchAndRender(true, { announceImmediate: true, showAutocomplete: false });
      });

      els.searchInput.addEventListener("input", () => {
        updateInputControls();
        scheduleSearch();
      });

      // Arrow keys navigate autocomplete; Enter picks highlighted option
      els.searchInput.addEventListener("keydown", (event) => {
        if (!appState.acOpen || !appState.acItems.length) return;
        if (event.key === "ArrowDown") {
          event.preventDefault();
          appState.acIndex = (appState.acIndex + 1) % appState.acItems.length;
          updateAutocompleteSelection();
        } else if (event.key === "ArrowUp") {
          event.preventDefault();
          appState.acIndex =
            appState.acIndex <= 0 ? appState.acItems.length - 1 : appState.acIndex - 1;
          updateAutocompleteSelection();
        }
      });

      els.searchInput.addEventListener("blur", () => {
        // Delay slightly so option click registers cleanly
        setTimeout(() => closeAutocomplete(), 120);
      });

      els.clearSearchBtn.addEventListener("click", () => {
        els.searchInput.value = "";
        closeAutocomplete();
        clearTimeout(appState.debounceTimer);
        runSearchAndRender(true, { announceImmediate: true, showAutocomplete: false });
        els.searchInput.focus();
      });

      els.clearRecentBtn.addEventListener("click", () => {
        appState.recentSearches = [];
        safeStorageRemove(RECENT_STORAGE_KEY);
        renderRecentSearches();
        els.searchInput.focus();
      });

      // Quick status chips synced with Status dropdown
      els.statusChips.forEach((chip) => {
        chip.addEventListener("click", () => {
          els.statusFilter.value = chip.getAttribute("data-status") || "";
          runSearchAndRender(true, { announceImmediate: true, showAutocomplete: false });
        });
      });

      els.stateFilter.addEventListener("change", () =>
        runSearchAndRender(true, { announceImmediate: true, showAutocomplete: false })
      );
      els.statusFilter.addEventListener("change", () =>
        runSearchAndRender(true, { announceImmediate: true, showAutocomplete: false })
      );
      els.sortSelect.addEventListener("change", () =>
        runSearchAndRender(true, { announceImmediate: true, showAutocomplete: false })
      );

      els.resetFiltersBtn.addEventListener("click", () => {
        els.searchInput.value = "";
        els.stateFilter.value = "";
        els.statusFilter.value = "";
        els.sortSelect.value = "best";
        closeAutocomplete();
        clearTimeout(appState.debounceTimer);
        runSearchAndRender(true, { announceImmediate: true, showAutocomplete: false });
        els.searchInput.focus();
      });

      els.relaxFiltersBtn.addEventListener("click", () => {
        els.stateFilter.value = "";
        els.statusFilter.value = "";
        runSearchAndRender(true, { announceImmediate: true, showAutocomplete: false });
        els.searchInput.focus();
      });

      els.loadMoreBtn.addEventListener("click", () => {
        const previousShown = Math.min(appState.lastResults.length, appState.visibleLimit);
        appState.visibleLimit += RESULTS_PAGE_SIZE;
        runSearchAndRender(false, {
          announceImmediate: true,
          appendFromIndex: previousShown,
          showAutocomplete: false,
        });
      });

      document.querySelectorAll(".example-chip").forEach((chip) => {
        chip.addEventListener("click", () => {
          const sampleQuery = chip.getAttribute("data-query") || "";
          els.searchInput.value = sampleQuery;
          els.stateFilter.value = "";
          els.statusFilter.value = "";
          saveRecentSearch(sampleQuery);
          clearTimeout(appState.debounceTimer);
          runSearchAndRender(true, { announceImmediate: true, showAutocomplete: false });
          els.searchInput.focus();
        });
      });

      // Click outside combobox closes autocomplete
      document.addEventListener("click", (event) => {
        if (appState.acOpen && !els.searchCombobox.contains(event.target)) {
          closeAutocomplete();
        }
      });

      // Modal close events
      els.modalCloseBtn.addEventListener("click", () => closeDetailModal(true));
      els.modalBackdrop.addEventListener("click", (event) => {
        if (event.target === els.modalBackdrop) {
          closeDetailModal(true);
        }
      });

      // Global keyboard shortcuts with slash-leak guard & layered Escape
      let suppressNextSlash = false;
      let suppressTimer = null;

      function clearSlashSuppression() {
        suppressNextSlash = false;
        clearTimeout(suppressTimer);
      }

      els.searchInput.addEventListener("keypress", (event) => {
        if (suppressNextSlash && event.key === "/") {
          event.preventDefault();
        }
      });

      els.searchInput.addEventListener("beforeinput", (event) => {
        if (suppressNextSlash && event.data === "/") {
          event.preventDefault();
          clearSlashSuppression();
        }
      });

      document.addEventListener("keydown", (event) => {
        if (event.isComposing) return;

        // Trap focus inside modal when open
        if (appState.modalOpen) {
          if (event.key === "Escape") {
            event.preventDefault();
            event.stopPropagation();
            closeDetailModal(true);
            return;
          }
          trapModalFocus(event);
          return;
        }

        const target = event.target;
        const tag = target && target.tagName ? target.tagName.toLowerCase() : "";
        const isTyping =
          tag === "input" ||
          tag === "textarea" ||
          tag === "select" ||
          Boolean(target && target.isContentEditable);

        if (event.key === "/" && !isTyping && !event.ctrlKey && !event.metaKey && !event.altKey) {
          event.preventDefault();
          suppressNextSlash = true;
          clearTimeout(suppressTimer);
          suppressTimer = setTimeout(clearSlashSuppression, 50);
          els.searchInput.focus();
          els.searchInput.select();
          return;
        }

        if (suppressNextSlash) {
          clearSlashSuppression();
        }

        if (event.key === "Escape") {
          // Layered Esc: 1) close autocomplete first, 2) clear query only (keeps filters)
          if (appState.acOpen) {
            event.preventDefault();
            event.stopPropagation();
            closeAutocomplete();
            return;
          }
          if (target === els.searchInput) {
            event.stopPropagation();
            if (els.searchInput.value) {
              event.preventDefault();
              els.searchInput.value = "";
              clearTimeout(appState.debounceTimer);
              runSearchAndRender(true, { announceImmediate: true, showAutocomplete: false });
              els.searchInput.focus();
            }
          }
        }
      }, true);
    }

    async function loadDataset() {
      try {
        if (window.location.protocol !== "file:") {
          const response = await fetch("./companies.csv", { cache: "no-cache" });
          if (response.ok) {
            const csvText = await response.text();
            const parsed = parseCsv(csvText);
            if (parsed.length > 0) {
              appState.dataSourceLabel = "CSV";
              return parsed;
            }
          }
        }
      } catch (_err) {}

      const fallbackParsed = parseCsv(EMBEDDED_CSV);
      appState.dataSourceLabel = "Offline fallback";
      return fallbackParsed;
    }

    async function bootstrap() {
      initTheme();
      bindEvents();
      renderRecentSearches();
      try {
        const companies = await loadDataset();
        if (!companies.length) {
          throw new Error("Parsed dataset contains 0 records.");
        }
        appState.companies = companies;
        updateHeroStats(companies);
        populateStateFilter(companies);
        runSearchAndRender(true, { skipAnnouncement: true, showAutocomplete: false });
      } catch (err) {
        els.startState.hidden = true;
        els.errorState.hidden = false;
        els.errorMessage.textContent = `Could not load company directory (${err.message}).`;
      }
    }

    bootstrap();
  }

  /* ------------------------------------------------------------------------
   * 10. Embedded CSV Fallback (byte-identical copy of companies.csv)
   * ------------------------------------------------------------------------ */

  const EMBEDDED_CSV = "company_number,name,old_name,state,incorporated,status,paid_up_capital_inr\nU63241UP2023PTC100000,Chandika Textiles Private Limited,,Uttar Pradesh,2023-07-22,Strike Off,14200000\nU26441RJ1988PLC100137,Bluepeak Infra India Limited,,Rajasthan,1988-03-18,Active,1500000\nU63583TN2003PTC100274,Kaveriya Trading India Private Limited,,Tamil Nadu,2003-11-25,Strike Off,10200000\nU91543WB1991PTC100411,Quillon Agro India Private Limited,Everline Foods Pvt Ltd,West Bengal,1991-10-04,Active,47400000\nU77625KA1992PTC100548,Parvatiya Trading Private Limited,,Karnataka,1992-08-08,Active,46700000\nU16488TG1997PTC100685,Manthan Logistics Private Limited,Harbourly Electricals Private Limited,Telangana,1997-10-23,Active,42900000\nU17981RJ2009PTC100822,Sahyadriya Healthcare Private Limited,,Rajasthan,2009-04-28,Amalgamated,34000000\nU20696TG2013PTC100959,Sahyadriya Logistics India Private Limited,,Telangana,2013-04-03,Strike Off,41500000\nU15116WB1993PTC101096,Bluepeak Trading Private Limited,,West Bengal,1993-10-15,Amalgamated,8300000\nU61825MH1991PTC101233,Bluepeak Chemicals Private Limited,,Maharashtra,1991-09-28,Active,38800000\nU34950MH2019PTC101370,Kaveriya Trading Private Limited,,Maharashtra,2019-05-11,Strike Off,8500000\nU33447KL1989PTC101507,Bluepeak Software India Private Limited,,Kerala,1989-04-20,Active,44600000\nU43191KA2020PTC101644,Zephyrus Logistics Private Limited,,Karnataka,2020-02-09,Strike Off,14600000\nU39395MH1999PTC101781,Chandika Textiles India Private Limited,,Maharashtra,1999-12-16,Active,10700000\nU87474KA2021PLC101918,Manthan Steels India Limited,,Karnataka,2021-12-24,Under Liquidation,33700000\nU80156RJ2000PTC102055,Yashodeep Agro Private Limited,,Rajasthan,2000-10-02,Active,4900000\nU55876TG1990PTC102192,Kaveriya Chemicals Private Limited,,Telangana,1990-05-19,Amalgamated,12500000\nU95885KL2008PTC102329,Yashodeep Chemicals Private Limited,,Kerala,2008-12-21,Amalgamated,42300000\nU85618WB2013PLC102466,Nilgirica Foods Limited,,West Bengal,2013-08-01,Amalgamated,35700000\nU53217MH1991PTC102603,Harbourly Agro India Private Limited,,Maharashtra,1991-02-26,Active,11400000\nU86586MH2014PLC102740,Vasundhra Packaging Limited,Udayan Healthcare Limited,Maharashtra,2014-05-09,Under Liquidation,19400000\nU98362GJ2011PTC102877,Zephyrus Electricals Private Limited,,Gujarat,2011-11-11,Active,47000000\nU53131KA2023PTC103014,Falconry Healthcare India Private Limited,,Karnataka,2023-02-20,Active,29300000\nU34882MH2008PTC103151,Harbourly Software India Private Limited,,Maharashtra,2008-01-09,Active,33500000\nU29657RJ2015PTC103288,Everline Electricals India Private Limited,,Rajasthan,2015-10-24,Under Liquidation,44200000\nU21546KA2008PLC103425,Westbrooke Steels Limited,,Karnataka,2008-10-10,Amalgamated,1700000\nU75355DL2019PLC103562,Girnar Infra (India) Limited,,Delhi,2019-04-01,Active,34200000\nU99973WB1988PLC103699,Rangoliya Trading Limited,Udayan Electricals Limited,West Bengal,1988-10-25,Under Liquidation,19600000\nU45965TN1987PTC103836,Rangoliya Healthcare Private Limited,,Tamil Nadu,1987-02-27,Active,45600000\nU64631GJ2023PTC103973,Rangoliya Steels India Private Limited,,Gujarat,2023-03-07,Amalgamated,22800000\nU41667KA1994PTC104110,Manthan Logistics Private Limited,,Karnataka,1994-04-25,Active,600000\nU78103KL2005PLC104247,Tarangini Chemicals Limited,,Kerala,2005-07-06,Active,41800000\nU42279DL2015PLC104384,Udayan Healthcare Limited,,Delhi,2015-01-12,Active,27200000\nU64183RJ1994PLC104521,Udayan Infra Limited,,Rajasthan,1994-04-05,Active,7800000\nU62755UP2012PTC104658,Kaveriya Foods Private Limited,,Uttar Pradesh,2012-09-16,Active,15000000\nU77214RJ2016PTC104795,Sahyadriya Foods Private Limited,,Rajasthan,2016-11-23,Active,11200000\nU43490MH1995PTC104932,Falconry Software Private Limited,,Maharashtra,1995-07-21,Active,14600000\nU37014TN1989PTC105069,Vasundhra Steels India Private Limited,,Tamil Nadu,1989-04-06,Active,37800000\nU33655GJ1999PTC105206,Lotusfield Textiles India Private Limited,,Gujarat,1999-06-18,Active,39700000\nU16099UP1985PTC105343,Sahyadriya Trading Private Limited,,Uttar Pradesh,1985-11-24,Active,17800000\nU19841WB2015PTC105480,Devgiri Packaging India Private Limited,,West Bengal,2015-07-27,Active,38200000\nU53599GJ2003PTC105617,Devgiri Chemicals Private Limited,,Gujarat,2003-04-02,Amalgamated,3500000\nU24696KA2011PTC105754,Zephyrus Healthcare India Private Limited,,Karnataka,2011-06-24,Amalgamated,19600000\nU41292RJ1989PTC105891,Lotusfield Chemicals Private Limited,,Rajasthan,1989-12-27,Active,48100000\nU13715WB2013PLC106028,Nilgirica Textiles Limited,,West Bengal,2013-08-21,Under Liquidation,12000000\nU93910KA2020PTC106165,Kaveriya Foods Private Limited,,Karnataka,2020-09-28,Active,7600000\nU89691DL2001PTC106302,Indrayani Packaging (India) Private Limited,,Delhi,2001-11-06,Active,45500000\nU35223KL2024PLC106439,Orchidale Electricals India Limited,,Kerala,2024-02-21,Amalgamated,18400000\nU86288KA2010PTC106576,Rangoliya Textiles India Private Limited,,Karnataka,2010-02-13,Strike Off,4100000\nU94768MH1999PTC106713,Orchidale Trading (India) Private Limited,,Maharashtra,1999-10-08,Strike Off,21800000\nU74772KA2005PTC106850,Vasundhra Agro Private Limited,,Karnataka,2005-12-16,Active,18100000\nU32382KA2017PLC106987,Vasundhra Agro India Limited,,Karnataka,2017-01-26,Active,33000000\nU80811WB2021PLC107124,Indrayani Steels Limited,,West Bengal,2021-06-25,Active,15800000\nU84444MH1986PTC107261,Udayan Textiles Private Limited,,Maharashtra,1986-07-27,Strike Off,41400000\nU76948MH1992PTC107398,Indrayani Healthcare Private Limited,,Maharashtra,1992-03-08,Active,34200000\nU45844DL2005PTC107535,Quillon Textiles India Private Limited,,Delhi,2005-04-21,Under Liquidation,18200000\nU49858GJ1988PTC107672,Rangoliya Trading India Private Limited,,Gujarat,1988-05-02,Strike Off,31500000\nU72573WB2013PTC107809,Bluepeak Textiles India Private Limited,,West Bengal,2013-03-19,Active,40000000\nU42326GJ1987PTC107946,Parvatiya Trading Private Limited,,Gujarat,1987-11-17,Active,42600000\nU10977TN1991PTC108083,Manthan Trading Private Limited,,Tamil Nadu,1991-10-25,Active,26000000\nU38445UP2012PTC108220,Harbourly Steels India Private Limited,,Uttar Pradesh,2012-10-24,Amalgamated,15800000\nU50097TN2012PTC108357,Bluepeak Software Private Limited,,Tamil Nadu,2012-05-17,Amalgamated,16300000\nU78052DL2020PTC108494,Bluepeak Electricals Private Limited,,Delhi,2020-03-23,Active,18400000\nU62464DL2024PLC108631,Nilgirica Agro India Limited,,Delhi,2024-10-16,Strike Off,23200000\nU57420DL2017PLC108768,Nilgirica Healthcare India Limited,,Delhi,2017-08-19,Active,23500000\nU84305KL1999PLC108905,Aarohan Packaging India Limited,,Kerala,1999-08-08,Active,18500000\nU85803TG1991PTC109042,Nilgirica Packaging Private Limited,,Telangana,1991-05-18,Strike Off,39200000\nU68991MH2022PTC109179,Tarangini Infra Private Limited,,Maharashtra,2022-02-22,Active,4700000\nU49984TG2022PTC109316,Vasundhra Chemicals Private Limited,,Telangana,2022-04-24,Active,24200000\nU83705RJ2001PTC109453,Zephyrus Infra India Private Limited,,Rajasthan,2001-03-01,Amalgamated,15400000\nU76544GJ1992PTC109590,Tarangini Agro India Private Limited,,Gujarat,1992-06-16,Active,47900000\nU68945UP1997PTC109727,Devgiri Agro Private Limited,,Uttar Pradesh,1997-02-19,Active,12900000\nU93631MH2005PTC109864,Devgiri Textiles Private Limited,,Maharashtra,2005-01-17,Active,15100000\nU56357KL2023PTC110001,Udayan Electricals India Private Limited,,Kerala,2023-03-26,Active,33000000\nU45539WB2009PTC110138,Manthan Trading Private Limited,,West Bengal,2009-09-05,Strike Off,44400000\nU63757MH1997PTC110275,Zephyrus Chemicals Private Limited,,Maharashtra,1997-04-22,Active,27200000\nU52577TN2024PLC110412,Kaveriya Electricals Limited,,Tamil Nadu,2024-12-17,Active,48200000\nU91852TN2008PTC110549,Sahyadriya Trading India Private Limited,,Tamil Nadu,2008-09-26,Active,16200000\nU25393KL2019PTC110686,Indrayani Chemicals India Private Limited,,Kerala,2019-08-28,Active,49000000\nU41446RJ1996PTC110823,Bluepeak Electricals Private Limited,,Rajasthan,1996-11-06,Amalgamated,32900000\nU82246UP1986PTC110960,Chandika Infra Private Limited,Vasundhra Trading Private Limited,Uttar Pradesh,1986-11-10,Amalgamated,35400000\nU33639UP1993PTC111097,Aarohan Steels Private Limited,Parvatiya Logistics Pvt Ltd,Uttar Pradesh,1993-11-02,Active,31800000\nU29020RJ1998PTC111234,Sahyadriya Healthcare Private Limited,,Rajasthan,1998-09-09,Under Liquidation,45900000\nU67470KL2012PTC111371,Girnar Infra Private Limited,,Kerala,2012-06-22,Active,29800000\nU99971RJ1991PLC111508,Udayan Packaging Limited,,Rajasthan,1991-08-16,Under Liquidation,47600000\nU72092WB2015PTC111645,Parvatiya Agro Private Limited,,West Bengal,2015-07-04,Amalgamated,29600000\nU57887TG1997PTC111782,Udayan Textiles India Private Limited,,Telangana,1997-03-01,Active,36500000\nU71593WB2006PTC111919,Harbourly Foods Private Limited,,West Bengal,2006-12-07,Active,1800000\nU45582DL2000PTC112056,Orchidale Textiles Private Limited,,Delhi,2000-12-23,Strike Off,24900000\nU18201KL2015PLC112193,Quillon Trading Limited,,Kerala,2015-10-06,Active,7800000\nU79530TN2001PTC112330,Chandika Agro Private Limited,Parvatiya Agro Pvt Ltd,Tamil Nadu,2001-01-01,Active,17700000\nU70611TG2018PTC112467,Jaldhara Logistics Private Limited,,Telangana,2018-04-19,Active,38100000\nU97677WB2009PTC112604,Quillon Healthcare Private Limited,,West Bengal,2009-10-22,Active,20600000\nU48857TN2005PTC112741,Vasundhra Chemicals Private Limited,,Tamil Nadu,2005-09-16,Active,45100000\nU43645GJ2005PLC112878,Yashodeep Agro India Limited,,Gujarat,2005-10-10,Active,31200000\nU73449RJ2021PTC113015,Chandika Electricals Private Limited,,Rajasthan,2021-11-18,Amalgamated,27600000\nU74676WB2022PTC113152,Aarohan Chemicals India Private Limited,,West Bengal,2022-11-05,Active,1400000\nU14745KA2000PTC113289,Vasundhra Electricals India Private Limited,,Karnataka,2000-09-12,Amalgamated,43600000\nU21321UP1986PTC113426,Lotusfield Trading Private Limited,,Uttar Pradesh,1986-04-24,Active,22700000\nU63084KA1992PTC113563,Devgiri Textiles Private Limited,,Karnataka,1992-04-24,Active,28800000\nU10581WB2014PLC113700,Westbrooke Trading Limited,,West Bengal,2014-12-21,Active,39100000\nU44247WB2021PTC113837,Lotusfield Trading Private Limited,,West Bengal,2021-06-20,Active,28300000\nU67404TN1997PTC113974,Manthan Infra Private Limited,,Tamil Nadu,1997-11-15,Active,19700000\nU45760DL1987PTC114111,Yashodeep Packaging Private Limited,,Delhi,1987-05-11,Active,16600000\nU42967DL2009PTC114248,Kaveriya Infra India Private Limited,,Delhi,2009-10-13,Active,31700000\nU42723KL2017PTC114385,Westbrooke Foods Private Limited,Vasundhra Healthcare Private Limited,Kerala,2017-03-23,Active,16500000\nU79184TG2002PLC114522,Parvatiya Healthcare Limited,,Telangana,2002-07-26,Under Liquidation,46000000\nU35672MH2006PTC114659,Harbourly Electricals India Private Limited,,Maharashtra,2006-08-01,Active,16200000\nU23118KA1990PLC114796,Harbourly Trading Limited,,Karnataka,1990-03-17,Active,8200000\nU42594TN2009PTC114933,Everline Healthcare Private Limited,Manthan Steels Pvt Ltd,Tamil Nadu,2009-03-25,Amalgamated,48100000\nU51154UP1988PLC115070,Orchidale Chemicals Limited,,Uttar Pradesh,1988-08-23,Active,12500000\nU95186RJ1992PTC115207,Tarangini Foods Private Limited,Lotusfield Healthcare Pvt Ltd,Rajasthan,1992-11-03,Active,7300000\nU47588MH2011PTC115344,Westbrooke Electricals India Private Limited,,Maharashtra,2011-12-02,Active,39700000\nU98412WB1992PTC115481,Parvatiya Steels Private Limited,,West Bengal,1992-04-23,Active,33100000\nU38706TN2009PLC115618,Zephyrus Electricals Limited,,Tamil Nadu,2009-01-01,Strike Off,10300000\nU36166RJ1988PTC115755,Jaldhara Infra (India) Private Limited,,Rajasthan,1988-11-11,Under Liquidation,2500000\nU97647KA2016PTC115892,Quillon Healthcare Private Limited,,Karnataka,2016-05-07,Strike Off,1100000\nU42433UP1990PTC116029,Orchidale Foods Private Limited,Devgiri Software Pvt Ltd,Uttar Pradesh,1990-05-09,Under Liquidation,8400000\nU97378DL2011PLC116166,Parvatiya Infra Limited,,Delhi,2011-07-10,Active,16000000\nU52469TN2007PTC116303,Devgiri Chemicals Private Limited,Udayan Chemicals Pvt Ltd,Tamil Nadu,2007-07-28,Active,24000000\nU37930UP2024PTC116440,Orchidale Software Private Limited,,Uttar Pradesh,2024-11-20,Active,10600000\nU69598RJ2010PLC116577,Parvatiya Infra Limited,Lotusfield Packaging Limited,Rajasthan,2010-09-13,Active,19000000\nU11129GJ2002PTC116714,Orchidale Textiles Private Limited,,Gujarat,2002-12-19,Active,29300000\nU47294WB2019PTC116851,Vasundhra Foods India Private Limited,,West Bengal,2019-02-25,Under Liquidation,38900000\nU99924WB1995PTC116988,Devgiri Infra Private Limited,Rangoliya Chemicals Pvt Ltd,West Bengal,1995-06-04,Active,37500000\nU50278KA2022PLC117125,Girnar Chemicals Limited,,Karnataka,2022-03-01,Active,28000000\nU29988TG1989PTC117262,Girnar Healthcare Private Limited,Tarangini Healthcare Pvt Ltd,Telangana,1989-05-06,Active,43700000\nU14443RJ2010PLC117399,Falconry Chemicals Limited,,Rajasthan,2010-07-10,Active,15500000\nU69439KL2013PTC117536,Vasundhra Healthcare Private Limited,,Kerala,2013-07-28,Under Liquidation,20200000\nU98838TN2007PTC117673,Manthan Agro Private Limited,,Tamil Nadu,2007-02-06,Amalgamated,14400000\nU85502WB1985PTC117810,Parvatiya Textiles Private Limited,,West Bengal,1985-07-04,Active,12200000\nU94447TG1988PTC117947,Everline Infra (India) Private Limited,,Telangana,1988-02-10,Active,46800000\nU70670WB2013PTC118084,Quillon Textiles Private Limited,,West Bengal,2013-08-02,Active,38700000\nU62601MH2000PLC118221,Devgiri Textiles India Limited,,Maharashtra,2000-04-26,Active,26800000\nU91605KA2002PTC118358,Devgiri Logistics India Private Limited,,Karnataka,2002-10-20,Active,4400000\nU38150KA2014PTC118495,Harbourly Steels Private Limited,,Karnataka,2014-12-10,Amalgamated,24800000\nU37990DL2004PTC118632,Lotusfield Textiles Private Limited,,Delhi,2004-11-15,Amalgamated,33600000\nU47141KL1986PTC118769,Zephyrus Trading Private Limited,,Kerala,1986-09-20,Strike Off,44200000\nU48159TN2008PTC118906,Westbrooke Steels Private Limited,,Tamil Nadu,2008-05-25,Under Liquidation,41100000\nU26690KA2015PTC119043,Manthan Software India Private Limited,,Karnataka,2015-06-21,Active,26300000\nU71546RJ2001PTC119180,Harbourly Steels Private Limited,,Rajasthan,2001-03-08,Amalgamated,7800000\nU49748UP2014PTC119317,Girnar Steels India Private Limited,Vasundhra Textiles Private Limited,Uttar Pradesh,2014-08-19,Strike Off,40100000\nU92234UP1995PLC119454,Harbourly Healthcare India Limited,,Uttar Pradesh,1995-07-26,Active,28000000\nU48518UP2016PTC119591,Manthan Foods India Private Limited,,Uttar Pradesh,2016-01-22,Active,700000\nU36884MH2011PTC119728,Nilgirica Agro Private Limited,,Maharashtra,2011-03-10,Under Liquidation,39000000\nU55338UP1985PTC119865,Udayan Electricals Private Limited,,Uttar Pradesh,1985-03-01,Active,27600000\nU86183KA1989PTC120002,Falconry Healthcare India Private Limited,,Karnataka,1989-12-20,Active,8000000\nU63994GJ2001PTC120139,Tarangini Chemicals (India) Private Limited,,Gujarat,2001-07-15,Active,31200000\nU41329DL1998PTC120276,Tarangini Electricals Private Limited,,Delhi,1998-09-05,Active,29300000\nU98966KA1996PLC120413,Yashodeep Chemicals Limited,Parvatiya Healthcare Limited,Karnataka,1996-02-01,Strike Off,35000000\nU51131TN2014PTC120550,Devgiri Infra India Private Limited,,Tamil Nadu,2014-05-09,Under Liquidation,37800000\nU34244WB2018PTC120687,Zephyrus Packaging India Private Limited,,West Bengal,2018-10-07,Active,26800000\nU33420WB1989PTC120824,Westbrooke Textiles Private Limited,,West Bengal,1989-12-26,Active,6200000\nU73577KL2009PTC120961,Tarangini Chemicals (India) Private Limited,,Kerala,2009-04-28,Active,19800000\nU42261UP1988PTC121098,Everline Logistics Private Limited,,Uttar Pradesh,1988-09-18,Strike Off,9300000\nU42415TG2017PTC121235,Westbrooke Packaging Private Limited,,Telangana,2017-05-03,Strike Off,28600000\nU69098MH2014PTC121372,Rangoliya Chemicals Private Limited,,Maharashtra,2014-10-01,Active,19700000\nU22407TN1988PTC121509,Devgiri Logistics Private Limited,,Tamil Nadu,1988-09-04,Strike Off,34900000\nU15596KL1997PTC121646,Orchidale Infra Private Limited,,Kerala,1997-06-08,Active,20300000\nU53661WB1995PLC121783,Harbourly Electricals India Limited,,West Bengal,1995-11-01,Active,3900000\nU42897KA2013PTC121920,Falconry Logistics Private Limited,,Karnataka,2013-08-28,Active,24200000\nU70324KL1998PTC122057,Manthan Infra Private Limited,Quillon Trading Pvt Ltd,Kerala,1998-12-12,Active,27200000\nU86838GJ2023PLC122194,Kaveriya Foods Limited,,Gujarat,2023-11-07,Under Liquidation,14600000\nU97758MH2006PTC122331,Devgiri Chemicals Private Limited,,Maharashtra,2006-09-27,Amalgamated,34400000\nU89543RJ2020PTC122468,Nilgirica Electricals Private Limited,Nilgirica Foods Private Limited,Rajasthan,2020-08-13,Active,42900000\nU58154GJ2000PTC122605,Lotusfield Electricals Private Limited,,Gujarat,2000-09-27,Under Liquidation,6900000\nU37376DL1997PTC122742,Parvatiya Healthcare Private Limited,,Delhi,1997-11-28,Under Liquidation,17200000\nU82332DL2012PLC122879,Yashodeep Infra India Limited,,Delhi,2012-01-23,Active,1600000\nU51297DL1992PTC123016,Manthan Software India Private Limited,,Delhi,1992-05-17,Active,38600000\nU58233WB1995PTC123153,Yashodeep Agro India Private Limited,Rangoliya Packaging Private Limited,West Bengal,1995-08-23,Strike Off,23900000\nU79644KL2024PLC123290,Tarangini Foods Limited,,Kerala,2024-11-15,Strike Off,48700000\nU63509RJ2008PTC123427,Aarohan Infra India Private Limited,,Rajasthan,2008-06-17,Strike Off,30000000\nU66670GJ2020PTC123564,Jaldhara Infra India Private Limited,,Gujarat,2020-06-02,Strike Off,3400000\nU37212GJ2018PTC123701,Vasundhra Infra (India) Private Limited,,Gujarat,2018-06-27,Strike Off,15900000\nU61216RJ2020PTC123838,Udayan Packaging Private Limited,,Rajasthan,2020-10-27,Active,6800000\nU33306WB1994PTC123975,Jaldhara Foods India Private Limited,,West Bengal,1994-06-07,Amalgamated,26300000\nU26090DL2003PTC124112,Aarohan Foods Private Limited,,Delhi,2003-08-10,Under Liquidation,5000000\nU33442TG2006PLC124249,Falconry Steels Limited,,Telangana,2006-05-24,Strike Off,36500000\nU94287MH2006PTC124386,Orchidale Agro Private Limited,,Maharashtra,2006-12-07,Under Liquidation,2700000\nU29338KA2014PTC124523,Zephyrus Healthcare India Private Limited,,Karnataka,2014-09-15,Active,36000000\nU62177TG1996PTC124660,Aarohan Agro Private Limited,,Telangana,1996-08-06,Amalgamated,9400000\nU38073MH1994PTC124797,Lotusfield Software Private Limited,,Maharashtra,1994-09-20,Active,3000000\nU32504WB1995PTC124934,Parvatiya Infra Private Limited,,West Bengal,1995-08-24,Strike Off,38700000\nU84883GJ2013PLC125071,Aarohan Agro Limited,,Gujarat,2013-06-10,Strike Off,21400000\nU10324KL2021PTC125208,Vasundhra Software Private Limited,,Kerala,2021-10-14,Amalgamated,6000000\nU95995MH2011PTC125345,Lotusfield Textiles India Private Limited,,Maharashtra,2011-02-11,Under Liquidation,49200000\nU57268TN2013PTC125482,Nilgirica Infra Private Limited,,Tamil Nadu,2013-02-18,Active,30000000\nU87127GJ2011PTC125619,Indrayani Trading Private Limited,,Gujarat,2011-03-25,Under Liquidation,25400000\nU36240MH2012PTC125756,Manthan Logistics Private Limited,,Maharashtra,2012-01-07,Amalgamated,12900000\nU48034WB2011PTC125893,Harbourly Chemicals India Private Limited,,West Bengal,2011-10-10,Active,29400000\nU18346GJ2013PTC126030,Nilgirica Agro India Private Limited,Jaldhara Healthcare Private Limited,Gujarat,2013-03-07,Amalgamated,34600000\nU66016DL1992PTC126167,Tarangini Textiles Private Limited,,Delhi,1992-09-01,Active,19800000\nU84112MH2011PTC126304,Everline Software India Private Limited,,Maharashtra,2011-11-04,Active,12600000\nU26831RJ2022PTC126441,Bluepeak Software India Private Limited,,Rajasthan,2022-04-19,Strike Off,3400000\nU90022DL2017PTC126578,Lotusfield Healthcare Private Limited,,Delhi,2017-12-07,Strike Off,39200000\nU20269DL1985PTC126715,Yashodeep Agro Private Limited,,Delhi,1985-12-15,Active,46700000\nU26088TG2021PTC126852,Bluepeak Healthcare Private Limited,Everline Steels Private Limited,Telangana,2021-01-07,Active,15800000\nU80135RJ2020PTC126989,Sahyadriya Trading Private Limited,,Rajasthan,2020-09-17,Amalgamated,17800000\nU23730KA2011PTC127126,Devgiri Healthcare India Private Limited,,Karnataka,2011-02-04,Strike Off,13900000\nU99784MH2000PTC127263,Yashodeep Chemicals India Private Limited,,Maharashtra,2000-01-25,Under Liquidation,33600000\nU62781DL1993PTC127400,Rangoliya Logistics Private Limited,,Delhi,1993-10-02,Active,37400000\nU88242GJ1997PTC127537,Yashodeep Packaging Private Limited,,Gujarat,1997-10-19,Active,22800000\nU50539TG2009PTC127674,Rangoliya Healthcare India Private Limited,,Telangana,2009-04-20,Under Liquidation,4500000\nU96072WB1993PTC127811,Westbrooke Infra Private Limited,,West Bengal,1993-05-13,Active,45000000\nU24017WB2005PTC127948,Jaldhara Trading Private Limited,Indrayani Healthcare Private Limited,West Bengal,2005-06-16,Active,33700000\nU24501GJ2001PTC128085,Parvatiya Foods India Private Limited,,Gujarat,2001-11-26,Active,40500000\nU49277UP1986PTC128222,Sahyadriya Infra India Private Limited,,Uttar Pradesh,1986-07-23,Active,19700000\nU90388TN1995PTC128359,Indrayani Agro Private Limited,,Tamil Nadu,1995-07-19,Active,38600000\nU97771WB2000PTC128496,Bluepeak Trading Private Limited,,West Bengal,2000-01-10,Under Liquidation,12200000\nU15982MH2003PTC128633,Devgiri Trading Private Limited,,Maharashtra,2003-04-15,Under Liquidation,21200000\nU23979UP2017PTC128770,Indrayani Healthcare India Private Limited,,Uttar Pradesh,2017-03-11,Amalgamated,27200000\nU69587KA1997PTC128907,Girnar Chemicals India Private Limited,,Karnataka,1997-12-15,Active,37700000\nU97471DL1989PTC129044,Kaveriya Packaging India Private Limited,,Delhi,1989-02-20,Under Liquidation,26200000\nU93599UP2012PTC129181,Orchidale Electricals Private Limited,,Uttar Pradesh,2012-04-19,Strike Off,19500000\nU19826UP2022PTC129318,Aarohan Logistics Private Limited,Westbrooke Healthcare Private Limited,Uttar Pradesh,2022-07-18,Amalgamated,200000\nU17727GJ1991PTC129455,Indrayani Textiles Private Limited,,Gujarat,1991-04-12,Active,7400000\nU50182KA1985PTC129592,Kaveriya Trading Private Limited,,Karnataka,1985-04-04,Strike Off,14300000\nU73435TN2002PTC129729,Bluepeak Foods Private Limited,,Tamil Nadu,2002-03-11,Active,27400000\nU60537GJ1991PTC129866,Sahyadriya Packaging India Private Limited,,Gujarat,1991-01-04,Strike Off,37500000\nU35784DL2016PTC130003,Quillon Agro Private Limited,,Delhi,2016-06-15,Under Liquidation,20600000\nU94503KA2024PTC130140,Zephyrus Healthcare Private Limited,,Karnataka,2024-12-16,Active,41000000\nU56060KL2000PTC130277,Manthan Textiles India Private Limited,,Kerala,2000-01-02,Amalgamated,21100000\nU32060KA1993PTC130414,Parvatiya Trading Private Limited,,Karnataka,1993-05-17,Strike Off,4000000\nU11134TN2000PTC130551,Westbrooke Textiles Private Limited,Quillon Packaging Pvt Ltd,Tamil Nadu,2000-05-18,Active,21100000\nU26723RJ1993PLC130688,Indrayani Chemicals India Limited,,Rajasthan,1993-03-06,Amalgamated,29800000\nU29132KA2018PTC130825,Vasundhra Electricals India Private Limited,,Karnataka,2018-02-28,Active,48600000\nU13967KL2020PTC130962,Indrayani Electricals India Private Limited,,Kerala,2020-11-17,Active,13100000\nU71977RJ1991PTC131099,Indrayani Trading Private Limited,,Rajasthan,1991-03-12,Under Liquidation,15300000\nU42179MH2013PTC131236,Sahyadriya Steels Private Limited,,Maharashtra,2013-06-08,Strike Off,43800000\nU59778KL1992PTC131373,Udayan Chemicals Private Limited,,Kerala,1992-05-24,Amalgamated,49900000\nU59293TG2008PTC131510,Quillon Steels India Private Limited,,Telangana,2008-09-07,Active,29300000\nU92931MH1996PTC131647,Vasundhra Packaging Private Limited,,Maharashtra,1996-02-17,Active,18900000\nU87799RJ2020PLC131784,Girnar Steels Limited,,Rajasthan,2020-12-11,Strike Off,4900000\nU27176KA1989PTC131921,Girnar Textiles India Private Limited,,Karnataka,1989-08-20,Active,39300000\nU68183UP1994PTC132058,Jaldhara Healthcare Private Limited,Indrayani Trading Pvt Ltd,Uttar Pradesh,1994-07-07,Active,35600000\nU16838UP1988PTC132195,Quillon Infra Private Limited,,Uttar Pradesh,1988-12-17,Amalgamated,8300000\nU15437KA2015PLC132332,Everline Steels Limited,,Karnataka,2015-03-21,Under Liquidation,2900000\nU70026RJ2018PTC132469,Manthan Trading India Private Limited,,Rajasthan,2018-03-18,Active,28900000\nU30342KA2021PTC132606,Harbourly Chemicals India Private Limited,Jaldhara Software Private Limited,Karnataka,2021-04-08,Active,32400000\nU21607TG1997PTC132743,Parvatiya Packaging Private Limited,,Telangana,1997-10-23,Under Liquidation,47700000\nU14877WB2011PTC132880,Everline Electricals India Private Limited,,West Bengal,2011-02-05,Amalgamated,27500000\nU11172GJ2007PLC133017,Jaldhara Packaging India Limited,,Gujarat,2007-01-27,Active,3100000\nU93600GJ1999PTC133154,Devgiri Textiles Private Limited,,Gujarat,1999-04-25,Amalgamated,25500000\nU24354DL2019PTC133291,Vasundhra Chemicals Private Limited,,Delhi,2019-01-15,Active,41000000\nU15661DL1994PTC133428,Orchidale Infra Private Limited,,Delhi,1994-06-17,Strike Off,5300000\nU27749GJ2000PTC133565,Aarohan Software Private Limited,Udayan Agro Private Limited,Gujarat,2000-11-13,Strike Off,10900000\nU48354KA2018PTC133702,Lotusfield Packaging Private Limited,,Karnataka,2018-04-01,Active,6200000\nU51717DL2009PTC133839,Jaldhara Agro India Private Limited,,Delhi,2009-05-10,Active,29400000\nU86918MH2013PTC133976,Jaldhara Agro Private Limited,,Maharashtra,2013-05-11,Under Liquidation,27500000\nU17533GJ2012PLC134113,Yashodeep Packaging Limited,,Gujarat,2012-09-25,Active,12800000\nU94425RJ1996PTC134250,Jaldhara Infra Private Limited,,Rajasthan,1996-02-07,Under Liquidation,24700000\nU27588WB2018PTC134387,Kaveriya Chemicals Private Limited,,West Bengal,2018-09-04,Active,8900000\nU25695RJ1996PTC134524,Manthan Healthcare Private Limited,,Rajasthan,1996-12-19,Active,7400000\nU32248DL2004PLC134661,Devgiri Trading Limited,,Delhi,2004-06-24,Active,24100000\nU38652MH2013PTC134798,Parvatiya Textiles India Private Limited,,Maharashtra,2013-10-26,Strike Off,200000\nU77445KL2011PTC134935,Parvatiya Trading Private Limited,,Kerala,2011-10-19,Amalgamated,24300000\nU87942KA2007PLC135072,Harbourly Textiles India Limited,,Karnataka,2007-05-12,Active,5300000\nU12898WB2018PTC135209,Girnar Agro India Private Limited,,West Bengal,2018-09-02,Active,34100000\nU35128RJ1992PTC135346,Jaldhara Infra Private Limited,,Rajasthan,1992-11-05,Active,35400000\nU67246MH2007PTC135483,Aarohan Agro Private Limited,,Maharashtra,2007-06-20,Active,13900000\nU70639DL1991PTC135620,Kaveriya Chemicals India Private Limited,,Delhi,1991-06-21,Under Liquidation,19800000\nU90039GJ1989PTC135757,Kaveriya Software Private Limited,,Gujarat,1989-03-18,Amalgamated,23100000\nU17167UP2001PTC135894,Tarangini Packaging Private Limited,,Uttar Pradesh,2001-10-25,Amalgamated,1400000\nU58578KA1989PTC136031,Devgiri Software Private Limited,,Karnataka,1989-09-02,Under Liquidation,39300000\nU13933MH1991PLC136168,Harbourly Logistics Limited,,Maharashtra,1991-06-14,Amalgamated,2800000\nU27117GJ2000PLC136305,Everline Packaging India Limited,,Gujarat,2000-06-09,Active,48600000\nU64181TN2000PTC136442,Orchidale Agro Private Limited,,Tamil Nadu,2000-10-01,Strike Off,21100000\nU98761KA1993PTC136579,Rangoliya Logistics Private Limited,,Karnataka,1993-01-09,Under Liquidation,17000000\nU20733UP1987PTC136716,Quillon Agro Private Limited,,Uttar Pradesh,1987-07-21,Under Liquidation,12500000\nU83523UP2008PTC136853,Devgiri Agro Private Limited,,Uttar Pradesh,2008-05-25,Active,1500000\nU36867UP2001PLC136990,Udayan Healthcare Limited,,Uttar Pradesh,2001-07-06,Active,4000000\nU30482KA1988PTC137127,Zephyrus Software Private Limited,,Karnataka,1988-02-06,Amalgamated,3300000\nU90804TG1989PTC137264,Everline Chemicals Private Limited,,Telangana,1989-06-14,Active,200000\nU96628UP2019PTC137401,Quillon Steels India Private Limited,,Uttar Pradesh,2019-09-20,Under Liquidation,5100000\nU96459MH2012PTC137538,Zephyrus Infra Private Limited,,Maharashtra,2012-01-10,Active,1600000\nU10105KL2018PLC137675,Manthan Logistics Limited,,Kerala,2018-02-17,Amalgamated,30300000\nU80695UP2020PTC137812,Quillon Chemicals Private Limited,Tarangini Software Pvt Ltd,Uttar Pradesh,2020-11-03,Active,400000\nU37497DL2000PTC137949,Lotusfield Chemicals India Private Limited,Parvatiya Packaging Private Limited,Delhi,2000-12-06,Under Liquidation,15200000\nU73134KA1985PLC138086,Indrayani Logistics Limited,,Karnataka,1985-01-20,Under Liquidation,18700000\nU68150GJ2015PTC138223,Aarohan Electricals India Private Limited,,Gujarat,2015-09-05,Active,15000000\nU86163MH2022PTC138360,Falconry Packaging Private Limited,,Maharashtra,2022-03-27,Active,36900000\nU18229DL2008PLC138497,Lotusfield Trading India Limited,,Delhi,2008-03-12,Active,300000\nU25734RJ2017PTC138634,Kaveriya Textiles Private Limited,,Rajasthan,2017-02-19,Active,10100000\nU53453DL2009PTC138771,Lotusfield Logistics India Private Limited,,Delhi,2009-10-17,Amalgamated,31800000\nU71451TN2007PTC138908,Vasundhra Steels Private Limited,,Tamil Nadu,2007-01-12,Active,28200000\nU17836GJ2005PTC139045,Harbourly Software Private Limited,,Gujarat,2005-01-11,Active,31800000\nU53223KL1998PTC139182,Girnar Software Private Limited,,Kerala,1998-12-23,Strike Off,11500000\nU63063RJ2001PTC139319,Tarangini Software Private Limited,,Rajasthan,2001-11-25,Strike Off,12300000\nU56965RJ2019PTC139456,Bluepeak Textiles Private Limited,Udayan Textiles Private Limited,Rajasthan,2019-11-04,Active,36100000\nU54287WB1991PTC139593,Indrayani Electricals Private Limited,,West Bengal,1991-08-01,Active,23400000\nU23400KL1986PTC139730,Westbrooke Packaging Private Limited,,Kerala,1986-10-27,Active,24600000\nU58638TG1987PTC139867,Sahyadriya Foods Private Limited,Kaveriya Chemicals Private Limited,Telangana,1987-03-08,Strike Off,33500000\nU49872DL1994PTC140004,Falconry Logistics India Private Limited,Girnar Chemicals Private Limited,Delhi,1994-06-28,Active,43500000\nU21066DL2008PTC140141,Bluepeak Steels India Private Limited,,Delhi,2008-07-17,Under Liquidation,48300000\nU42886WB2002PTC140278,Chandika Packaging India Private Limited,,West Bengal,2002-11-19,Under Liquidation,48700000\nU59791RJ2022PTC140415,Parvatiya Software Private Limited,,Rajasthan,2022-06-09,Active,36000000\nU54469UP2010PTC140552,Manthan Electricals India Private Limited,,Uttar Pradesh,2010-11-24,Under Liquidation,41200000\nU85016WB1997PTC140689,Devgiri Packaging Private Limited,,West Bengal,1997-10-02,Strike Off,15000000\nU20628UP2023PTC140826,Quillon Electricals Private Limited,,Uttar Pradesh,2023-01-08,Under Liquidation,10400000\nU81354KA2004PTC140963,Lotusfield Packaging Private Limited,,Karnataka,2004-06-25,Amalgamated,44000000\nU30258TG2003PTC141100,Girnar Foods India Private Limited,,Telangana,2003-08-17,Active,28700000\nU18004TN2023PTC141237,Girnar Infra Private Limited,,Tamil Nadu,2023-04-02,Under Liquidation,14400000\nU92869KA2004PTC141374,Everline Steels India Private Limited,,Karnataka,2004-03-24,Active,24400000\nU27698TG2006PTC141511,Chandika Agro Private Limited,Everline Trading Pvt Ltd,Telangana,2006-07-26,Under Liquidation,6500000\nU88284RJ2019PTC141648,Quillon Chemicals Private Limited,,Rajasthan,2019-04-13,Under Liquidation,23300000\nU43669UP1991PTC141785,Everline Chemicals Private Limited,,Uttar Pradesh,1991-01-23,Amalgamated,40600000\nU17190UP2011PTC141922,Orchidale Infra India Private Limited,,Uttar Pradesh,2011-04-20,Active,18600000\nU85430KL1987PTC142059,Indrayani Healthcare Private Limited,Quillon Textiles Private Limited,Kerala,1987-12-19,Amalgamated,3000000\nU49853GJ1988PTC142196,Bluepeak Packaging India Private Limited,Rangoliya Steels Private Limited,Gujarat,1988-05-17,Active,24000000\nU66525TN1999PTC142333,Jaldhara Textiles Private Limited,,Tamil Nadu,1999-02-20,Active,46100000\nU60724RJ2023PTC142470,Kaveriya Logistics Private Limited,Manthan Infra Private Limited,Rajasthan,2023-05-23,Amalgamated,40700000\nU23387TN1996PLC142607,Falconry Trading Limited,,Tamil Nadu,1996-01-15,Active,1900000\nU91028WB2016PTC142744,Tarangini Textiles Private Limited,,West Bengal,2016-01-27,Active,19000000\nU44194RJ1995PTC142881,Jaldhara Healthcare Private Limited,,Rajasthan,1995-11-25,Active,18000000\nU99803WB2021PTC143018,Quillon Software Private Limited,,West Bengal,2021-03-14,Active,24100000\nU33701WB2020PTC143155,Udayan Electricals Private Limited,,West Bengal,2020-09-18,Active,24400000\nU54976MH1996PTC143292,Quillon Packaging Private Limited,,Maharashtra,1996-01-27,Active,29100000\nU19835RJ2017PTC143429,Indrayani Agro India Private Limited,,Rajasthan,2017-02-18,Amalgamated,6900000\nU33615TN2016PTC143566,Zephyrus Foods Private Limited,,Tamil Nadu,2016-01-07,Active,43700000\nU61927WB1987PTC143703,Sahyadriya Foods Private Limited,,West Bengal,1987-06-18,Strike Off,2500000\nU83575UP2009PTC143840,Kaveriya Chemicals Private Limited,,Uttar Pradesh,2009-12-08,Active,14500000\nU52047DL1997PTC143977,Manthan Chemicals Private Limited,,Delhi,1997-07-25,Active,18600000\nU59649WB2003PTC144114,Tarangini Healthcare Private Limited,,West Bengal,2003-02-17,Strike Off,42900000\nU72894GJ2012PTC144251,Devgiri Trading India Private Limited,,Gujarat,2012-09-21,Strike Off,21000000\nU90728UP2015PTC144388,Tarangini Packaging Private Limited,,Uttar Pradesh,2015-10-08,Active,10700000\nU32625GJ1999PTC144525,Rangoliya Textiles Private Limited,,Gujarat,1999-06-10,Strike Off,37400000\nU48920KL2017PTC144662,Jaldhara Textiles Private Limited,,Kerala,2017-10-25,Active,2300000\nU57465KA2014PTC144799,Lotusfield Chemicals Private Limited,,Karnataka,2014-04-21,Active,40500000\nU30110DL2009PTC144936,Zephyrus Steels Private Limited,,Delhi,2009-04-23,Active,13800000\nU96644TG2011PLC145073,Girnar Trading Limited,Indrayani Steels Limited,Telangana,2011-12-14,Active,800000\nU78609RJ2019PTC145210,Harbourly Electricals Private Limited,,Rajasthan,2019-09-22,Active,15100000\nU23343WB1989PTC145347,Orchidale Software Private Limited,,West Bengal,1989-05-24,Under Liquidation,12500000\nU72470TG1995PTC145484,Aarohan Electricals India Private Limited,,Telangana,1995-06-02,Amalgamated,34100000\nU46621GJ2024PTC145621,Lotusfield Packaging India Private Limited,Jaldhara Textiles Private Limited,Gujarat,2024-06-18,Active,21600000\nU18067UP2010PTC145758,Quillon Steels Private Limited,,Uttar Pradesh,2010-09-25,Active,38300000\nU69669GJ2023PTC145895,Westbrooke Packaging Private Limited,,Gujarat,2023-04-07,Active,12400000\nU64897UP1993PTC146032,Vasundhra Logistics India Private Limited,,Uttar Pradesh,1993-02-09,Strike Off,7100000\nU37637KL1990PTC146169,Orchidale Packaging Private Limited,,Kerala,1990-06-16,Under Liquidation,47300000\nU84345TG1997PLC146306,Girnar Trading India Limited,,Telangana,1997-03-24,Active,11800000\nU77062UP1999PTC146443,Vasundhra Infra Private Limited,,Uttar Pradesh,1999-02-03,Active,24600000\nU27372DL2018PTC146580,Rangoliya Healthcare Private Limited,,Delhi,2018-12-10,Under Liquidation,28600000\nU26741RJ2019PTC146717,Girnar Packaging India Private Limited,,Rajasthan,2019-11-08,Amalgamated,33700000\nU43122DL1989PTC146854,Everline Agro India Private Limited,,Delhi,1989-01-07,Active,44200000\nU66355MH2003PTC146991,Zephyrus Trading India Private Limited,Devgiri Electricals Private Limited,Maharashtra,2003-05-18,Under Liquidation,31500000\nU10886GJ2013PTC147128,Kaveriya Chemicals India Private Limited,,Gujarat,2013-01-03,Active,41100000\nU18082TG1996PTC147265,Harbourly Logistics Private Limited,,Telangana,1996-07-16,Active,39800000\nU62560GJ2000PTC147402,Parvatiya Healthcare Private Limited,,Gujarat,2000-07-21,Strike Off,26700000\nU64626RJ1994PTC147539,Manthan Electricals Private Limited,,Rajasthan,1994-12-20,Active,21900000\nU77309DL1993PLC147676,Tarangini Chemicals Limited,,Delhi,1993-12-01,Active,6800000\nU10578RJ2006PTC147813,Manthan Logistics Private Limited,,Rajasthan,2006-11-19,Active,14600000\nU80127TN2004PTC147950,Indrayani Software Private Limited,,Tamil Nadu,2004-10-17,Active,2500000\nU42962DL1987PTC148087,Harbourly Chemicals Private Limited,,Delhi,1987-11-16,Active,300000\nU93335MH1997PTC148224,Yashodeep Steels Private Limited,,Maharashtra,1997-07-16,Strike Off,800000\nU35214WB2011PLC148361,Udayan Chemicals India Limited,,West Bengal,2011-08-07,Active,36500000\nU84331KA1987PTC148498,Nilgirica Foods Private Limited,,Karnataka,1987-09-06,Strike Off,40900000\nU28442KL2011PTC148635,Falconry Logistics India Private Limited,,Kerala,2011-11-22,Active,29900000\nU77904TG2017PTC148772,Sahyadriya Healthcare Private Limited,,Telangana,2017-06-06,Active,23300000\nU93119GJ2020PTC148909,Zephyrus Healthcare India Private Limited,,Gujarat,2020-08-04,Active,11400000\nU99851RJ1985PTC149046,Parvatiya Electricals Private Limited,,Rajasthan,1985-11-16,Under Liquidation,35700000\nU68826DL1998PTC149183,Chandika Trading Private Limited,,Delhi,1998-02-07,Active,21100000\nU29561TG2021PTC149320,Everline Software India Private Limited,,Telangana,2021-01-15,Under Liquidation,40500000\nU34473GJ1999PLC149457,Sahyadriya Foods India Limited,,Gujarat,1999-03-23,Active,41800000\nU42714GJ2022PTC149594,Westbrooke Textiles India Private Limited,,Gujarat,2022-04-16,Active,15200000\nU66126DL1989PTC149731,Quillon Packaging India Private Limited,,Delhi,1989-03-06,Strike Off,39800000\nU60065GJ2012PTC149868,Udayan Packaging Private Limited,Lotusfield Healthcare Pvt Ltd,Gujarat,2012-02-28,Under Liquidation,30100000\nU22249TG2009PTC150005,Everline Packaging Private Limited,Vasundhra Agro Pvt Ltd,Telangana,2009-04-02,Under Liquidation,48900000\nU59258KL1999PTC150142,Yashodeep Electricals India Private Limited,,Kerala,1999-11-06,Active,13800000\nU58912MH2009PLC150279,Harbourly Agro India Limited,,Maharashtra,2009-06-28,Amalgamated,34500000\nU30070KA2021PLC150416,Rangoliya Foods Limited,,Karnataka,2021-10-27,Amalgamated,43300000\nU99128UP1986PTC150553,Devgiri Chemicals Private Limited,,Uttar Pradesh,1986-08-08,Under Liquidation,45100000\nU20298TN2003PTC150690,Bluepeak Infra India Private Limited,,Tamil Nadu,2003-10-21,Active,43800000\nU15686MH2006PTC150827,Orchidale Steels India Private Limited,Sahyadriya Software Private Limited,Maharashtra,2006-07-12,Active,25100000\nU65809MH2001PTC150964,Devgiri Healthcare Private Limited,,Maharashtra,2001-09-15,Active,27600000\nU53987GJ2022PTC151101,Devgiri Agro India Private Limited,Nilgirica Healthcare Private Limited,Gujarat,2022-03-15,Under Liquidation,34300000\nU49057GJ2016PTC151238,Orchidale Steels Private Limited,,Gujarat,2016-03-17,Active,33700000\nU51533UP2022PTC151375,Everline Software India Private Limited,,Uttar Pradesh,2022-09-18,Active,18800000\nU94351WB2023PLC151512,Vasundhra Software Limited,,West Bengal,2023-07-22,Strike Off,23900000\nU55060GJ1987PTC151649,Everline Agro Private Limited,Manthan Agro Pvt Ltd,Gujarat,1987-11-18,Strike Off,30400000\nU51316GJ2005PLC151786,Harbourly Electricals Limited,,Gujarat,2005-12-04,Active,29600000\nU24343UP2014PTC151923,Parvatiya Packaging Private Limited,,Uttar Pradesh,2014-08-14,Active,15100000\nU51307DL2011PTC152060,Vasundhra Healthcare India Private Limited,,Delhi,2011-04-25,Amalgamated,42200000\nU77027GJ2009PTC152197,Yashodeep Foods India Private Limited,,Gujarat,2009-02-28,Amalgamated,4900000\nU77644KL2022PTC152334,Udayan Healthcare Private Limited,,Kerala,2022-12-17,Active,12000000\nU86370TN2015PTC152471,Yashodeep Foods India Private Limited,Aarohan Foods Pvt Ltd,Tamil Nadu,2015-08-07,Active,6000000\nU70824RJ1986PTC152608,Vasundhra Electricals Private Limited,,Rajasthan,1986-05-04,Active,26700000\nU54185TN2012PLC152745,Yashodeep Agro Limited,,Tamil Nadu,2012-10-17,Active,500000\nU40377MH1996PTC152882,Tarangini Packaging Private Limited,,Maharashtra,1996-12-27,Active,18000000\nU72647TN2003PTC153019,Quillon Trading Private Limited,,Tamil Nadu,2003-01-24,Under Liquidation,11300000\nU75793GJ2012PTC153156,Orchidale Steels Private Limited,,Gujarat,2012-06-18,Amalgamated,41300000\nU63232DL2013PTC153293,Kaveriya Electricals Private Limited,Orchidale Logistics Pvt Ltd,Delhi,2013-09-19,Under Liquidation,7400000\nU45725KA2023PLC153430,Jaldhara Electricals Limited,,Karnataka,2023-11-11,Strike Off,18000000\nU29080UP1998PTC153567,Orchidale Software Private Limited,,Uttar Pradesh,1998-09-05,Active,13100000\nU71110UP1997PTC153704,Parvatiya Software Private Limited,,Uttar Pradesh,1997-02-28,Under Liquidation,33000000\nU31713TG2013PTC153841,Udayan Healthcare Private Limited,,Telangana,2013-12-15,Amalgamated,5900000\nU90331WB2002PLC153978,Harbourly Textiles India Limited,,West Bengal,2002-02-14,Amalgamated,11600000\nU21877DL1996PLC154115,Nilgirica Textiles Limited,Harbourly Infra Limited,Delhi,1996-08-17,Active,11000000\nU17782DL2020PTC154252,Tarangini Steels Private Limited,,Delhi,2020-02-24,Active,12000000\nU48161TG1999PTC154389,Sahyadriya Textiles Private Limited,Zephyrus Textiles Pvt Ltd,Telangana,1999-11-02,Strike Off,28100000\nU52013DL2011PTC154526,Zephyrus Electricals Private Limited,,Delhi,2011-07-23,Strike Off,15000000\nU49399DL2014PTC154663,Westbrooke Steels Private Limited,,Delhi,2014-02-28,Active,44800000\nU75622MH2000PTC154800,Everline Steels Private Limited,Vasundhra Software Pvt Ltd,Maharashtra,2000-12-05,Active,27700000\nU89024DL1997PTC154937,Tarangini Textiles India Private Limited,,Delhi,1997-02-25,Strike Off,34700000\nU22375DL1995PLC155074,Falconry Steels Limited,,Delhi,1995-09-25,Active,8400000\nU48178TN2017PTC155211,Manthan Textiles Private Limited,,Tamil Nadu,2017-11-26,Amalgamated,40200000\nU36548UP1993PTC155348,Kaveriya Trading Private Limited,Rangoliya Steels Pvt Ltd,Uttar Pradesh,1993-05-02,Active,48000000\nU83597KA1990PTC155485,Vasundhra Chemicals Private Limited,,Karnataka,1990-01-16,Active,12100000\nU89020GJ2020PTC155622,Indrayani Foods Private Limited,,Gujarat,2020-03-15,Active,17400000\nU78359TG1985PTC155759,Rangoliya Trading Private Limited,,Telangana,1985-01-05,Active,33600000\nU76004KA2023PTC155896,Tarangini Steels India Private Limited,,Karnataka,2023-05-12,Active,19300000\nU68176GJ1988PTC156033,Sahyadriya Textiles India Private Limited,,Gujarat,1988-03-13,Amalgamated,34100000\nU92318TN2014PTC156170,Bluepeak Logistics India Private Limited,,Tamil Nadu,2014-03-02,Amalgamated,11300000\nU92650GJ2013PTC156307,Kaveriya Software Private Limited,,Gujarat,2013-12-24,Active,8900000\nU43087GJ2000PTC156444,Tarangini Agro Private Limited,Manthan Foods Pvt Ltd,Gujarat,2000-03-12,Amalgamated,24800000\nU96968TN1999PTC156581,Aarohan Logistics India Private Limited,,Tamil Nadu,1999-06-05,Active,4700000\nU61171KL2018PTC156718,Everline Textiles India Private Limited,,Kerala,2018-04-04,Amalgamated,13800000\nU21285UP1992PTC156855,Orchidale Electricals (India) Private Limited,,Uttar Pradesh,1992-09-14,Active,4900000\nU53916TG1986PTC156992,Jaldhara Agro Private Limited,,Telangana,1986-01-24,Active,700000\nU98736TG2000PTC157129,Manthan Logistics Private Limited,Harbourly Trading Pvt Ltd,Telangana,2000-12-05,Active,32800000\nU15726GJ2024PTC157266,Lotusfield Agro Private Limited,Rangoliya Steels Private Limited,Gujarat,2024-11-08,Under Liquidation,14100000\nU40932UP2011PTC157403,Udayan Logistics Private Limited,,Uttar Pradesh,2011-02-13,Active,12300000\nU59928MH2024PTC157540,Girnar Steels Private Limited,,Maharashtra,2024-01-22,Amalgamated,5600000\nU67635DL2004PTC157677,Bluepeak Software Private Limited,,Delhi,2004-10-19,Active,45900000\nU71724WB2016PTC157814,Yashodeep Healthcare Private Limited,,West Bengal,2016-01-17,Active,16500000\nU32719MH1985PTC157951,Devgiri Infra Private Limited,,Maharashtra,1985-04-09,Under Liquidation,400000\nU48506KL2005PTC158088,Chandika Electricals Private Limited,,Kerala,2005-09-06,Active,46500000\nU93293UP1990PTC158225,Jaldhara Healthcare Private Limited,Yashodeep Logistics Pvt Ltd,Uttar Pradesh,1990-10-17,Strike Off,32000000\nU57492WB1988PTC158362,Tarangini Logistics India Private Limited,Zephyrus Logistics Pvt Ltd,West Bengal,1988-02-25,Active,20200000\nU63545DL2023PTC158499,Quillon Agro India Private Limited,,Delhi,2023-01-04,Under Liquidation,36000000\nU94639MH2013PTC158636,Nilgirica Packaging Private Limited,,Maharashtra,2013-12-13,Amalgamated,35800000\nU64651DL1994PTC158773,Parvatiya Steels Private Limited,,Delhi,1994-07-28,Active,37500000\nU51928TN2003PTC158910,Yashodeep Software India Private Limited,,Tamil Nadu,2003-01-25,Amalgamated,5400000\nU92036DL1992PTC159047,Harbourly Steels India Private Limited,,Delhi,1992-11-26,Amalgamated,32700000\nU84481UP1999PTC159184,Westbrooke Healthcare Private Limited,,Uttar Pradesh,1999-02-24,Active,22400000\nU68226KL1999PTC159321,Falconry Trading Private Limited,,Kerala,1999-09-13,Active,8600000\nU17280KA2007PTC159458,Chandika Healthcare Private Limited,,Karnataka,2007-03-15,Strike Off,21800000\nU59980TN1990PTC159595,Chandika Electricals India Private Limited,,Tamil Nadu,1990-01-11,Amalgamated,42100000\nU67848KL2024PTC159732,Zephyrus Steels Private Limited,,Kerala,2024-09-14,Active,40100000\nU53389TG2014PTC159869,Yashodeep Healthcare India Private Limited,Lotusfield Software Pvt Ltd,Telangana,2014-08-06,Strike Off,6500000\nU91787TN1987PTC160006,Zephyrus Chemicals India Private Limited,,Tamil Nadu,1987-11-09,Active,46300000\nU99653UP1997PTC160143,Chandika Software Private Limited,,Uttar Pradesh,1997-06-05,Active,18800000\nU15732RJ1988PTC160280,Bluepeak Foods Private Limited,,Rajasthan,1988-02-24,Under Liquidation,22300000\nU56674RJ1991PTC160417,Indrayani Chemicals Private Limited,,Rajasthan,1991-04-06,Active,11100000\nU71287TN1999PLC160554,Udayan Agro (India) Limited,,Tamil Nadu,1999-08-11,Active,28900000\nU42544RJ2007PTC160691,Yashodeep Foods Private Limited,,Rajasthan,2007-12-20,Active,45000000\nU16054DL2019PTC160828,Westbrooke Chemicals Private Limited,,Delhi,2019-11-18,Active,22600000\nU42591UP2003PTC160965,Quillon Logistics Private Limited,Falconry Electricals Private Limited,Uttar Pradesh,2003-03-24,Active,34700000\nU81513WB1996PTC161102,Aarohan Infra (India) Private Limited,,West Bengal,1996-03-23,Active,25500000\nU96193UP2022PTC161239,Kaveriya Electricals Private Limited,,Uttar Pradesh,2022-09-07,Active,400000\nU86644WB2004PTC161376,Yashodeep Textiles Private Limited,,West Bengal,2004-11-21,Active,32900000\nU45197TN1989PTC161513,Quillon Steels Private Limited,Harbourly Agro Pvt Ltd,Tamil Nadu,1989-04-11,Active,11000000\nU66002MH2011PTC161650,Kaveriya Trading Private Limited,,Maharashtra,2011-08-08,Under Liquidation,36500000\nU26229MH2020PTC161787,Harbourly Foods Private Limited,,Maharashtra,2020-09-11,Amalgamated,19800000\nU52871TN2019PTC161924,Falconry Packaging Private Limited,,Tamil Nadu,2019-12-10,Under Liquidation,46000000\nU98873UP2015PTC162061,Vasundhra Textiles Private Limited,,Uttar Pradesh,2015-05-23,Strike Off,2600000\nU33749TN1987PTC162198,Girnar Steels Private Limited,,Tamil Nadu,1987-12-11,Active,7700000\nU96730KL2011PTC162335,Rangoliya Textiles Private Limited,,Kerala,2011-10-25,Active,15700000\nU13260RJ2016PTC162472,Quillon Chemicals Private Limited,,Rajasthan,2016-07-28,Active,33100000\nU41337KA2002PTC162609,Chandika Steels Private Limited,,Karnataka,2002-08-11,Active,31400000\nU94127WB2014PTC162746,Westbrooke Software Private Limited,,West Bengal,2014-04-05,Strike Off,8100000\nU72119DL2022PTC162883,Harbourly Logistics Private Limited,,Delhi,2022-09-19,Strike Off,43200000\nU69134MH2015PTC163020,Zephyrus Software Private Limited,Udayan Software Pvt Ltd,Maharashtra,2015-06-04,Active,31900000\nU16289UP1994PTC163157,Manthan Chemicals Private Limited,,Uttar Pradesh,1994-07-21,Active,46600000\nU47388UP2007PTC163294,Kaveriya Steels Private Limited,Harbourly Packaging Private Limited,Uttar Pradesh,2007-10-13,Amalgamated,5900000\nU79601GJ1996PLC163431,Lotusfield Chemicals (India) Limited,Devgiri Chemicals Limited,Gujarat,1996-09-08,Active,47100000\nU64535TN2022PTC163568,Yashodeep Software India Private Limited,,Tamil Nadu,2022-03-20,Active,41500000\nU28700RJ2014PTC163705,Girnar Trading Private Limited,,Rajasthan,2014-06-25,Strike Off,8800000\nU77207UP1990PTC163842,Indrayani Foods Private Limited,Quillon Foods Private Limited,Uttar Pradesh,1990-07-20,Amalgamated,26200000\nU70390KA1988PTC163979,Westbrooke Foods (India) Private Limited,Quillon Agro Private Limited,Karnataka,1988-01-09,Amalgamated,16200000\nU36960RJ1996PTC164116,Orchidale Textiles India Private Limited,,Rajasthan,1996-04-02,Active,26700000\nU70674RJ1993PTC164253,Indrayani Agro India Private Limited,,Rajasthan,1993-01-22,Active,48900000\nU97756TG1995PTC164390,Kaveriya Packaging India Private Limited,,Telangana,1995-12-26,Strike Off,44400000\nU54583KL1989PTC164527,Vasundhra Infra Private Limited,,Kerala,1989-02-12,Strike Off,26500000\nU74393MH2013PTC164664,Orchidale Chemicals India Private Limited,,Maharashtra,2013-04-11,Active,21800000\nU31544KL1991PLC164801,Parvatiya Electricals India Limited,,Kerala,1991-07-14,Active,5000000\nU87565DL2019PTC164938,Falconry Agro India Private Limited,Nilgirica Logistics Private Limited,Delhi,2019-02-04,Active,3600000\nU46920DL2013PLC165075,Udayan Agro India Limited,,Delhi,2013-04-14,Active,7700000\nU88166TG2004PTC165212,Indrayani Textiles (India) Private Limited,,Telangana,2004-02-01,Active,37800000\nU97283DL1995PTC165349,Udayan Steels Private Limited,,Delhi,1995-01-23,Strike Off,1900000\nU68654KA1998PTC165486,Manthan Foods India Private Limited,,Karnataka,1998-08-10,Active,17200000\nU80723TN2002PTC165623,Indrayani Packaging India Private Limited,,Tamil Nadu,2002-01-01,Active,40800000\nU80190KA2024PTC165760,Kaveriya Trading Private Limited,,Karnataka,2024-10-02,Active,36700000\nU84360KL2007PTC165897,Vasundhra Chemicals Private Limited,,Kerala,2007-08-18,Active,31600000\nU64138RJ2006PTC166034,Quillon Infra Private Limited,,Rajasthan,2006-05-09,Strike Off,42800000\nU81194KL2021PLC166171,Lotusfield Steels Limited,,Kerala,2021-08-18,Amalgamated,46400000\nU19068TN2023PTC166308,Vasundhra Textiles India Private Limited,,Tamil Nadu,2023-03-15,Active,5500000\nU49302KL1994PLC166445,Aarohan Electricals India Limited,,Kerala,1994-08-26,Amalgamated,35600000\nU39453GJ1997PTC166582,Orchidale Chemicals Private Limited,,Gujarat,1997-01-16,Strike Off,19000000\nU61553KL1999PLC166719,Falconry Infra India Limited,,Kerala,1999-04-24,Active,9500000\nU98433RJ2019PTC166856,Lotusfield Agro Private Limited,,Rajasthan,2019-05-28,Active,2400000\nU17988DL1997PTC166993,Aarohan Steels Private Limited,,Delhi,1997-04-04,Active,49200000\nU53191MH2017PTC167130,Yashodeep Healthcare India Private Limited,,Maharashtra,2017-11-16,Amalgamated,36100000\nU93577TG2008PTC167267,Falconry Trading India Private Limited,,Telangana,2008-12-08,Active,34600000\nU31132MH1999PTC167404,Rangoliya Chemicals Private Limited,,Maharashtra,1999-03-04,Amalgamated,26300000\nU89670UP1998PTC167541,Indrayani Electricals Private Limited,Vasundhra Packaging Private Limited,Uttar Pradesh,1998-04-22,Active,16000000\nU83648DL2019PTC167678,Zephyrus Textiles Private Limited,,Delhi,2019-01-26,Strike Off,43400000\nU25735TG2009PTC167815,Udayan Chemicals India Private Limited,Orchidale Trading Private Limited,Telangana,2009-02-28,Active,45000000\nU12678GJ2013PTC167952,Yashodeep Healthcare (India) Private Limited,,Gujarat,2013-04-22,Amalgamated,42200000\nU32942KA1989PTC168089,Bluepeak Foods Private Limited,,Karnataka,1989-02-08,Active,12100000\nU26974MH2011PTC168226,Yashodeep Steels India Private Limited,,Maharashtra,2011-09-05,Active,13500000\nU49388TG1992PTC168363,Devgiri Infra India Private Limited,,Telangana,1992-08-25,Strike Off,18200000\nU30439MH2002PTC168500,Aarohan Foods Private Limited,,Maharashtra,2002-05-15,Under Liquidation,22500000\nU82483KL1990PLC168637,Parvatiya Foods Limited,,Kerala,1990-03-17,Under Liquidation,21700000\nU83978KL2015PTC168774,Girnar Textiles Private Limited,,Kerala,2015-02-17,Strike Off,26700000\nU32547RJ2023PTC168911,Yashodeep Chemicals Private Limited,Sahyadriya Infra Private Limited,Rajasthan,2023-09-26,Active,1600000\nU52197KA2009PTC169048,Udayan Textiles India Private Limited,Indrayani Foods Private Limited,Karnataka,2009-03-17,Amalgamated,45700000\nU33735DL1986PTC169185,Jaldhara Textiles Private Limited,,Delhi,1986-01-04,Active,35900000\nU88539RJ1998PTC169322,Udayan Packaging Private Limited,,Rajasthan,1998-06-02,Under Liquidation,30900000\nU75574TN2011PLC169459,Parvatiya Healthcare India Limited,,Tamil Nadu,2011-05-23,Active,5900000\nU28295RJ2014PTC169596,Indrayani Chemicals Private Limited,,Rajasthan,2014-12-16,Active,31100000\nU80635KL2019PTC169733,Vasundhra Healthcare Private Limited,Harbourly Electricals Pvt Ltd,Kerala,2019-10-05,Active,36300000\nU17563RJ1992PTC169870,Jaldhara Steels Private Limited,,Rajasthan,1992-12-19,Active,19800000\nU47042GJ2023PTC170007,Westbrooke Packaging India Private Limited,,Gujarat,2023-11-06,Active,17100000\nU71702UP2017PLC170144,Indrayani Infra India Limited,Jaldhara Healthcare Limited,Uttar Pradesh,2017-07-26,Active,16500000\nU56766TG2018PTC170281,Udayan Software Private Limited,,Telangana,2018-07-23,Active,19900000\nU13791DL2006PTC170418,Falconry Packaging India Private Limited,,Delhi,2006-01-21,Active,13600000\nU39604KA2014PTC170555,Orchidale Packaging India Private Limited,,Karnataka,2014-03-11,Under Liquidation,8200000\nU54574UP2006PTC170692,Falconry Logistics India Private Limited,,Uttar Pradesh,2006-05-17,Active,4400000\nU49764DL2015PTC170829,Yashodeep Agro Private Limited,,Delhi,2015-12-26,Active,2400000\nU24572WB2003PTC170966,Devgiri Electricals Private Limited,,West Bengal,2003-09-27,Active,31900000\nU36578TG1987PTC171103,Parvatiya Agro India Private Limited,,Telangana,1987-07-17,Active,30400000\nU74859KA2005PLC171240,Chandika Logistics Limited,,Karnataka,2005-03-11,Amalgamated,7500000\nU46570DL2021PTC171377,Girnar Textiles Private Limited,,Delhi,2021-06-20,Active,45800000\nU59879KL2008PTC171514,Westbrooke Chemicals Private Limited,,Kerala,2008-05-10,Active,8800000\nU55625WB2012PLC171651,Chandika Logistics Limited,,West Bengal,2012-07-08,Active,33500000\nU53158WB1994PTC171788,Girnar Healthcare Private Limited,,West Bengal,1994-06-02,Active,48200000\nU13682UP2005PLC171925,Orchidale Foods Limited,,Uttar Pradesh,2005-11-14,Strike Off,35200000\nU52419TN2023PLC172062,Chandika Trading Limited,,Tamil Nadu,2023-05-21,Active,29100000\nU44070UP2023PTC172199,Vasundhra Steels Private Limited,Manthan Electricals Private Limited,Uttar Pradesh,2023-11-07,Active,12300000\nU41312GJ2012PTC172336,Lotusfield Foods Private Limited,Udayan Electricals Private Limited,Gujarat,2012-05-21,Under Liquidation,10700000\nU43824KA2019PTC172473,Vasundhra Healthcare India Private Limited,,Karnataka,2019-04-11,Active,25400000\nU41206RJ2018PTC172610,Everline Electricals Private Limited,,Rajasthan,2018-03-17,Active,18800000\nU79927TG2015PTC172747,Westbrooke Steels India Private Limited,,Telangana,2015-09-15,Active,43200000\nU47416MH2018PLC172884,Nilgirica Steels Limited,,Maharashtra,2018-02-20,Active,11100000\nU39765UP1992PTC173021,Harbourly Textiles Private Limited,,Uttar Pradesh,1992-03-02,Active,36100000\nU33914MH2021PTC173158,Sahyadriya Electricals Private Limited,,Maharashtra,2021-08-08,Strike Off,46800000\nU59870MH2010PTC173295,Quillon Steels India Private Limited,,Maharashtra,2010-03-09,Active,1900000\nU81496TG1999PTC173432,Rangoliya Textiles Private Limited,,Telangana,1999-09-03,Active,37500000\nU22731TN2017PLC173569,Udayan Steels Limited,Falconry Software Limited,Tamil Nadu,2017-11-16,Active,14400000\nU86225WB2009PTC173706,Bluepeak Infra Private Limited,,West Bengal,2009-10-24,Amalgamated,6300000\nU33383KA2020PTC173843,Orchidale Healthcare India Private Limited,,Karnataka,2020-10-16,Active,16400000\nU17177GJ1985PTC173980,Tarangini Electricals India Private Limited,Girnar Foods Pvt Ltd,Gujarat,1985-04-01,Amalgamated,9500000\nU82121TN2018PTC174117,Devgiri Chemicals Private Limited,,Tamil Nadu,2018-01-25,Active,35100000\nU81729KA1991PTC174254,Parvatiya Chemicals Private Limited,,Karnataka,1991-01-04,Active,42400000\nU60232MH1985PTC174391,Udayan Foods Private Limited,,Maharashtra,1985-06-20,Under Liquidation,28300000\nU73067MH2021PTC174528,Rangoliya Agro India Private Limited,,Maharashtra,2021-11-26,Active,9900000\nU97818GJ1987PTC174665,Everline Agro Private Limited,,Gujarat,1987-05-27,Under Liquidation,29500000\nU67253KL2000PLC174802,Sahyadriya Agro Limited,,Kerala,2000-07-08,Active,11000000\nU35034KL2015PTC174939,Kaveriya Infra Private Limited,,Kerala,2015-02-26,Under Liquidation,49900000\nU80484KL2003PTC175076,Udayan Agro Private Limited,,Kerala,2003-06-07,Active,3300000\nU60933GJ1991PTC175213,Everline Textiles (India) Private Limited,,Gujarat,1991-04-09,Active,15500000\nU15537DL2021PTC175350,Sahyadriya Steels Private Limited,,Delhi,2021-03-04,Under Liquidation,38000000\nU95914UP2005PLC175487,Indrayani Textiles (India) Limited,,Uttar Pradesh,2005-01-11,Amalgamated,15400000\nU81184RJ1997PLC175624,Lotusfield Steels Limited,,Rajasthan,1997-05-14,Active,49900000\nU42931RJ2008PTC175761,Manthan Logistics India Private Limited,,Rajasthan,2008-06-11,Amalgamated,11800000\nU76073DL2005PTC175898,Orchidale Healthcare India Private Limited,Westbrooke Chemicals Private Limited,Delhi,2005-12-17,Strike Off,1400000\nU73928TG1996PTC176035,Kaveriya Steels Private Limited,,Telangana,1996-08-24,Amalgamated,49300000\nU20168UP2022PTC176172,Girnar Logistics India Private Limited,Westbrooke Trading Private Limited,Uttar Pradesh,2022-12-05,Strike Off,6600000\nU11167MH2022PTC176309,Everline Logistics Private Limited,,Maharashtra,2022-10-17,Active,1700000\nU62416MH2003PTC176446,Harbourly Chemicals India Private Limited,,Maharashtra,2003-04-08,Active,3500000\nU79363DL2021PTC176583,Yashodeep Chemicals Private Limited,,Delhi,2021-12-12,Under Liquidation,23800000\nU70567UP2022PTC176720,Chandika Textiles India Private Limited,,Uttar Pradesh,2022-05-01,Amalgamated,41100000\nU86806TN2019PTC176857,Vasundhra Packaging India Private Limited,Everline Agro Private Limited,Tamil Nadu,2019-10-15,Active,13800000\nU92391RJ2004PTC176994,Indrayani Chemicals Private Limited,Lotusfield Steels Pvt Ltd,Rajasthan,2004-08-10,Amalgamated,22200000\nU89253WB2024PTC177131,Parvatiya Trading (India) Private Limited,,West Bengal,2024-09-10,Strike Off,7800000\nU34593KL2000PTC177268,Manthan Agro India Private Limited,,Kerala,2000-02-11,Strike Off,600000\nU45900GJ1986PLC177405,Orchidale Logistics India Limited,Parvatiya Textiles Limited,Gujarat,1986-10-05,Under Liquidation,39700000\nU60298KA1989PTC177542,Indrayani Infra India Private Limited,,Karnataka,1989-07-26,Active,29300000\nU59802GJ1987PTC177679,Chandika Trading Private Limited,,Gujarat,1987-07-11,Under Liquidation,30800000\nU55246UP2014PLC177816,Sahyadriya Steels India Limited,,Uttar Pradesh,2014-02-12,Strike Off,40200000\nU45284KA1992PLC177953,Jaldhara Software Limited,Parvatiya Foods Limited,Karnataka,1992-08-17,Active,14200000\nU82471KL2017PTC178090,Bluepeak Trading India Private Limited,,Kerala,2017-03-27,Under Liquidation,45400000\nU28050GJ2000PTC178227,Rangoliya Chemicals Private Limited,Indrayani Healthcare Private Limited,Gujarat,2000-06-03,Under Liquidation,45200000\nU49503GJ2005PTC178364,Devgiri Healthcare Private Limited,Parvatiya Foods Private Limited,Gujarat,2005-09-07,Active,11600000\nU28743DL2016PLC178501,Zephyrus Electricals India Limited,,Delhi,2016-03-12,Active,6600000\nU96869UP1985PTC178638,Parvatiya Packaging India Private Limited,Aarohan Foods Pvt Ltd,Uttar Pradesh,1985-05-25,Active,5400000\nU72407GJ2001PTC178775,Sahyadriya Foods Private Limited,,Gujarat,2001-01-09,Under Liquidation,33700000\nU83181KL2017PTC178912,Bluepeak Steels Private Limited,,Kerala,2017-06-13,Active,25700000\nU75758GJ2022PTC179049,Everline Chemicals (India) Private Limited,,Gujarat,2022-07-28,Active,19500000\nU80286UP1986PTC179186,Udayan Steels India Private Limited,Rangoliya Logistics Private Limited,Uttar Pradesh,1986-01-28,Active,8400000\nU10262TG1989PTC179323,Quillon Steels Private Limited,,Telangana,1989-12-10,Under Liquidation,15500000\nU54312TN2010PTC179460,Orchidale Steels (India) Private Limited,,Tamil Nadu,2010-06-07,Active,19200000\nU75012KL1992PLC179597,Bluepeak Agro Limited,,Kerala,1992-11-28,Amalgamated,36500000\nU81469RJ2021PTC179734,Sahyadriya Infra India Private Limited,,Rajasthan,2021-03-18,Active,16000000\nU56181UP1985PTC179871,Nilgirica Packaging Private Limited,Manthan Healthcare Pvt Ltd,Uttar Pradesh,1985-07-25,Amalgamated,48600000\nU91585RJ2016PTC180008,Vasundhra Steels India Private Limited,,Rajasthan,2016-01-05,Active,2600000\nU56425UP2021PTC180145,Harbourly Foods Private Limited,,Uttar Pradesh,2021-12-12,Active,17000000\nU35068KA2008PTC180282,Tarangini Chemicals Private Limited,,Karnataka,2008-08-10,Under Liquidation,31600000\nU88446RJ1997PTC180419,Yashodeep Agro Private Limited,,Rajasthan,1997-07-24,Active,16600000\nU24342WB1990PLC180556,Yashodeep Foods Limited,Harbourly Electricals Limited,West Bengal,1990-07-03,Under Liquidation,1300000\nU94166RJ1997PTC180693,Rangoliya Textiles Private Limited,,Rajasthan,1997-07-21,Active,24900000\nU40733RJ1986PTC180830,Vasundhra Agro Private Limited,,Rajasthan,1986-05-16,Strike Off,24900000\nU17006TN2015PTC180967,Nilgirica Steels India Private Limited,Bluepeak Chemicals Pvt Ltd,Tamil Nadu,2015-06-27,Strike Off,47800000\nU38567GJ1992PLC181104,Manthan Infra Limited,,Gujarat,1992-04-13,Active,17500000\nU62592UP1985PTC181241,Westbrooke Steels Private Limited,,Uttar Pradesh,1985-12-21,Amalgamated,15200000\nU25671UP2001PTC181378,Westbrooke Infra India Private Limited,Rangoliya Infra Private Limited,Uttar Pradesh,2001-02-23,Active,4400000\nU64234WB1998PTC181515,Chandika Textiles Private Limited,,West Bengal,1998-01-04,Active,4200000\nU48131KA2018PTC181652,Chandika Textiles Private Limited,,Karnataka,2018-11-04,Active,45300000\nU28346DL1997PTC181789,Falconry Software India Private Limited,,Delhi,1997-03-11,Active,12100000\nU72868GJ2008PLC181926,Devgiri Healthcare India Limited,Yashodeep Infra Limited,Gujarat,2008-03-25,Amalgamated,9000000\nU33535DL1998PTC182063,Falconry Software Private Limited,,Delhi,1998-02-05,Active,35900000\n";

  if (typeof window !== "undefined" && typeof document !== "undefined") {
    if (document.readyState === "loading") {
      document.addEventListener("DOMContentLoaded", initApp);
    } else {
      initApp();
    }
  }

  if (typeof module !== "undefined" && module.exports) {
    module.exports = {
      MATCH_TIER,
      parseCsv,
      normalizeText,
      stripLowWeightWords,
      damerauLevenshtein,
      searchCompanies,
      getDidYouMeanSuggestions,
      getSimilarCompanies,
      getCompanyInitials,
      getMatchBadgeMeta,
      formatIncorporatedDate,
      formatIndianCapital,
      EMBEDDED_CSV,
    };
  }
})();
