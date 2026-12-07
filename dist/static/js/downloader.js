/**
 * INSTASAVE HUB — Production Asynchronous Instagram Video, Reel & Post Downloader Controller
 * Flow:
 * 1. User analyzes URL and clicks Download -> Download starts with progress bar.
 * 2. Right after download completes (if 24-hour free access is not active),
 *    displays the "Unlock 24 Hours Free" popup prompting the user to watch a 30-second ad.
 * 3. If the user watches the 30-second ad until 00:00, grants 24 hours of unlimited ad-free access.
 * 4. If the user dismissed the popup ("Not now") and tries a subsequent download without 24h access,
 *    shows the "Unlock 24 Hours Free" popup before downloading.
 */
(function () {
  "use strict";

  const STORAGE_KEY_24H = "instasave_24h_access";
  const STORAGE_KEY_FIRST_DL = "instasave_first_dl_done";
  const STORAGE_KEY_LAST_DL = "instasave_last_download";
  const STORAGE_KEY_LOCAL_HISTORY = "instasave_local_history_v1";
  const MAX_LOCAL_HISTORY_ITEMS = 24;

  function getCsrfToken() {
    const input = document.querySelector('input[name="csrfmiddlewaretoken"]');
    if (input && input.value) return input.value;
    const match = document.cookie.match(/(?:^|;\s*)csrftoken=([^;]+)/);
    return match ? decodeURIComponent(match[1]) : "";
  }

  async function getJSZip() {
    if (window.JSZip) return window.JSZip;
    return new Promise((resolve, reject) => {
      const script = document.createElement("script");
      script.src = "/static/js/vendor/jszip.min.js";
      script.onload = () => {
        if (window.JSZip) resolve(window.JSZip);
        else reject(new Error("JSZip unavailable"));
      };
      script.onerror = () => {
        const cdnScript = document.createElement("script");
        cdnScript.src = "https://cdn.jsdelivr.net/npm/jszip@3.10.1/dist/jszip.min.js";
        cdnScript.onload = () => {
          if (window.JSZip) resolve(window.JSZip);
          else reject(new Error("JSZip CDN unavailable"));
        };
        cdnScript.onerror = () => reject(new Error("Failed to load ZIP library."));
        document.head.appendChild(cdnScript);
      };
      document.head.appendChild(script);
    });
  }

  function triggerBlobDownload(blob, filename) {
    const blobUrl = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = blobUrl;
    link.download = filename;
    link.style.display = "none";
    document.body.appendChild(link);
    link.click();
    setTimeout(() => {
      if (link.parentNode) link.parentNode.removeChild(link);
      URL.revokeObjectURL(blobUrl);
    }, 15000);
  }

  function isSafeHttpUrl(url) {
    return typeof url === "string" && (/^https?:\/\//i.test(url) || url.startsWith("/"));
  }

  function readLocalHistory() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY_LOCAL_HISTORY);
      if (!raw) return [];
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed.filter((x) => x && x.shortcode && x.source_url) : [];
    } catch (_e) {
      return [];
    }
  }

  function writeLocalHistory(items) {
    try {
      localStorage.setItem(
        STORAGE_KEY_LOCAL_HISTORY,
        JSON.stringify(items.slice(0, MAX_LOCAL_HISTORY_ITEMS))
      );
    } catch (_e) {}
  }

  function saveLocalHistoryEntry(dl) {
    if (!dl || !dl.shortcode || !dl.source_url) return;
    const meta = dl.preview_metadata || {};
    const entry = {
      shortcode: String(dl.shortcode).slice(0, 64),
      content_type: String(dl.content_type || "video"),
      content_type_label: String(dl.content_type_label || "Instagram Media"),
      author_handle: String(dl.author_handle || "public_creator"),
      media_title: String(dl.media_title || dl.shortcode),
      resolution: String(dl.resolution || "Original"),
      file_size_label: String(dl.file_size_label || "Original"),
      media_format: String(dl.media_format || "MP4"),
      source_url: String(dl.source_url),
      thumbnail_url: isSafeHttpUrl(meta.thumbnail_url) ? meta.thumbnail_url : "",
      is_carousel: Boolean(dl.is_carousel),
      item_count: Number(dl.item_count || 1),
      saved_at: new Date().toISOString(),
    };
    const key = `${entry.shortcode}|${entry.content_type}`;
    const existing = readLocalHistory().filter((item) => `${item.shortcode}|${item.content_type}` !== key);
    existing.unshift(entry);
    writeLocalHistory(existing);
    renderLocalHistoryViews();
  }

  function removeLocalHistoryEntry(shortcode, contentType) {
    const key = `${shortcode}|${contentType}`;
    const next = readLocalHistory().filter((item) => `${item.shortcode}|${item.content_type}` !== key);
    writeLocalHistory(next);
    renderLocalHistoryViews();
  }

  function clearAllLocalHistory() {
    try {
      localStorage.removeItem(STORAGE_KEY_LOCAL_HISTORY);
    } catch (_e) {}
    renderLocalHistoryViews();
  }

  function reAnalyzeHistoryUrl(sourceUrl) {
    const input = document.getElementById("instagramUrlInput");
    const form = document.getElementById("instagramAnalyzerForm");
    if (input && form && sourceUrl) {
      input.value = sourceUrl;
      input.dispatchEvent(new Event("input", { bubbles: true }));
      const wrap = document.getElementById("videoDownloader") || form;
      wrap.scrollIntoView({ behavior: "smooth", block: "center" });
      setTimeout(() => {
        if (typeof form.requestSubmit === "function") form.requestSubmit();
        else form.dispatchEvent(new Event("submit", { cancelable: true }));
      }, 260);
    } else if (sourceUrl) {
      window.location.href = `/downloads/?url=${encodeURIComponent(sourceUrl)}`;
    }
  }

  function buildThumbFallbackIcon(contentType) {
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("width", "26");
    svg.setAttribute("height", "26");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("fill", "none");
    svg.setAttribute("stroke", "currentColor");
    svg.setAttribute("stroke-width", "1.8");
    svg.setAttribute("stroke-linecap", "round");
    svg.setAttribute("stroke-linejoin", "round");
    svg.setAttribute("aria-hidden", "true");
    if (contentType === "photo" || contentType === "image" || contentType === "profile") {
      svg.innerHTML = '<rect x="3" y="3" width="18" height="18" rx="3"></rect><circle cx="8.5" cy="8.5" r="1.5"></circle><polyline points="21 15 16 10 5 21"></polyline>';
    } else {
      svg.innerHTML = '<polygon points="6,4 20,12 6,20"></polygon>';
    }
    return svg;
  }

  function renderLocalHistoryViews() {
    const items = readLocalHistory();

    // 1. Home Page Recent Local Downloads Grid
    const homeGrid = document.getElementById("localRecentGrid");
    const homeEmpty = document.getElementById("localRecentEmpty");
    const homeClearBtn = document.getElementById("clearLocalHistoryHomeBtn");
    if (homeGrid || homeEmpty) {
      if (items.length === 0) {
        if (homeGrid) {
          homeGrid.hidden = true;
          homeGrid.replaceChildren();
        }
        if (homeEmpty) homeEmpty.hidden = false;
        if (homeClearBtn) homeClearBtn.hidden = true;
      } else {
        if (homeEmpty) homeEmpty.hidden = true;
        if (homeClearBtn) homeClearBtn.hidden = false;
        if (homeGrid) {
          homeGrid.hidden = false;
          homeGrid.replaceChildren();
          items.slice(0, 8).forEach((entry) => {
            const card = document.createElement("article");
            card.className = "recent-card";

            const thumbWrap = document.createElement("div");
            thumbWrap.className = "recent-thumb-wrap";
            if (entry.thumbnail_url) {
              const img = document.createElement("img");
              img.className = "recent-thumb-img";
              img.src = entry.thumbnail_url;
              img.alt = entry.media_title;
              img.loading = "lazy";
              img.referrerPolicy = "no-referrer";
              img.onerror = () => {
                img.remove();
                thumbWrap.appendChild(buildThumbFallbackIcon(entry.content_type));
              };
              thumbWrap.appendChild(img);
            } else {
              thumbWrap.appendChild(buildThumbFallbackIcon(entry.content_type));
            }

            const badge = document.createElement("span");
            badge.className = "recent-thumb-badge";
            badge.textContent = entry.is_carousel
              ? `Carousel (${entry.item_count})`
              : (entry.content_type || "media").toUpperCase();
            thumbWrap.appendChild(badge);

            const infoRow = document.createElement("div");
            infoRow.className = "recent-info-row";

            const textCol = document.createElement("div");
            textCol.style.minWidth = "0";
            const userEl = document.createElement("div");
            userEl.className = "recent-username";
            userEl.textContent = entry.author_handle && !entry.author_handle.startsWith("@")
              ? `@${entry.author_handle}`
              : entry.author_handle || entry.shortcode;
            const sizeEl = document.createElement("div");
            sizeEl.className = "recent-filesize";
            sizeEl.textContent = `${entry.media_format} \u2022 ${entry.file_size_label}`;
            textCol.appendChild(userEl);
            textCol.appendChild(sizeEl);

            const reBtn = document.createElement("button");
            reBtn.type = "button";
            reBtn.className = "recent-action-icon";
            reBtn.title = "Load and re-analyze URL";
            reBtn.setAttribute("aria-label", `Re-analyze ${entry.shortcode}`);
            reBtn.innerHTML = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"></path><polyline points="7 10 12 15 17 10"></polyline><line x1="12" y1="15" x2="12" y2="3"></line></svg>';
            reBtn.addEventListener("click", () => reAnalyzeHistoryUrl(entry.source_url));

            infoRow.appendChild(textCol);
            infoRow.appendChild(reBtn);

            card.appendChild(thumbWrap);
            card.appendChild(infoRow);
            homeGrid.appendChild(card);
          });
        }
      }
    }

    // 2. Downloads History Page Local Browser History List
    const histGrid = document.getElementById("localHistoryGrid");
    const histEmpty = document.getElementById("localHistoryEmpty");
    const histClearBtn = document.getElementById("clearLocalHistoryBtn");
    if (histGrid || histEmpty) {
      if (items.length === 0) {
        if (histGrid) {
          histGrid.hidden = true;
          histGrid.replaceChildren();
        }
        if (histEmpty) histEmpty.hidden = false;
        if (histClearBtn) histClearBtn.hidden = true;
      } else {
        if (histEmpty) histEmpty.hidden = true;
        if (histClearBtn) histClearBtn.hidden = false;
        if (histGrid) {
          histGrid.hidden = false;
          histGrid.replaceChildren();
          items.forEach((entry) => {
            const card = document.createElement("div");
            card.className = "history-card";

            const thumbWrap = document.createElement("div");
            thumbWrap.className = "history-card-thumb-wrap";
            if (entry.thumbnail_url) {
              const img = document.createElement("img");
              img.src = entry.thumbnail_url;
              img.alt = entry.media_title;
              img.loading = "lazy";
              img.referrerPolicy = "no-referrer";
              img.style.width = "100%";
              img.style.height = "100%";
              img.style.objectFit = "cover";
              img.onerror = () => {
                img.remove();
                thumbWrap.appendChild(buildThumbFallbackIcon(entry.content_type));
              };
              thumbWrap.appendChild(img);
            } else {
              thumbWrap.appendChild(buildThumbFallbackIcon(entry.content_type));
            }

            const body = document.createElement("div");
            body.className = "history-card-body";
            const titleEl = document.createElement("div");
            titleEl.className = "history-card-title";
            titleEl.textContent = entry.media_title || entry.shortcode;

            const metaEl = document.createElement("div");
            metaEl.className = "history-card-meta";
            const dateStr = entry.saved_at ? new Date(entry.saved_at).toLocaleDateString() : "";
            metaEl.textContent = `${entry.content_type_label} \u2022 ${entry.media_format} \u2022 ${entry.resolution}${dateStr ? ` \u2022 ${dateStr}` : ""}`;
            body.appendChild(titleEl);
            body.appendChild(metaEl);

            const actions = document.createElement("div");
            actions.className = "history-card-actions";
            const loadBtn = document.createElement("button");
            loadBtn.type = "button";
            loadBtn.className = "btn-glass btn-primary btn-sm";
            loadBtn.textContent = "Re-Analyze";
            loadBtn.addEventListener("click", () => reAnalyzeHistoryUrl(entry.source_url));

            const delBtn = document.createElement("button");
            delBtn.type = "button";
            delBtn.className = "btn-glass btn-sm";
            delBtn.textContent = "Remove";
            delBtn.addEventListener("click", () => removeLocalHistoryEntry(entry.shortcode, entry.content_type));

            actions.appendChild(loadBtn);
            actions.appendChild(delBtn);

            card.appendChild(thumbWrap);
            card.appendChild(body);
            card.appendChild(actions);
            histGrid.appendChild(card);
          });
        }
      }
    }
  }

  function formatHMS(totalSeconds) {
    const clamped = Math.max(0, Math.floor(totalSeconds));
    const h = String(Math.floor(clamped / 3600)).padStart(2, "0");
    const m = String(Math.floor((clamped % 3600) / 60)).padStart(2, "0");
    const s = String(clamped % 60).padStart(2, "0");
    return `${h}:${m}:${s}`;
  }

  function getClient24hState() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY_24H);
      if (raw) {
        const parsed = JSON.parse(raw);
        const expiresAtMs = Number(parsed.expires_at_ms || Date.parse(parsed.expires_at || ""));
        if (!isNaN(expiresAtMs) && expiresAtMs > Date.now()) {
          const remainingSec = Math.max(1, Math.floor((expiresAtMs - Date.now()) / 1000));
          return {
            active: true,
            expiresAtMs,
            remainingSeconds: remainingSec,
            formatted: formatHMS(remainingSec),
          };
        }
        localStorage.removeItem(STORAGE_KEY_24H);
      }
    } catch (_e) {
      // Ignore storage errors
    }
    return { active: false, expiresAtMs: 0, remainingSeconds: 0, formatted: "00:00:00" };
  }

  function reconcileAccessWithLocalState(serverAccess) {
    const base = Object.assign(
      {
        state: "STATE_1_FIRST_DOWNLOAD",
        mode: "initial_free",
        label: "Free Download Ready",
        ad_required: false,
        initial_5s_ad_required: false,
        first_download_completed: false,
        has_free_24h: false,
        free_24h_remaining_seconds: 0,
        free_24h_formatted: "00:00:00",
      },
      serverAccess || {}
    );

    const local24h = getClient24hState();
    if (base.has_free_24h && base.free_24h_remaining_seconds > 0) {
      try {
        const expiresAtMs = Date.now() + base.free_24h_remaining_seconds * 1000;
        localStorage.setItem(
          STORAGE_KEY_24H,
          JSON.stringify({
            active: true,
            expires_at_ms: expiresAtMs,
            expires_at: new Date(expiresAtMs).toISOString(),
            remaining_seconds: base.free_24h_remaining_seconds,
          })
        );
      } catch (_e) {}
      return base;
    }

    if (local24h.active) {
      base.state = "STATE_3_FREE_24H_ACTIVE";
      base.mode = "free_24h_pass";
      base.label = "24-HOUR FREE ACCESS";
      base.has_free_24h = true;
      base.ad_required = false;
      base.initial_5s_ad_required = false;
      base.free_24h_remaining_seconds = local24h.remainingSeconds;
      base.free_24h_formatted = local24h.formatted;
      return base;
    }

    let firstDlDone = Boolean(base.first_download_completed || base.ad_required);
    try {
      if (localStorage.getItem(STORAGE_KEY_FIRST_DL) === "1") {
        firstDlDone = true;
      }
    } catch (_e) {}

    if (firstDlDone) {
      base.first_download_completed = true;
      base.ad_required = true;
      base.state = "STATE_2_AD_REQUIRED";
      base.label = "Unlock 24 Hours Free";
    }
    return base;
  }

  function syncGlobalFreeAccessBanner(access) {
    if (!access) return;
    const card = document.getElementById("freeAccessStatusCard");
    const timerEl = document.getElementById("globalFreeAccessTimer");
    if (!card) return;

    if (access.has_free_24h && access.free_24h_remaining_seconds > 0) {
      card.hidden = false;
      card.setAttribute("data-access-state", "STATE_3_FREE_24H_ACTIVE");
      if (timerEl) {
        timerEl.setAttribute(
          "data-free-access-seconds",
          String(access.free_24h_remaining_seconds)
        );
        timerEl.textContent =
          access.free_24h_formatted || formatHMS(access.free_24h_remaining_seconds);
      }
      if (window.InstaSaveAccessEngine && window.InstaSaveAccessEngine.refreshTickers) {
        window.InstaSaveAccessEngine.refreshTickers();
      }
    } else {
      card.hidden = true;
      card.setAttribute("data-access-state", access.state || "STATE_1_FIRST_DOWNLOAD");
    }
  }

  function initUnlock24hModal() {
    return { open: () => {}, close: () => {} };
  }

  function initUrlAnalyzer() {
    const unlockModalCtrl = initUnlock24hModal();
    const form = document.getElementById("instagramAnalyzerForm");
    if (!form) return;

    const urlInput = document.getElementById("instagramUrlInput");
    const clearBtn = document.getElementById("clearInputBtn");
    const toolInput = document.getElementById("instagramToolSlug");
    const urlLabel = document.getElementById("instagramUrlLabel");
    const submitBtn = document.getElementById("analyzeSubmitBtn");
    const pasteBtn = document.getElementById("pasteClipboardBtn");
    const statusBox = document.getElementById("analyzerStatusBox");
    const skeletonPanel = document.getElementById("analyzerSkeletonPanel");
    const resultPanel = document.getElementById("analyzerResultPanel");

    const previewContainer = document.getElementById("resPreviewContainer");
    const videoPlayer = document.getElementById("resVideoPlayer");
    const imagePreview = document.getElementById("resImagePreview");
    const playOverlayBtn = document.getElementById("resPreviewPlayOverlay");
    const previewToggleBtn = document.getElementById("resPreviewToggleBtn");
    const fullscreenBtn = document.getElementById("resFullscreenPreviewBtn");
    const actionBtn = document.getElementById("resDownloadActionBtn");

    const progressWrap = document.getElementById("resDownloadProgressWrap");
    const progressBar = document.getElementById("resDownloadProgressBar");
    const progressPct = document.getElementById("resDownloadProgressPct");
    const progressLabel = document.getElementById("resDownloadProgressLabel");
    const progressCircleBar = document.getElementById("resProgressCircleBar");
    const progressThumb = document.getElementById("resProgressThumb");
    const progressFilename = document.getElementById("resProgressFilename");
    const progressSubinfo = document.getElementById("resProgressSubinfo");
    const progressCancelBtn = document.getElementById("resProgressCancelBtn");

    const completedCard = document.getElementById("resCompletedCard");
    const completedThumb = document.getElementById("resCompletedThumb");
    const completedFilename = document.getElementById("resCompletedFilename");
    const completedSubinfo = document.getElementById("resCompletedSubinfo");
    const completedViewBtn = document.getElementById("resCompletedViewBtn");
    const completedDownloadAgainBtn = document.getElementById("resCompletedDownloadAgainBtn");
    const completedNewBtn = document.getElementById("resCompletedNewBtn");

    const formatCards = document.querySelectorAll(".ios-format-card");
    const activeFormatBadge = document.getElementById("resActiveFormatBadge");
    const formatSelector = document.getElementById("resFormatSelector");
    const fmtThumbCard = document.getElementById("resFmtThumbCard");
    const fmtPrimaryTitle = document.getElementById("resFmtPrimaryTitle");
    const fmtPrimarySub = document.getElementById("resFmtPrimarySub");
    let selectedFormat = "original";
    let downloadTimer = null;

    const carouselSection = document.getElementById("resCarouselSection");
    const carouselGrid = document.getElementById("resCarouselGrid");
    const carouselCountBadge = document.getElementById("resCarouselCountBadge");
    const carouselToolbar = document.getElementById("resCarouselToolbar");
    const carouselToolbarTitle = document.getElementById("resCarouselToolbarTitle");
    const carouselToolbarSub = document.getElementById("resCarouselToolbarSub");
    const downloadAllZipBtn = document.getElementById("resDownloadAllZipBtn");
    const downloadAllZipBtnText = document.getElementById("resDownloadAllZipBtnText");
    const carouselNoticeBox = document.getElementById("resCarouselNoticeBox");

    function renderCarouselNotice(type, msg) {
      if (!carouselNoticeBox) return;
      carouselNoticeBox.hidden = false;
      carouselNoticeBox.className =
        type === "error"
          ? "glass-alert glass-alert-danger"
          : type === "warning"
          ? "glass-alert glass-alert-warning"
          : "glass-alert glass-alert-info";
      carouselNoticeBox.textContent = msg;
    }

    function hideCarouselNotice() {
      if (carouselNoticeBox) {
        carouselNoticeBox.hidden = true;
        carouselNoticeBox.textContent = "";
      }
    }

    let activeButtonLabel = submitBtn ? submitBtn.textContent.trim() : "Preview & Download";
    let currentDownloadData = null;
    let currentAccessData = null;
    let isDownloading = false;

    let currentPreviewState = {
      isVideo: false,
      isImage: false,
      previewUrl: "",
      directMediaUrl: "",
      thumbnailUrl: "",
    };

    window.InstaSaveDownloader = {
      onFreeAccessExpired() {
        if (currentAccessData) {
          currentAccessData.has_free_24h = false;
          currentAccessData.free_24h_remaining_seconds = 0;
          currentAccessData.ad_required = true;
          currentAccessData.state = "STATE_4_EXPIRED";
          currentAccessData.label = "24-Hour Access Expired — Ad Required";
          updateActionButtonsForAccess();
        }
      },
    };

    // 1. Interactive Downloader Mode Tabs (Video, Reel, Post, Photo, Profile)
    const modeTabs = document.querySelectorAll("[data-downloader-tab]");
    modeTabs.forEach((tab) => {
      tab.addEventListener("click", () => {
        modeTabs.forEach((t) => {
          t.classList.remove("is-active");
          t.setAttribute("aria-selected", "false");
        });
        tab.classList.add("is-active");
        tab.setAttribute("aria-selected", "true");

        const slug = tab.getAttribute("data-downloader-tab") || "";
        const placeholder = tab.getAttribute("data-placeholder") || "";
        const labelText = tab.getAttribute("data-label") || "";
        const btnText = tab.getAttribute("data-button-text") || "Preview & Download";

        activeButtonLabel = btnText;
        if (toolInput) toolInput.value = slug;
        if (urlInput && placeholder) urlInput.placeholder = placeholder;
        if (urlLabel && labelText) urlLabel.textContent = labelText;
        if (submitBtn && !submitBtn.disabled) submitBtn.textContent = btnText;
      });
    });

    // 2. One-Click Clipboard Paste & Clear Buttons
    function updateClearButtonVisibility() {
      if (!clearBtn || !urlInput) return;
      if (urlInput.value && urlInput.value.trim().length > 0) {
        clearBtn.hidden = false;
      } else {
        clearBtn.hidden = true;
      }
    }

    if (urlInput) {
      urlInput.addEventListener("input", updateClearButtonVisibility);
      urlInput.addEventListener("change", updateClearButtonVisibility);
      updateClearButtonVisibility();
    }

    if (clearBtn && urlInput) {
      clearBtn.addEventListener("click", () => {
        urlInput.value = "";
        clearBtn.hidden = true;
        urlInput.focus();
        hideError();
      });
    }

    if (pasteBtn && urlInput) {
      pasteBtn.addEventListener("click", async () => {
        if (navigator.clipboard && navigator.clipboard.readText) {
          try {
            const clipText = await navigator.clipboard.readText();
            if (clipText && clipText.trim()) {
              urlInput.value = clipText.trim();
              updateClearButtonVisibility();
              urlInput.focus();
              hideError();
            }
          } catch (_err) {
            urlInput.focus();
          }
        } else {
          urlInput.focus();
        }
      });
    }

    // 2b. Truthful Format Selector & Completed Card Controls
    function applySelectedFormat(nextFormat) {
      selectedFormat = nextFormat || "original";
      formatCards.forEach((c) => {
        const isMatch = c.getAttribute("data-format-val") === selectedFormat;
        c.classList.toggle("is-active", isMatch);
        c.setAttribute("aria-checked", isMatch ? "true" : "false");
      });
      if (activeFormatBadge) {
        switch (selectedFormat) {
          case "thumbnail":
            activeFormatBadge.textContent = "Cover Image (JPG)";
            break;
          case "metadata":
            activeFormatBadge.textContent = "Structured JSON Info";
            break;
          default:
            activeFormatBadge.textContent = currentPreviewState.isImage
              ? "Original Resolution (JPG)"
              : "Original HD Stream";
            break;
        }
      }
      updateActionButtonsForAccess();
    }

    if (formatCards && formatCards.length) {
      formatCards.forEach((card) => {
        card.addEventListener("click", () => {
          applySelectedFormat(card.getAttribute("data-format-val") || "original");
        });
        card.addEventListener("keydown", (e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            applySelectedFormat(card.getAttribute("data-format-val") || "original");
          }
        });
      });
    }

    let downloadAbortController = null;

    if (progressCancelBtn) {
      progressCancelBtn.addEventListener("click", () => {
        if (downloadAbortController) {
          downloadAbortController.abort();
          downloadAbortController = null;
        }
        if (downloadTimer) clearInterval(downloadTimer);
        isDownloading = false;
        if (progressWrap) progressWrap.hidden = true;
      });
    }

    if (completedViewBtn) {
      completedViewBtn.addEventListener("click", () => {
        toggleVideoPlayback();
        if (previewContainer) {
          previewContainer.scrollIntoView({ behavior: "smooth", block: "center" });
        }
      });
    }

    if (completedDownloadAgainBtn) {
      completedDownloadAgainBtn.addEventListener("click", () => {
        if (currentDownloadData && currentDownloadData.execute_url) {
          startDirectDownloadWithProgress(currentDownloadData.execute_url);
        }
      });
    }

    if (completedNewBtn) {
      completedNewBtn.addEventListener("click", () => {
        if (urlInput) {
          urlInput.value = "";
          urlInput.focus();
          urlInput.scrollIntoView({ behavior: "smooth", block: "center" });
        }
        if (resultPanel) resultPanel.hidden = true;
        if (completedCard) completedCard.hidden = true;
      });
    }

    // 3. Video Preview Player Controls & Event Binding
    function toggleVideoPlayback() {
      if (!currentPreviewState.isVideo || !videoPlayer) {
        if (currentPreviewState.previewUrl) {
          window.open(currentPreviewState.previewUrl, "_blank", "noopener");
        }
        return;
      }

      if (videoPlayer.paused || videoPlayer.ended) {
        videoPlayer.play().catch(() => {
          if (
            currentPreviewState.directMediaUrl &&
            videoPlayer.src !== currentPreviewState.directMediaUrl
          ) {
            videoPlayer.src = currentPreviewState.directMediaUrl;
            videoPlayer.play().catch(() => {});
          }
        });
      } else {
        videoPlayer.pause();
      }
    }

    if (playOverlayBtn) {
      playOverlayBtn.addEventListener("click", (e) => {
        e.preventDefault();
        toggleVideoPlayback();
      });
    }

    if (previewToggleBtn) {
      previewToggleBtn.addEventListener("click", (e) => {
        e.preventDefault();
        if (currentPreviewState.isVideo) {
          toggleVideoPlayback();
        } else if (currentPreviewState.previewUrl) {
          window.open(currentPreviewState.previewUrl, "_blank", "noopener");
        }
      });
    }

    if (fullscreenBtn) {
      fullscreenBtn.addEventListener("click", (e) => {
        e.preventDefault();
        const targetEl =
          currentPreviewState.isVideo && videoPlayer && !videoPlayer.hidden
            ? videoPlayer
            : previewContainer;
        if (!targetEl) return;

        if (targetEl.requestFullscreen) {
          targetEl.requestFullscreen().catch(() => {});
        } else if (targetEl.webkitEnterFullscreen) {
          targetEl.webkitEnterFullscreen();
        } else if (targetEl.webkitRequestFullscreen) {
          targetEl.webkitRequestFullscreen();
        }
      });
    }

    if (videoPlayer) {
      videoPlayer.addEventListener("play", () => {
        if (previewContainer) previewContainer.classList.add("is-playing");
        if (previewToggleBtn) previewToggleBtn.textContent = "Pause Preview";
        const badge = document.getElementById("resPreviewStatusBadge");
        if (badge) badge.textContent = "PLAYING";
      });

      videoPlayer.addEventListener("pause", () => {
        if (previewContainer) previewContainer.classList.remove("is-playing");
        if (previewToggleBtn && currentPreviewState.isVideo) {
          previewToggleBtn.textContent = "Preview Video";
        }
        const badge = document.getElementById("resPreviewStatusBadge");
        if (badge) badge.textContent = "PAUSED";
      });

      videoPlayer.addEventListener("ended", () => {
        if (previewContainer) previewContainer.classList.remove("is-playing");
        if (previewToggleBtn && currentPreviewState.isVideo) {
          previewToggleBtn.textContent = "Replay Preview";
        }
        const badge = document.getElementById("resPreviewStatusBadge");
        if (badge) badge.textContent = "LIVE PREVIEW";
      });

      videoPlayer.addEventListener("error", () => {
        if (
          currentPreviewState.directMediaUrl &&
          videoPlayer.getAttribute("src") !== currentPreviewState.directMediaUrl
        ) {
          videoPlayer.src = currentPreviewState.directMediaUrl;
        }
      });
    }

    if (imagePreview) {
      imagePreview.addEventListener("error", () => {
        if (
          currentPreviewState.thumbnailUrl &&
          imagePreview.getAttribute("src") !== currentPreviewState.thumbnailUrl
        ) {
          imagePreview.src = currentPreviewState.thumbnailUrl;
        }
      });
    }

    // 4. Clean Direct Download Execution with Circular Progress & Success State
    function setCircleProgress(pct) {
      if (progressPct) progressPct.textContent = `${pct}%`;
      if (progressBar) progressBar.style.width = `${pct}%`;
      if (progressCircleBar) {
        const circumference = 226.19;
        const offset = Math.max(0, circumference - (pct / 100) * circumference);
        progressCircleBar.style.strokeDashoffset = offset;
      }
    }

    async function startDirectDownloadWithProgress(executeUrl, customFilename, customThumb) {
      if (!executeUrl || isDownloading) return;
      isDownloading = true;

      if (completedCard) completedCard.hidden = true;
      if (progressWrap) progressWrap.hidden = false;
      if (progressLabel) progressLabel.textContent = "CONNECTING TO STREAM...";

      const effectiveFormat =
        currentDownloadData && currentDownloadData.content_type === "metadata"
          ? "metadata"
          : selectedFormat;

      let fullFilename;
      if (customFilename) {
        fullFilename = customFilename;
      } else {
        const cleanFilename =
          (currentDownloadData && (currentDownloadData.media_title || currentDownloadData.shortcode)) ||
          "instagram_media";
        let fileExt = ".mp4";
        if (effectiveFormat === "metadata") {
          fileExt = ".json";
        } else if (effectiveFormat === "thumbnail" || currentPreviewState.isImage) {
          fileExt = ".jpg";
        }
        fullFilename = cleanFilename.replace(/[^\w.-]/g, "_") + fileExt;
      }

      if (progressFilename) progressFilename.textContent = fullFilename;
      if (progressSubinfo) {
        let qualityLabel =
          currentDownloadData && currentDownloadData.resolution
            ? currentDownloadData.resolution
            : "Original HD";
        if (effectiveFormat === "metadata") {
          qualityLabel = "Metadata Manifest (JSON)";
        } else if (effectiveFormat === "thumbnail") {
          qualityLabel = "Cover Thumbnail (JPG)";
        }
        progressSubinfo.textContent = `${qualityLabel} • Direct Stream`;
      }
      const thumbSrc = customThumb || currentPreviewState.thumbnailUrl;
      if (progressThumb) {
        if (thumbSrc) {
          progressThumb.src = thumbSrc;
          progressThumb.hidden = false;
        } else {
          progressThumb.hidden = true;
        }
      }

      setCircleProgress(5);

      let finalUrl = executeUrl;
      if (!customFilename && effectiveFormat !== "original") {
        finalUrl += (finalUrl.includes("?") ? "&" : "?") + "format=" + encodeURIComponent(effectiveFormat);
      }

      downloadAbortController = new AbortController();

      try {
        const response = await fetch(finalUrl, {
          signal: downloadAbortController.signal,
          headers: {
            "X-Requested-With": "XMLHttpRequest",
          },
        });

        if (!response.ok) {
          if (response.status === 429) {
            throw new Error("Download rate limit reached. Please wait a moment before downloading again.");
          } else if (response.status === 502 || response.status === 404) {
            throw new Error("Instagram media stream expired or unavailable. Please re-analyze the link.");
          } else {
            throw new Error(`Download stream error (HTTP ${response.status}). Please try again.`);
          }
        }

        const contentLengthHeader = response.headers.get("Content-Length");
        const totalBytes = contentLengthHeader ? parseInt(contentLengthHeader, 10) : 0;
        let receivedBytes = 0;
        let chunks = [];

        if (response.body && response.body.getReader) {
          const reader = response.body.getReader();
          while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            chunks.push(value);
            receivedBytes += value.length;

            if (totalBytes > 0) {
              const pct = Math.min(99, Math.round((receivedBytes / totalBytes) * 100));
              setCircleProgress(pct);
              if (progressLabel) {
                const mbLoaded = (receivedBytes / (1024 * 1024)).toFixed(1);
                const mbTotal = (totalBytes / (1024 * 1024)).toFixed(1);
                progressLabel.textContent = `STREAMING DATA (${mbLoaded} / ${mbTotal} MB)...`;
              }
            } else {
              const mbLoaded = (receivedBytes / (1024 * 1024)).toFixed(1);
              if (progressLabel) progressLabel.textContent = `RECEIVING DATA (${mbLoaded} MB)...`;
              setCircleProgress(Math.min(95, 15 + Math.floor(receivedBytes / 50000)));
            }
          }
        } else {
          setCircleProgress(50);
          if (progressLabel) progressLabel.textContent = "BUFFERING MEDIA STREAM...";
          const blobData = await response.blob();
          chunks = [blobData];
        }

        setCircleProgress(100);
        if (progressLabel) progressLabel.textContent = "DOWNLOAD COMPLETE";

        const contentType = response.headers.get("Content-Type") || (currentPreviewState.isImage ? "image/jpeg" : "video/mp4");
        const blob = chunks[0] instanceof Blob ? chunks[0] : new Blob(chunks, { type: contentType });
        const blobUrl = URL.createObjectURL(blob);

        const link = document.createElement("a");
        link.href = blobUrl;
        link.setAttribute("download", fullFilename);
        link.style.display = "none";
        document.body.appendChild(link);
        link.click();

        setTimeout(() => {
          if (link.parentNode) link.parentNode.removeChild(link);
          URL.revokeObjectURL(blobUrl);
        }, 15000);

        setTimeout(() => {
          isDownloading = false;
          downloadAbortController = null;
          if (progressWrap) progressWrap.hidden = true;
          if (completedCard) {
            completedCard.hidden = false;
            if (completedFilename) completedFilename.textContent = fullFilename;
            if (completedSubinfo) {
              const sizeMb = (blob.size / (1024 * 1024)).toFixed(1);
              const qualityLabel = selectedFormat === "audio" ? "Audio Track" : (currentDownloadData && currentDownloadData.resolution ? currentDownloadData.resolution : "1080p Full HD");
              completedSubinfo.textContent = `${qualityLabel} • ${sizeMb} MB • Saved to Downloads`;
            }
            if (completedThumb) {
              if (thumbSrc) {
                completedThumb.src = thumbSrc;
                completedThumb.hidden = false;
              } else {
                completedThumb.hidden = true;
              }
            }
            completedCard.scrollIntoView({ behavior: "smooth", block: "nearest" });
          }
        }, 650);

      } catch (err) {
        if (err.name === "AbortError") {
          isDownloading = false;
          downloadAbortController = null;
          if (progressWrap) progressWrap.hidden = true;
          return;
        }

        isDownloading = false;
        downloadAbortController = null;
        if (progressWrap) progressWrap.hidden = true;
        renderError(err.message || "Failed to download media file. Please re-analyze the link.");
      }
    }

    if (actionBtn) {
      actionBtn.addEventListener("click", (event) => {
        if (!currentDownloadData) return;
        event.preventDefault();
        try {
          sessionStorage.setItem(
            STORAGE_KEY_LAST_DL,
            JSON.stringify(currentDownloadData)
          );
        } catch (_e) {}
        startDirectDownloadWithProgress(currentDownloadData.execute_url);
      });
    }

    function switchToCarouselItemPreview(item, dl) {
      const isVideo = item.is_video;
      const isImage = !isVideo;
      const previewStreamUrl = item.preview_url || item.thumbnail_url || "";

      currentPreviewState = {
        isVideo,
        isImage,
        previewUrl: previewStreamUrl,
        directMediaUrl: item.direct_media_url || "",
        thumbnailUrl: item.thumbnail_url || "",
      };

      const setText = (id, val) => {
        const el = document.getElementById(id);
        if (el) el.textContent = val || "-";
      };

      setText("resPreviewAspect", item.resolution);
      setText("resResolution", item.resolution);
      setText("resMediaFormat", item.is_video ? "MP4 Video Stream" : "JPEG Original Photo");
      setText("resContentType", item.is_video ? "INSTAGRAM VIDEO" : "INSTAGRAM PHOTO");
      setText("resDuration", item.is_video ? "00:15 (HD)" : "Static Image");

      if (actionBtn) {
        actionBtn.href = item.download_url;
        actionBtn.textContent = `Download Item ${item.index} (${item.filename})`;
      }

      if (previewContainer) {
        previewContainer.classList.remove("is-playing");
        if (item.thumbnail_url) {
          previewContainer.style.backgroundImage = `linear-gradient(180deg, rgba(5, 12, 32, 0.35) 0%, rgba(5, 12, 32, 0.72) 100%), url("${item.thumbnail_url}")`;
          previewContainer.style.backgroundSize = "cover";
          previewContainer.style.backgroundPosition = "center";
        }
      }

      if (isVideo) {
        if (imagePreview) {
          imagePreview.hidden = true;
          imagePreview.removeAttribute("src");
        }
        if (videoPlayer) {
          videoPlayer.pause();
          videoPlayer.hidden = false;
          if (item.thumbnail_url) videoPlayer.poster = item.thumbnail_url;
          else videoPlayer.removeAttribute("poster");
          videoPlayer.src = previewStreamUrl;
          videoPlayer.load();
        }
        if (playOverlayBtn) playOverlayBtn.hidden = false;
        if (previewToggleBtn) {
          previewToggleBtn.hidden = false;
          previewToggleBtn.textContent = "Preview Video";
        }
        setText("resPreviewStatusBadge", "LIVE PREVIEW");
      } else {
        if (videoPlayer) {
          videoPlayer.pause();
          videoPlayer.hidden = true;
          videoPlayer.removeAttribute("src");
        }
        if (imagePreview) {
          imagePreview.hidden = false;
          imagePreview.src = previewStreamUrl || item.thumbnail_url;
        }
        if (playOverlayBtn) playOverlayBtn.hidden = true;
        if (previewToggleBtn) {
          previewToggleBtn.hidden = false;
          previewToggleBtn.textContent = "Preview Photo";
        }
        setText("resPreviewStatusBadge", "HD PHOTO");
      }

      if (previewContainer) {
        previewContainer.scrollIntoView({ behavior: "smooth", block: "center" });
      }
    }

    function populateCarousel(dl) {
      if (!carouselSection || !carouselGrid) return;
      const isCarousel = Boolean(dl.is_carousel && dl.media_items && dl.media_items.length > 1);

      if (!isCarousel) {
        carouselSection.hidden = true;
        carouselGrid.innerHTML = "";
        hideCarouselNotice();
        return;
      }

      carouselSection.hidden = false;
      hideCarouselNotice();

      const items = dl.media_items;
      if (carouselCountBadge) {
        carouselCountBadge.textContent = `${items.length} Items Detected`;
      }
      if (carouselToolbarTitle) {
        carouselToolbarTitle.textContent = "Package All Items";
      }
      if (carouselToolbarSub) {
        carouselToolbarSub.textContent = `Download all ${items.length} photos & videos into a single ZIP archive`;
      }
      if (downloadAllZipBtnText) {
        downloadAllZipBtnText.textContent = `Download All (${items.length} Items ZIP)`;
      }
      if (downloadAllZipBtn) {
        downloadAllZipBtn.disabled = false;
      }

      carouselGrid.innerHTML = "";
      items.forEach((item, idx) => {
        const card = document.createElement("div");
        card.className = "ios-carousel-card" + (idx === 0 ? " is-active" : "");
        card.setAttribute("data-item-index", String(item.index));

        const thumbWrap = document.createElement("div");
        thumbWrap.className = "ios-carousel-card-thumb";
        thumbWrap.setAttribute("role", "button");
        thumbWrap.setAttribute("tabindex", "0");
        thumbWrap.setAttribute("aria-label", `Preview slide ${item.index} of ${items.length}`);

        const typeBadge = document.createElement("span");
        typeBadge.className = "ios-carousel-card-type " + (item.is_video ? "type-video" : "type-photo");
        typeBadge.innerHTML = item.is_video
          ? `<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><polygon points="23 7 16 12 23 17 23 7"></polygon><rect x="1" y="5" width="15" height="14" rx="2" ry="2"></rect></svg> <span>VIDEO</span>`
          : `<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><rect x="3" y="3" width="18" height="18" rx="2" ry="2"></rect><circle cx="8.5" cy="8.5" r="1.5"></circle><polyline points="21 15 16 10 5 21"></polyline></svg> <span>PHOTO</span>`;

        const idxBadge = document.createElement("span");
        idxBadge.className = "ios-carousel-card-idx";
        idxBadge.textContent = `${item.index} of ${items.length}`;

        const img = document.createElement("img");
        img.alt = `Slide ${item.index}`;
        img.loading = "lazy";
        img.src = item.thumbnail_url || item.preview_url || "";
        img.referrerPolicy = "no-referrer";
        img.onerror = () => {
          if (item.thumbnail_url && img.src !== item.thumbnail_url) {
            img.src = item.thumbnail_url;
          }
        };

        const playBadge = document.createElement("div");
        playBadge.className = "ios-carousel-card-play";
        playBadge.innerHTML = item.is_video
          ? `<svg width="18" height="18" viewBox="0 0 24 24" fill="#FFFFFF"><polygon points="8,5 19,12 8,19"></polygon></svg>`
          : `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="#FFFFFF" stroke-width="2.5"><circle cx="11" cy="11" r="8"></circle><line x1="21" y1="21" x2="16.65" y2="16.65"></line><line x1="11" y1="8" x2="11" y2="14"></line><line x1="8" y1="11" x2="14" y2="11"></line></svg>`;

        thumbWrap.appendChild(typeBadge);
        thumbWrap.appendChild(idxBadge);
        thumbWrap.appendChild(img);
        thumbWrap.appendChild(playBadge);

        const activateItem = () => {
          carouselGrid.querySelectorAll(".ios-carousel-card").forEach((c) => c.classList.remove("is-active"));
          card.classList.add("is-active");
          switchToCarouselItemPreview(item, dl);
        };
        thumbWrap.addEventListener("click", activateItem);
        thumbWrap.addEventListener("keydown", (e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            activateItem();
          }
        });

        const cardBody = document.createElement("div");
        cardBody.className = "ios-carousel-card-body";

        const cardMeta = document.createElement("div");
        cardMeta.className = "ios-carousel-card-meta";

        const fn = document.createElement("div");
        fn.className = "ios-carousel-card-filename";
        fn.textContent = item.filename;

        const res = document.createElement("div");
        res.className = "ios-carousel-card-res";
        res.textContent = item.resolution;

        cardMeta.appendChild(fn);
        cardMeta.appendChild(res);

        const dlBtn = document.createElement("a");
        dlBtn.className = "btn-carousel-single-dl";
        dlBtn.href = item.download_url;
        dlBtn.setAttribute("download", item.filename);
        dlBtn.innerHTML = `
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
            <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"></path>
            <polyline points="7 10 12 15 17 10"></polyline>
            <line x1="12" y1="15" x2="12" y2="3"></line>
          </svg>
          <span>Download</span>
        `;
        dlBtn.addEventListener("click", (e) => {
          e.preventDefault();
          startDirectDownloadWithProgress(item.download_url, item.filename, item.thumbnail_url);
        });

        cardBody.appendChild(cardMeta);
        cardBody.appendChild(dlBtn);

        card.appendChild(thumbWrap);
        card.appendChild(cardBody);
        carouselGrid.appendChild(card);
      });
    }

    async function handleDownloadAllZip() {
      if (!currentDownloadData || !currentDownloadData.media_items || isDownloading) return;
      const dl = currentDownloadData;
      const items = dl.media_items;
      if (!items || items.length <= 1) return;

      if (downloadAllZipBtn) downloadAllZipBtn.disabled = true;
      hideCarouselNotice();

      let JSZipLib;
      try {
        if (downloadAllZipBtnText) downloadAllZipBtnText.textContent = "Preparing download...";
        JSZipLib = await getJSZip();
      } catch (err) {
        if (dl.zip_url || dl.execute_url) {
          window.location.href = dl.zip_url || `${dl.execute_url}?zip=1`;
        }
        if (downloadAllZipBtn) downloadAllZipBtn.disabled = false;
        if (downloadAllZipBtnText) downloadAllZipBtnText.textContent = `Download All (${items.length} Items ZIP)`;
        return;
      }

      const zip = new JSZipLib();
      const failedItems = [];
      let succeededCount = 0;

      for (let i = 0; i < items.length; i++) {
        const item = items[i];
        if (downloadAllZipBtnText) {
          downloadAllZipBtnText.textContent = `Downloading ${i + 1} of ${items.length} (${item.filename})...`;
        }
        try {
          const res = await fetch(item.download_url, {
            headers: {
              "X-Requested-With": "XMLHttpRequest",
            },
          });
          if (!res.ok) {
            throw new Error(`HTTP ${res.status}`);
          }
          const blob = await res.blob();
          zip.file(item.filename, blob);
          succeededCount++;
        } catch (fetchErr) {
          failedItems.push(item.filename);
        }
      }

      if (succeededCount === 0) {
        renderCarouselNotice(
          "error",
          "Unable to download carousel media files. Please try downloading items individually or re-analyze the link."
        );
        if (downloadAllZipBtn) downloadAllZipBtn.disabled = false;
        if (downloadAllZipBtnText) {
          downloadAllZipBtnText.textContent = `Download All (${items.length} Items ZIP)`;
        }
        return;
      }

      if (downloadAllZipBtnText) {
        downloadAllZipBtnText.textContent = "Packaging ZIP archive...";
      }

      try {
        const zipBlob = await zip.generateAsync(
          {
            type: "blob",
            compression: "STORE",
          },
          (meta) => {
            if (downloadAllZipBtnText) {
              downloadAllZipBtnText.textContent = `Packaging ZIP (${Math.round(meta.percent)}%)...`;
            }
          }
        );

        const safeCode = (dl.shortcode || "media").replace(/[^\w-]/g, "_");
        const zipFilename = `instagram_${safeCode}_carousel.zip`;
        const blobUrl = URL.createObjectURL(zipBlob);

        const link = document.createElement("a");
        link.href = blobUrl;
        link.download = zipFilename;
        link.style.display = "none";
        document.body.appendChild(link);
        link.click();
        setTimeout(() => {
          if (link.parentNode) link.parentNode.removeChild(link);
          URL.revokeObjectURL(blobUrl);
        }, 15000);

        if (downloadAllZipBtnText) {
          downloadAllZipBtnText.textContent = "Download Complete!";
        }

        if (failedItems.length > 0) {
          renderCarouselNotice(
            "warning",
            `Notice: ${failedItems.length} item (${failedItems.join(", ")}) could not be retrieved. The remaining ${succeededCount} items were successfully packaged into your ZIP.`
          );
        } else {
          renderCarouselNotice(
            "info",
            `All ${succeededCount} media items were packaged into ZIP and downloaded successfully.`
          );
        }
      } catch (zipErr) {
        renderCarouselNotice(
          "error",
          "An error occurred while packaging the ZIP archive. Please download items individually."
        );
      } finally {
        setTimeout(() => {
          if (downloadAllZipBtn) downloadAllZipBtn.disabled = false;
          if (downloadAllZipBtnText) {
            downloadAllZipBtnText.textContent = `Download All (${items.length} Items ZIP)`;
          }
        }, 3000);
      }
    }

    if (downloadAllZipBtn) {
      downloadAllZipBtn.addEventListener("click", (e) => {
        e.preventDefault();
        handleDownloadAllZip();
      });
    }

    // 5. Form Submission -> Asynchronous Fetch API Analysis
    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      if (!urlInput) return;

      const rawUrl = urlInput.value.trim();
      const toolSlug = toolInput ? toolInput.value.trim() : "";

      if (!rawUrl) {
        renderError("Please paste a public Instagram Post, Reel, or Video URL.");
        return;
      }

      setLoading(true);
      hideError();

      try {
        const response = await fetch(form.getAttribute("action") || "/api/downloads/analyze/", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Accept: "application/json",
            "X-CSRFToken": getCsrfToken(),
            "X-Requested-With": "XMLHttpRequest",
          },
          body: JSON.stringify({
            url: rawUrl,
            tool_slug: toolSlug,
          }),
        });

        const data = await response.json();

        if (!response.ok || data.status !== "ok") {
          renderError(
            data.message || "Unable to analyze the provided Instagram URL. Please verify the link is public."
          );
          if (resultPanel) resultPanel.hidden = true;
          return;
        }

        const mergedAccess = reconcileAccessWithLocalState(data.access);
        populateResultPanel(data.download, mergedAccess);
        saveLocalHistoryEntry(data.download);
      } catch (_err) {
        renderError("Network communication error while contacting the media extraction engine.");
      } finally {
        setLoading(false);
      }
    });

    function setLoading(isLoading) {
      if (submitBtn) {
        submitBtn.disabled = isLoading;
        submitBtn.textContent = isLoading ? "Extracting Stream..." : activeButtonLabel;
      }
      if (skeletonPanel) {
        skeletonPanel.hidden = !isLoading;
      }
      if (isLoading && resultPanel) {
        resultPanel.hidden = true;
      }
    }

    function renderError(msg) {
      if (!statusBox) return;
      statusBox.hidden = false;
      statusBox.className = "glass-alert glass-alert-error";
      statusBox.textContent = msg;
    }

    function hideError() {
      if (!statusBox) return;
      statusBox.hidden = true;
      statusBox.textContent = "";
    }

    function updateActionButtonsForAccess() {
      if (!currentDownloadData || !currentAccessData) return;
      const dl = currentDownloadData;
      const access = currentAccessData;

      const accessStatusEl = document.getElementById("resAccessStatus");
      if (accessStatusEl) {
        accessStatusEl.textContent = access.has_free_24h
          ? `24-HOUR FREE ACCESS (${access.free_24h_formatted || "Active"})`
          : access.label || "Ready";
      }

      syncGlobalFreeAccessBanner(access);

      const adNotice = document.getElementById("resAdRequirementNotice");
      if (!actionBtn) return;

      const isMetadata = dl.content_type === "metadata";
      const isVideo = currentPreviewState.isVideo;
      const isImage = currentPreviewState.isImage;

      let baseDownloadLabel = "Download";
      if (isMetadata || selectedFormat === "metadata") {
        baseDownloadLabel = "Download Metadata (JSON)";
      } else if (selectedFormat === "thumbnail") {
        baseDownloadLabel = "Download Cover (JPG)";
      } else if (isVideo) {
        baseDownloadLabel = "Download Video (Original MP4)";
      } else if (isImage) {
        baseDownloadLabel = "Download Photo (JPG)";
      }

      let hrefUrl = dl.execute_url || "#";
      if (hrefUrl !== "#") {
        const eff = isMetadata ? "metadata" : selectedFormat;
        if (eff !== "original") {
          hrefUrl += (hrefUrl.includes("?") ? "&" : "?") + "format=" + encodeURIComponent(eff);
        }
      }

      actionBtn.href = hrefUrl;
      actionBtn.textContent = baseDownloadLabel;
      if (adNotice) adNotice.hidden = true;
    }

    function populateResultPanel(dl, access) {
      if (!resultPanel || !dl) return;
      currentDownloadData = dl;
      currentAccessData = reconcileAccessWithLocalState(access);

      try {
        sessionStorage.setItem(STORAGE_KEY_LAST_DL, JSON.stringify(dl));
      } catch (_e) {}

      if (skeletonPanel) skeletonPanel.hidden = true;
      resultPanel.hidden = false;
      if (progressWrap) progressWrap.hidden = true;
      if (completedCard) completedCard.hidden = true;

      const setText = (id, val) => {
        const el = document.getElementById(id);
        if (el) el.textContent = val || "-";
      };

      setText("resMediaTitle", dl.media_title);
      setText("resContentType", dl.content_type_label);
      setText("resMediaFormat", dl.media_format);
      setText("resResolution", dl.resolution);
      setText("resDuration", dl.duration_label || "00:15 (HD)");
      setText("resFileSize", dl.file_size_label);
      setText("resShortcode", dl.shortcode);
      setText("resAuthorHandle", dl.author_handle);

      const meta = dl.preview_metadata || {};
      setText("resPreviewCodec", meta.video_codec || dl.media_format);
      setText("resPreviewAspect", meta.aspect_ratio || dl.resolution);
      setText("resPreviewShortcode", dl.shortcode);

      const isVideo = Boolean(
        meta.is_video ||
          dl.content_type === "video" ||
          dl.content_type === "reel" ||
          meta.ext === "mp4"
      );
      const isMetadata = dl.content_type === "metadata";
      const isImage = !isVideo && !isMetadata;

      // Reset format selector cards to truthful active default
      selectedFormat = isMetadata ? "metadata" : "original";
      if (fmtThumbCard) {
        fmtThumbCard.hidden = !isVideo || !meta.thumbnail_url;
      }
      if (fmtPrimaryTitle) {
        fmtPrimaryTitle.textContent = isImage ? "Original Photo" : "Original HD";
      }
      if (fmtPrimarySub) {
        fmtPrimarySub.textContent = isImage ? "High-Res JPG" : "MP4 Source Stream";
      }
      if (activeFormatBadge) {
        activeFormatBadge.textContent = isMetadata
          ? "Structured JSON Info"
          : isImage
          ? "Original Resolution (JPG)"
          : "Original HD Stream";
      }
      if (formatCards && formatCards.length) {
        formatCards.forEach((c) => {
          const val = c.getAttribute("data-format-val");
          const isMatch = val === selectedFormat;
          c.classList.toggle("is-active", isMatch);
          c.setAttribute("aria-checked", isMatch ? "true" : "false");
        });
      }

      const previewStreamUrl =
        dl.preview_url ||
        (dl.execute_url
          ? `${dl.execute_url}${dl.execute_url.includes("?") ? "&" : "?"}preview=1`
          : meta.direct_media_url || "");

      currentPreviewState = {
        isVideo,
        isImage,
        previewUrl: previewStreamUrl,
        directMediaUrl: meta.direct_media_url || "",
        thumbnailUrl: meta.thumbnail_url || "",
      };

      if (previewContainer) {
        previewContainer.classList.remove("is-playing");
        if (meta.thumbnail_url) {
          previewContainer.style.backgroundImage = `linear-gradient(180deg, rgba(5, 12, 32, 0.35) 0%, rgba(5, 12, 32, 0.72) 100%), url("${meta.thumbnail_url}")`;
          previewContainer.style.backgroundSize = "cover";
          previewContainer.style.backgroundPosition = "center";
        } else {
          previewContainer.style.backgroundImage = "";
        }
      }

      if (isVideo) {
        if (imagePreview) {
          imagePreview.hidden = true;
          imagePreview.removeAttribute("src");
        }
        if (videoPlayer) {
          videoPlayer.pause();
          videoPlayer.hidden = false;
          if (meta.thumbnail_url) {
            videoPlayer.poster = meta.thumbnail_url;
          } else {
            videoPlayer.removeAttribute("poster");
          }
          videoPlayer.src = previewStreamUrl;
          videoPlayer.load();
        }
        if (playOverlayBtn) playOverlayBtn.hidden = false;
        if (previewToggleBtn) {
          previewToggleBtn.hidden = false;
          previewToggleBtn.textContent = "Preview Video";
        }
        if (fullscreenBtn) fullscreenBtn.hidden = false;
        if (formatSelector) formatSelector.hidden = false;
        setText("resPreviewStatusBadge", "LIVE PREVIEW");
      } else if (isImage) {
        if (videoPlayer) {
          videoPlayer.pause();
          videoPlayer.hidden = true;
          videoPlayer.removeAttribute("src");
        }
        if (imagePreview) {
          imagePreview.hidden = false;
          imagePreview.src = previewStreamUrl || meta.thumbnail_url || meta.direct_media_url || "";
        }
        if (playOverlayBtn) playOverlayBtn.hidden = true;
        if (previewToggleBtn) {
          previewToggleBtn.hidden = false;
          previewToggleBtn.textContent = "Preview Photo";
        }
        if (fullscreenBtn) fullscreenBtn.hidden = false;
        if (formatSelector) formatSelector.hidden = false;
        setText("resPreviewStatusBadge", "HD PHOTO");
      } else {
        if (videoPlayer) {
          videoPlayer.pause();
          videoPlayer.hidden = true;
          videoPlayer.removeAttribute("src");
        }
        if (imagePreview) {
          imagePreview.hidden = true;
          imagePreview.removeAttribute("src");
        }
        if (playOverlayBtn) playOverlayBtn.hidden = true;
        if (previewToggleBtn) {
          previewToggleBtn.hidden = false;
          previewToggleBtn.textContent = "Preview JSON";
        }
        if (fullscreenBtn) fullscreenBtn.hidden = true;
        if (formatSelector) formatSelector.hidden = true;
        setText("resPreviewStatusBadge", "JSON MANIFEST");
      }

      populateCarousel(dl);
      updateActionButtonsForAccess();
      resultPanel.scrollIntoView({ behavior: "smooth", block: "nearest" });
    }

    // Expose load helper for Bulk Queue "Open in Player" action
    window.InstaSaveOpenInPlayer = function (dl, access) {
      if (!dl) return;
      if (urlInput && dl.source_url) {
        urlInput.value = dl.source_url;
        updateClearButtonVisibility();
      }
      populateResultPanel(dl, access || currentAccessData || reconcileAccessWithLocalState(null));
    };

    // 6. Auto-hydrate Result Panel & Trigger Auto-Download when returning from 30s Ad Gate
    const bootstrapEl = document.getElementById("activeDownloadBootstrap");
    if (bootstrapEl && bootstrapEl.textContent) {
      try {
        const payload = JSON.parse(bootstrapEl.textContent);
        if (payload && payload.download) {
          const mergedAccess = reconcileAccessWithLocalState(payload.access);
          populateResultPanel(payload.download, mergedAccess);
          if (payload.auto_download && payload.download.execute_url) {
            setTimeout(() => {
              startDirectDownloadWithProgress(payload.download.execute_url, null, null);
            }, 350);
          }
          return;
        }
      } catch (_err) {
        // Ignore malformed bootstrap JSON
      }
    }

    // Also support Cloudflare static edge return (?unlocked_24h=1, ?auto_download=1, or ?url=...)
    try {
      const params = new URLSearchParams(window.location.search);
      const queryUrl = params.get("url");
      if (queryUrl && urlInput && !urlInput.value) {
        urlInput.value = queryUrl;
        updateClearButtonVisibility();
        setTimeout(() => {
          if (typeof form.requestSubmit === "function") form.requestSubmit();
          else form.dispatchEvent(new Event("submit", { cancelable: true }));
        }, 250);
      }

      if (params.get("unlocked_24h") === "1" || params.get("auto_download") === "1") {
        const localAccess = reconcileAccessWithLocalState(null);
        syncGlobalFreeAccessBanner(localAccess);

        const savedDlRaw = sessionStorage.getItem(STORAGE_KEY_LAST_DL);
        if (savedDlRaw) {
          const savedDl = JSON.parse(savedDlRaw);
          if (savedDl && savedDl.execute_url) {
            if (urlInput && savedDl.source_url && !urlInput.value) {
              urlInput.value = savedDl.source_url;
            }
            populateResultPanel(savedDl, localAccess);
            if (params.get("auto_download") === "1") {
              setTimeout(() => {
                startDirectDownloadWithProgress(savedDl.execute_url, null, null);
              }, 350);
            }
          }
        }
      }
    } catch (_e) {}
  }

  function initBulkQueue() {
    const singleBtn = document.getElementById("modeSingleBtn");
    const bulkBtn = document.getElementById("modeBulkBtn");
    const singleWrap = document.getElementById("singleAnalyzerWrap");
    const bulkWrap = document.getElementById("bulkAnalyzerWrap");
    const textarea = document.getElementById("bulkUrlsTextarea");
    const countBadge = document.getElementById("bulkCountBadge");
    const clearBtn = document.getElementById("bulkClearBtn");
    const analyzeBtn = document.getElementById("bulkAnalyzeBtn");
    const zipBtn = document.getElementById("bulkDownloadZipBtn");
    const statusBox = document.getElementById("bulkStatusBox");
    const queueList = document.getElementById("bulkQueueList");

    if (!textarea || !analyzeBtn || !queueList) return;

    const MAX_BULK_URLS = 5;
    let bulkResults = [];
    let isBulkRunning = false;

    function switchMode(mode) {
      const isBulk = mode === "bulk";
      if (singleBtn) {
        singleBtn.classList.toggle("is-active", !isBulk);
        singleBtn.setAttribute("aria-selected", !isBulk ? "true" : "false");
      }
      if (bulkBtn) {
        bulkBtn.classList.toggle("is-active", isBulk);
        bulkBtn.setAttribute("aria-selected", isBulk ? "true" : "false");
      }
      if (singleWrap) singleWrap.hidden = isBulk;
      if (bulkWrap) bulkWrap.hidden = !isBulk;
    }

    if (singleBtn) singleBtn.addEventListener("click", () => switchMode("single"));
    if (bulkBtn) bulkBtn.addEventListener("click", () => switchMode("bulk"));

    function parseUrls() {
      const raw = textarea.value || "";
      const seen = new Set();
      const lines = [];
      raw.split(/\r?\n/).forEach((line) => {
        const trimmed = line.trim();
        if (trimmed && !seen.has(trimmed)) {
          seen.add(trimmed);
          lines.push(trimmed);
        }
      });
      return lines;
    }

    function updateCounter() {
      const urls = parseUrls();
      if (countBadge) {
        countBadge.textContent = `${urls.length} / ${MAX_BULK_URLS} URLs`;
        countBadge.style.color = urls.length > MAX_BULK_URLS ? "var(--alert-danger-text)" : "";
      }
    }

    function showBulkStatus(type, msg) {
      if (!statusBox) return;
      statusBox.hidden = false;
      statusBox.className =
        type === "error"
          ? "glass-alert glass-alert-error"
          : type === "warning"
          ? "glass-alert glass-alert-warning"
          : "glass-alert glass-alert-info";
      statusBox.textContent = msg;
    }

    function hideBulkStatus() {
      if (!statusBox) return;
      statusBox.hidden = true;
      statusBox.textContent = "";
    }

    textarea.addEventListener("input", updateCounter);
    updateCounter();

    if (clearBtn) {
      clearBtn.addEventListener("click", () => {
        if (isBulkRunning) return;
        textarea.value = "";
        bulkResults = [];
        queueList.replaceChildren();
        if (zipBtn) zipBtn.hidden = true;
        hideBulkStatus();
        updateCounter();
      });
    }

    function renderRow(rowState) {
      const card = document.createElement("div");
      card.className = "bulk-row-card";

      const info = document.createElement("div");
      info.style.minWidth = "0";

      const title = document.createElement("div");
      title.style.fontWeight = "600";
      title.style.fontSize = "0.9rem";
      title.style.color = "var(--text-primary)";
      title.style.overflow = "hidden";
      title.style.textOverflow = "ellipsis";
      title.style.whiteSpace = "nowrap";
      title.textContent = rowState.download
        ? rowState.download.media_title || rowState.download.shortcode
        : rowState.url;

      const sub = document.createElement("div");
      sub.style.fontSize = "0.78rem";
      sub.style.color = rowState.status === "error" ? "var(--alert-danger-text)" : "var(--text-muted)";
      sub.style.marginTop = "2px";
      sub.textContent = rowState.detail || rowState.url;

      info.appendChild(title);
      info.appendChild(sub);

      const rightWrap = document.createElement("div");
      rightWrap.style.display = "flex";
      rightWrap.style.alignItems = "center";
      rightWrap.style.gap = "8px";
      rightWrap.style.flexWrap = "wrap";

      const pill = document.createElement("span");
      pill.className = "bulk-status-pill";
      if (rowState.status === "ready") pill.classList.add("is-ready");
      else if (rowState.status === "error") pill.classList.add("is-error");
      else if (rowState.status === "loading") pill.classList.add("is-loading");
      pill.textContent =
        rowState.status === "ready"
          ? "Ready"
          : rowState.status === "error"
          ? "Blocked / Error"
          : rowState.status === "loading"
          ? "Analyzing..."
          : "Queued";
      rightWrap.appendChild(pill);

      if (rowState.status === "ready" && rowState.download && rowState.download.execute_url) {
        const dlLink = document.createElement("a");
        dlLink.href = rowState.download.execute_url;
        dlLink.className = "btn-glass btn-primary btn-sm";
        dlLink.textContent = rowState.download.is_carousel ? "Download Slide 1" : "Download";
        dlLink.setAttribute("download", "");
        rightWrap.appendChild(dlLink);

        if (typeof window.InstaSaveOpenInPlayer === "function") {
          const previewBtn = document.createElement("button");
          previewBtn.type = "button";
          previewBtn.className = "btn-glass btn-sm";
          previewBtn.textContent = "Preview";
          previewBtn.addEventListener("click", () => {
            switchMode("single");
            window.InstaSaveOpenInPlayer(rowState.download, rowState.access);
          });
          rightWrap.appendChild(previewBtn);
        }
      }

      card.appendChild(info);
      card.appendChild(rightWrap);
      return card;
    }

    function rerenderQueue(rows) {
      queueList.replaceChildren();
      rows.forEach((row) => queueList.appendChild(renderRow(row)));
    }

    analyzeBtn.addEventListener("click", async () => {
      if (isBulkRunning) return;
      const urls = parseUrls();
      if (!urls.length) {
        showBulkStatus("error", "Paste 1 to 5 public Instagram URLs (one per line) to analyze.");
        return;
      }
      if (urls.length > MAX_BULK_URLS) {
        showBulkStatus(
          "error",
          `Rate-limit safeguard: maximum ${MAX_BULK_URLS} URLs per batch. You entered ${urls.length}.`
        );
        return;
      }

      hideBulkStatus();
      isBulkRunning = true;
      analyzeBtn.disabled = true;
      analyzeBtn.textContent = "Analyzing Batch...";
      if (clearBtn) clearBtn.disabled = true;
      if (zipBtn) zipBtn.hidden = true;

      const rows = urls.map((u) => ({
        url: u,
        status: "queued",
        detail: "Waiting in rate-limit-safe queue...",
        download: null,
        access: null,
      }));
      rerenderQueue(rows);
      bulkResults = [];

      for (let i = 0; i < rows.length; i++) {
        rows[i].status = "loading";
        rows[i].detail = "Extracting public media stream...";
        rerenderQueue(rows);

        try {
          const res = await fetch("/api/downloads/analyze/", {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Accept: "application/json",
              "X-CSRFToken": getCsrfToken(),
              "X-Requested-With": "XMLHttpRequest",
            },
            body: JSON.stringify({ url: rows[i].url, tool_slug: "" }),
          });
          const data = await res.json();
          if (!res.ok || data.status !== "ok" || !data.download) {
            rows[i].status = "error";
            rows[i].detail = data.message || `HTTP ${res.status}: Unable to resolve public media.`;
          } else {
            rows[i].status = "ready";
            rows[i].download = data.download;
            rows[i].access = data.access;
            rows[i].detail = `${data.download.content_type_label} \u2022 ${data.download.resolution} \u2022 ${data.download.file_size_label}`;
            bulkResults.push(data.download);
            saveLocalHistoryEntry(data.download);
          }
        } catch (_err) {
          rows[i].status = "error";
          rows[i].detail = "Network timeout or upstream connection error.";
        }
        rerenderQueue(rows);
      }

      isBulkRunning = false;
      analyzeBtn.disabled = false;
      analyzeBtn.textContent = "Analyze Batch";
      if (clearBtn) clearBtn.disabled = false;

      if (bulkResults.length > 0) {
        if (zipBtn) {
          zipBtn.hidden = false;
          zipBtn.textContent = `Download Ready ZIP (${bulkResults.length})`;
        }
        showBulkStatus(
          bulkResults.length === rows.length ? "info" : "warning",
          `Batch finished: ${bulkResults.length} of ${rows.length} URLs ready for download.`
        );
      } else {
        showBulkStatus("error", "No items in this batch could be resolved. Ensure links are public.");
      }
    });

    if (zipBtn) {
      zipBtn.addEventListener("click", async () => {
        if (!bulkResults.length || isBulkRunning) return;
        zipBtn.disabled = true;
        zipBtn.textContent = "Preparing ZIP...";

        try {
          const JSZipLib = await getJSZip();
          const zip = new JSZipLib();
          let okCount = 0;
          const failed = [];

          for (let i = 0; i < bulkResults.length; i++) {
            const dl = bulkResults[i];
            zipBtn.textContent = `Fetching ${i + 1} of ${bulkResults.length}...`;
            const targetUrl =
              dl.is_carousel && dl.media_items && dl.media_items.length
                ? dl.media_items[0].download_url
                : dl.execute_url;
            const ext =
              dl.content_type === "metadata"
                ? ".json"
                : dl.content_type === "photo" || dl.content_type === "image" || dl.content_type === "profile"
                ? ".jpg"
                : ".mp4";
            const safeCode = (dl.shortcode || `item_${i + 1}`).replace(/[^\w-]/g, "_");
            const filename = `${String(i + 1).padStart(2, "0")}_${safeCode}${ext}`;

            try {
              const resp = await fetch(targetUrl, {
                headers: { "X-Requested-With": "XMLHttpRequest" },
              });
              if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
              const blob = await resp.blob();
              zip.file(filename, blob);
              okCount++;
            } catch (_e) {
              failed.push(safeCode);
            }
          }

          if (okCount === 0) {
            showBulkStatus("error", "Failed to fetch batch media streams for ZIP packaging.");
          } else {
            zipBtn.textContent = "Packaging ZIP...";
            const zipBlob = await zip.generateAsync({ type: "blob", compression: "STORE" });
            triggerBlobDownload(zipBlob, "instasave_bulk_batch.zip");
            showBulkStatus(
              failed.length ? "warning" : "info",
              failed.length
                ? `Packaged ${okCount} items into instasave_bulk_batch.zip (${failed.length} failed).`
                : `Downloaded ${okCount} items in instasave_bulk_batch.zip.`
            );
          }
        } catch (_err) {
          showBulkStatus("error", "Unable to build batch ZIP archive. Try individual item links.");
        } finally {
          zipBtn.disabled = false;
          zipBtn.textContent = `Download Ready ZIP (${bulkResults.length})`;
        }
      });
    }
  }

  function initLocalHistoryControls() {
    renderLocalHistoryViews();
    const clearHome = document.getElementById("clearLocalHistoryHomeBtn");
    const clearPage = document.getElementById("clearLocalHistoryBtn");
    if (clearHome) clearHome.addEventListener("click", clearAllLocalHistory);
    if (clearPage) clearPage.addEventListener("click", clearAllLocalHistory);
  }

  document.addEventListener("DOMContentLoaded", () => {
    initLocalHistoryControls();
    initUrlAnalyzer();
    initBulkQueue();
  });
})();
