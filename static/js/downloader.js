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

  function getCsrfToken() {
    const input = document.querySelector('input[name="csrfmiddlewaretoken"]');
    if (input && input.value) return input.value;
    const match = document.cookie.match(/(?:^|;\s*)csrftoken=([^;]+)/);
    return match ? decodeURIComponent(match[1]) : "";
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
    let selectedFormat = "1080p";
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

    // 2b. iOS Format Selector & Completed Card Controls
    if (formatCards && formatCards.length) {
      formatCards.forEach((card) => {
        card.addEventListener("click", () => {
          formatCards.forEach((c) => {
            c.classList.remove("is-active");
            c.setAttribute("aria-checked", "false");
          });
          card.classList.add("is-active");
          card.setAttribute("aria-checked", "true");

          selectedFormat = card.getAttribute("data-format-val") || "1080p";
          if (activeFormatBadge) {
            switch (selectedFormat) {
              case "1080p":
                activeFormatBadge.textContent = "MP4 • 1080p Full HD";
                break;
              case "720p":
                activeFormatBadge.textContent = "MP4 • 720p HD";
                break;
              case "360p":
                activeFormatBadge.textContent = "MP4 • 360p SD";
                break;
              case "audio":
                activeFormatBadge.textContent = "AAC/MP3 • Clean Audio";
                break;
            }
          }
          updateActionButtonsForAccess();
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

      let fullFilename;
      if (customFilename) {
        fullFilename = customFilename;
      } else {
        const cleanFilename = (currentDownloadData && (currentDownloadData.media_title || currentDownloadData.shortcode)) || "instagram_media";
        const fileExt = selectedFormat === "audio" ? ".mp3" : (currentPreviewState.isImage ? ".jpg" : ".mp4");
        fullFilename = cleanFilename.replace(/[^\w.-]/g, "_") + fileExt;
      }

      if (progressFilename) progressFilename.textContent = fullFilename;
      if (progressSubinfo) {
        const qualityLabel = selectedFormat === "audio" ? "Audio (320kbps)" : (currentDownloadData && currentDownloadData.resolution ? currentDownloadData.resolution : "1080p Full HD");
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
      if (!customFilename) {
        if (selectedFormat === "audio") {
          finalUrl += (finalUrl.includes("?") ? "&" : "?") + "format=audio";
        } else if (selectedFormat !== "1080p") {
          finalUrl += (finalUrl.includes("?") ? "&" : "?") + "quality=" + selectedFormat;
        }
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
      } catch (_err) {
        renderError("Network communication error while contacting the media extraction engine.");
      } finally {
        setLoading(false);
      }
    });

    function setLoading(isLoading) {
      if (!submitBtn) return;
      submitBtn.disabled = isLoading;
      submitBtn.textContent = isLoading ? "Extracting Stream..." : activeButtonLabel;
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
      if (isMetadata) {
        baseDownloadLabel = "Download JSON";
      } else if (selectedFormat === "audio") {
        baseDownloadLabel = "Download Audio (MP3)";
      } else if (isVideo) {
        baseDownloadLabel = `Download Video (${selectedFormat.toUpperCase()} MP4)`;
      } else if (isImage) {
        baseDownloadLabel = "Download Photo (JPG)";
      }

      actionBtn.href = dl.execute_url;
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

      resultPanel.hidden = false;
      if (progressWrap) progressWrap.hidden = true;
      if (completedCard) completedCard.hidden = true;

      // Reset format selector cards to 1080p active default
      selectedFormat = "1080p";
      if (activeFormatBadge) activeFormatBadge.textContent = "MP4 • 1080p Full HD";
      if (formatCards && formatCards.length) {
        formatCards.forEach((c) => {
          const val = c.getAttribute("data-format-val");
          const is1080 = val === "1080p";
          c.classList.toggle("is-active", is1080);
          c.setAttribute("aria-checked", is1080 ? "true" : "false");
        });
      }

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
        if (formatSelector) formatSelector.hidden = true;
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
              startDirectDownloadWithProgress(
                payload.download.execute_url,
                !mergedAccess.has_free_24h
              );
            }, 350);
          }
          return;
        }
      } catch (_err) {
        // Ignore malformed bootstrap JSON
      }
    }

    // Also support Cloudflare static edge return (?unlocked_24h=1 or ?auto_download=1)
    try {
      const params = new URLSearchParams(window.location.search);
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
                startDirectDownloadWithProgress(savedDl.execute_url, false);
              }, 350);
            }
          }
        }
      }
    } catch (_e) {}
  }

  document.addEventListener("DOMContentLoaded", initUrlAnalyzer);
})();
