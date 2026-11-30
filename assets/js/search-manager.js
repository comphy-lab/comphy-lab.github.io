/**
 * Search Manager for CoMPhy Lab website
 * Centralizes all search functionality and Fuse.js integration
 * Eliminates duplication across command-palette.js and command-data.js
 */
/* global Fuse */

(function () {
  "use strict";

  // Private variables
  let searchData = null;
  let searchFuse = null;
  let isLoading = false;
  let loadPromise = null;

  // Default Fuse.js configuration
  const DEFAULT_FUSE_CONFIG = {
    keys: [
      { name: "title", weight: 0.7 },
      { name: "content", weight: 0.2 },
      { name: "tags", weight: 0.1 },
      { name: "categories", weight: 0.1 },
      { name: "projectSlug", weight: 0.4 },
    ],
    includeScore: true,
    threshold: 0.4,
  };

  // Defence in depth for blog folders the Quartz build ignores (they 404
  // on blogs.comphy-lab.org). Draft pages are rejected at import time
  // against the live sitemap; their slugs are deliberately not listed here.
  const INTERNAL_SEARCH_PATTERNS = [
    /https:\/\/blogs\.comphy-lab\.org\/(?:[^#?]*\/)?(?:docs|_quartz|_scripts|templates|\.github|\.obsidian|\.trash)(?:\/|$)/i,
    /https:\/\/blogs\.comphy-lab\.org\/(?:Private|0_ToDo|Admin|Medical|Personal)(?:\/|[-_]|$)/i,
    /https:\/\/blogs\.comphy-lab\.org\/[^#?]*(?:Registration|NHS|Medical|Clinic|Appointment|Prescription)/i,
    /^(?:Private|0_todo|Admin|Medical|Personal)\b/i,
  ];

  const PUBLIC_SEARCH_HOSTS = new Set([
    "comphy-lab.org",
    "blogs.comphy-lab.org",
  ]);

  function isSafeSearchUrl(value) {
    if (typeof value !== "string" || value.length === 0) {
      return false;
    }

    try {
      const parsed = new URL(value, window.location.origin);
      return (
        (parsed.protocol === "https:" || parsed.protocol === "http:") &&
        PUBLIC_SEARCH_HOSTS.has(parsed.hostname) &&
        parsed.username === "" &&
        parsed.password === ""
      );
    } catch (_error) {
      return false;
    }
  }

  function isInternalSearchEntry(entry) {
    const entryIdentityText = [entry?.title, entry?.url]
      .filter(Boolean)
      .join(" ");

    return INTERNAL_SEARCH_PATTERNS.some((pattern) =>
      pattern.test(entryIdentityText)
    );
  }

  function sanitizeSearchData(data) {
    return data
      .filter(
        (entry) => !isInternalSearchEntry(entry) && isSafeSearchUrl(entry?.url)
      )
      .map((entry) => {
        if (!isDocsEntry(entry)) return entry;
        // Generated titles can use a project name different from its URL.
        // Index the public project slug so visitors can find either name.
        const path = new URL(entry.url, window.location.origin).pathname;
        const projectSlug = path.split("/").filter(Boolean)[0] || "";
        return { ...entry, projectSlug };
      });
  }

  /**
   * Effective sort priority for a search hit.
   * Project docs from comphy-search ship as priority 4, which loses to every
   * blog_section (priority 3) under a strict priority-first sort. Lift
   * docs_* entries so they compete with blog on Fuse score (#41).
   * @param {Object} item - search_db entry
   * @returns {number} lower = higher priority
   */
  function effectivePriority(item) {
    const raw = typeof item?.priority === "number" ? item.priority : 5;
    const type = item?.type || "";
    if ((type === "docs_content" || type === "docs_code") && raw > 3) {
      return 3;
    }
    return raw;
  }

  /**
   * Prefer project-doc landing pages over deep/code chunks.
   * Only meaningful when comparing two docs_* entries.
   * @param {Object} item - search_db entry
   * @returns {number} lower = preferred
   */
  function docsHubRank(item) {
    const type = item?.type || "";
    if (type === "docs_code") {
      return 2;
    }
    try {
      const path = new URL(item.url, window.location.origin).pathname;
      if (/\/index\.html?$/i.test(path) || /\/$/i.test(path)) {
        return 0;
      }
    } catch (_error) {
      // fall through
    }
    return 1;
  }

  function isDocsEntry(item) {
    const type = item?.type || "";
    return type === "docs_content" || type === "docs_code";
  }

  /**
   * Tie-break among equal priority + equal Fuse score.
   * Prefer project docs over blog so /Viscoelastic3D/ is not buried (#41).
   * @param {Object} item - search_db entry
   * @returns {number} lower = preferred
   */
  function typeTieBreak(item) {
    const type = item?.type || "";
    if (type === "docs_content") {
      return 0;
    }
    if (type === "docs_code") {
      return 1;
    }
    if (type === "blog_section" || type === "blog_content") {
      return 2;
    }
    return 1;
  }

  /**
   * Loads the search database from the server
   * @returns {Promise<Object[]>} Promise that resolves to search data array
   */
  async function loadSearchDatabase() {
    // Return existing promise if already loading
    if (loadPromise) {
      return loadPromise;
    }

    // Return cached data if available
    if (searchData) {
      return Promise.resolve(searchData);
    }

    // Create new load promise
    loadPromise = (async () => {
      try {
        console.log("Loading search database...");
        const response = await fetch("/assets/js/search_db.json");

        if (!response.ok) {
          throw new Error(
            `Failed to fetch search database: ${response.status} ${response.statusText}`
          );
        }

        const data = await response.json();

        if (!Array.isArray(data)) {
          throw new Error(
            "Search database has invalid format - expected array"
          );
        }

        const sanitizedData = sanitizeSearchData(data);

        searchData = sanitizedData;
        console.log(
          `Search database loaded: ${sanitizedData.length} items ` +
            `(${data.length - sanitizedData.length} internal items filtered)`
        );
        return sanitizedData;
      } catch (error) {
        console.warn("Could not load search database:", error.message);
        searchData = []; // Set empty array to prevent further attempts
        return [];
      } finally {
        isLoading = false;
      }
    })();

    return loadPromise;
  }

  /**
   * Initializes Fuse.js with the search data
   * @param {Object} config - Optional Fuse.js configuration to override defaults
   * @returns {Promise<Fuse>} Promise that resolves to Fuse instance
   */
  async function initializeFuse(config = DEFAULT_FUSE_CONFIG) {
    // Return existing Fuse instance if available
    if (searchFuse) {
      return searchFuse;
    }

    // Load search data first
    const data = await loadSearchDatabase();

    if (data.length === 0) {
      console.warn("No search data available for Fuse initialization");
      return null;
    }

    try {
      searchFuse = new Fuse(data, config);
      console.log("Fuse.js initialized successfully");
      return searchFuse;
    } catch (error) {
      console.error("Error creating Fuse instance:", error);
      return null;
    }
  }

  /**
   * Performs a search using the initialized Fuse instance
   * @param {string} query - Search query string
   * @param {Object} options - Search options
   * @param {number} options.maxResults - Maximum number of results to return (default: 5)
   * @param {function} options.transform - Function to transform each result
   * @returns {Promise<Object[]>} Promise that resolves to search results
   */
  async function search(query, options = {}) {
    const { maxResults = 5, transform } = options;

    if (!query || query.trim().length < 2) {
      return [];
    }

    try {
      const fuse = await initializeFuse();

      if (!fuse) {
        console.warn("Fuse.js not available for search");
        return [];
      }

      const results = fuse.search(query.trim());

      // Sort: effective priority, then docs hub preference, then Fuse score.
      // See effectivePriority(): docs_* are lifted so project sites like
      // /Viscoelastic3D/ are not buried under all blog_section hits (#41).
      const sortedResults = results.sort((a, b) => {
        const priorityA = effectivePriority(a.item);
        const priorityB = effectivePriority(b.item);

        if (priorityA !== priorityB) {
          return priorityA - priorityB;
        }

        if (isDocsEntry(a.item) && isDocsEntry(b.item)) {
          const hubA = docsHubRank(a.item);
          const hubB = docsHubRank(b.item);
          if (hubA !== hubB) {
            return hubA - hubB;
          }
        }

        // Lower Fuse.js score = better match
        if (a.score !== b.score) {
          return a.score - b.score;
        }

        return typeTieBreak(a.item) - typeTieBreak(b.item);
      });

      // The generated index can contain several sections at the same URL.
      // Keep separate fragment links, but show each destination only once.
      const seenUrls = new Set();
      const uniqueResults = sortedResults.filter((result) => {
        if (seenUrls.has(result.item.url)) return false;
        seenUrls.add(result.item.url);
        return true;
      });
      const limitedResults = uniqueResults.slice(0, maxResults);

      if (transform && typeof transform === "function") {
        return limitedResults.map(transform);
      }

      return limitedResults;
    } catch (error) {
      console.error("Error performing search:", error);
      return [];
    }
  }

  /**
   * Searches and formats results for the command palette
   * @param {string} query - Search query string
   * @returns {Promise<Object[]>} Promise that resolves to formatted command palette results
   */
  async function searchForCommandPalette(query) {
    if (!query || query.length < 3) {
      return [];
    }

    const results = await search(query, {
      maxResults: 5,
      transform: (result) => ({
        id: `search-result-${result.refIndex}`,
        title: result.item.title || "Untitled",
        handler: () => {
          if (isSafeSearchUrl(result.item.url)) {
            window.location.href = result.item.url;
          }
        },
        section: "Search Results",
        icon: '<i class="fa-solid fa-file-lines"></i>',
        excerpt:
          result.item.excerpt ||
          (result.item.content &&
            result.item.content.substring(0, 100) + "...") ||
          "",
      }),
    });

    return results;
  }

  /**
   * Prefetches the search database when the command palette opens.
   * It is not called during page load.
   */
  async function prefetchSearchData() {
    try {
      await loadSearchDatabase();
      console.log("Search database prefetched successfully");
    } catch (error) {
      console.warn("Search database prefetch failed:", error.message);
    }
  }

  /**
   * Gets search statistics
   * @returns {Object} Object containing search statistics
   */
  function getSearchStats() {
    return {
      isLoaded: !!searchData,
      itemCount: searchData ? searchData.length : 0,
      isFuseInitialized: !!searchFuse,
      isLoading,
    };
  }

  /**
   * Resets the search manager (useful for testing or reinitialization)
   */
  function reset() {
    searchData = null;
    searchFuse = null;
    isLoading = false;
    loadPromise = null;
    console.log("Search manager reset");
  }

  // Public API
  const SearchManager = {
    // Core functions
    search,
    searchForCommandPalette,

    // Initialization
    loadSearchDatabase,
    initializeFuse,
    prefetchSearchData,

    // Utilities
    getSearchStats,
    reset,

    // Constants
    DEFAULT_FUSE_CONFIG,
  };

  // Make SearchManager available globally
  window.SearchManager = SearchManager;

  // Backwards compatibility - maintain existing API
  window.searchDatabaseForCommandPalette = searchForCommandPalette;
})();
