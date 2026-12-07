/**
 * INSTASAVE HUB — Futuristic iOS-Inspired Visual Engine & Interactive UI Controller
 * Features subtle atmospheric blue/indigo light motes, smooth scroll reveal,
 * live 24-hour free access countdown ticker, and native PWA installation.
 */
(function () {
  "use strict";

  const reducedMotionQuery = window.matchMedia("(prefers-reduced-motion: reduce)");
  const STORAGE_KEY_24H = "instasave_24h_access";
  const STORAGE_KEY_THEME = "instasave_theme";
  const STORAGE_KEY_LANG = "instasave_lang";

  const I18N_DICTIONARY = {
    en: {
      heroLead: "Save public Instagram videos, reels, photos, carousels, and profile avatars \u2014 quickly, securely, and in original quality.",
    },
    es: {
      heroLead: "Guarda videos, reels, fotos, carruseles y avatares p\u00fablicos de Instagram \u2014 r\u00e1pido, seguro y en calidad original.",
    },
    fr: {
      heroLead: "Enregistrez des vid\u00e9os, reels, photos, carrousels et avatars publics Instagram \u2014 rapidement, s\u00fbrement et en qualit\u00e9 d'origine.",
    },
    de: {
      heroLead: "Speichere \u00f6ffentliche Instagram-Videos, Reels, Fotos, Karussells und Profilbilder \u2014 schnell, sicher und in Originalqualit\u00e4t.",
    },
    pt: {
      heroLead: "Salve v\u00eddeos, reels, fotos, carross\u00e9is e avatares p\u00fablicos do Instagram \u2014 com rapidez, seguran\u00e7a e qualidade original.",
    },
  };

  const LANG_FULL_NAMES = {
    en: "English (US)",
    es: "Espa\u00f1ol",
    fr: "Fran\u00e7ais",
    de: "Deutsch",
    pt: "Portugu\u00eas",
  };

  function initScrollReveal() {
    const items = document.querySelectorAll(".reveal-item");
    if (!items.length) return;

    if (reducedMotionQuery.matches || !("IntersectionObserver" in window)) {
      items.forEach((el) => el.classList.add("is-visible"));
      return;
    }

    const observer = new IntersectionObserver(
      (entries) => {
        entries.forEach((entry) => {
          if (entry.isIntersecting) {
            entry.target.classList.add("is-visible");
            observer.unobserve(entry.target);
          }
        });
      },
      { threshold: 0.1, rootMargin: "0px 0px -24px 0px" }
    );

    items.forEach((el) => observer.observe(el));
  }

  function initAmbientParticles() {
    const canvas = document.getElementById("ambientParticleCanvas");
    if (!canvas) return;

    // Completely disable particle canvas loop on mobile (<=768px) and reduced motion
    if (window.innerWidth <= 768 || reducedMotionQuery.matches) {
      canvas.style.display = "none";
      return;
    }

    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    let width = (canvas.width = window.innerWidth);
    let height = (canvas.height = window.innerHeight);
    let animFrameId = null;
    let isPaused = false;

    let resizeTimer = null;
    window.addEventListener(
      "resize",
      () => {
        if (resizeTimer) clearTimeout(resizeTimer);
        resizeTimer = setTimeout(() => {
          if (window.innerWidth <= 768) {
            canvas.style.display = "none";
            if (animFrameId) {
              cancelAnimationFrame(animFrameId);
              animFrameId = null;
            }
            return;
          }
          canvas.style.display = "block";
          width = canvas.width = window.innerWidth;
          height = canvas.height = window.innerHeight;
          if (!animFrameId && !isPaused) {
            drawScene();
          }
        }, 200);
      },
      { passive: true }
    );

    // Pause animation when tab is in background to conserve mobile battery & GPU
    document.addEventListener("visibilitychange", () => {
      if (document.hidden) {
        isPaused = true;
        if (animFrameId) {
          cancelAnimationFrame(animFrameId);
          animFrameId = null;
        }
      } else {
        if (isPaused && window.innerWidth > 768 && !reducedMotionQuery.matches) {
          isPaused = false;
          drawScene();
        }
      }
    });

    const count = Math.min(24, Math.max(12, Math.floor((width * height) / 64000)));
    const palette = [
      "rgba(96, 165, 250, 0.32)",
      "rgba(59, 130, 246, 0.25)",
      "rgba(129, 140, 248, 0.24)",
      "rgba(248, 250, 252, 0.28)",
    ];

    const motes = Array.from({ length: count }, (_, idx) => ({
      x: Math.random() * width,
      y: Math.random() * height,
      r: 0.8 + Math.random() * 1.4,
      vx: (Math.random() - 0.5) * 0.16,
      vy: (Math.random() - 0.5) * 0.16,
      phase: Math.random() * Math.PI * 2,
      color: palette[idx % palette.length],
    }));

    function drawScene() {
      if (isPaused || window.innerWidth <= 768 || reducedMotionQuery.matches) return;
      ctx.clearRect(0, 0, width, height);

      for (let i = 0; i < motes.length; i++) {
        const m = motes[i];
        m.x += m.vx;
        m.y += m.vy;
        m.phase += 0.012;

        if (m.x < 0) m.x = width;
        if (m.x > width) m.x = 0;
        if (m.y < 0) m.y = height;
        if (m.y > height) m.y = 0;

        const radius = Math.max(0.5, m.r + Math.sin(m.phase) * 0.3);
        ctx.beginPath();
        ctx.arc(m.x, m.y, radius, 0, Math.PI * 2);
        ctx.fillStyle = m.color;
        ctx.fill();
      }

      animFrameId = requestAnimationFrame(drawScene);
    }

    drawScene();
  }

  function initFeatureCardPreviews() {
    const navLinks = document.querySelectorAll(".nav-links .nav-link");
    navLinks.forEach((link) => {
      link.addEventListener("click", () => {
        navLinks.forEach((l) => l.classList.remove("is-current"));
        link.classList.add("is-current");
      });
    });
  }

  function initMobileDrawer() {
    const toggleBtn = document.getElementById("mobileMenuToggle");
    const drawer = document.getElementById("mobileDrawer");
    if (!toggleBtn || !drawer) return;

    function closeDrawer() {
      drawer.classList.remove("is-open");
      toggleBtn.setAttribute("aria-expanded", "false");
      document.body.classList.remove("nav-drawer-open");
    }

    toggleBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      const isOpen = drawer.classList.toggle("is-open");
      toggleBtn.setAttribute("aria-expanded", isOpen ? "true" : "false");
      document.body.classList.toggle("nav-drawer-open", isOpen);
    });

    drawer.querySelectorAll("a").forEach((link) => {
      link.addEventListener("click", closeDrawer);
    });

    // Close on outside tap or touch
    document.addEventListener("click", (e) => {
      if (drawer.classList.contains("is-open") && !drawer.contains(e.target) && !toggleBtn.contains(e.target)) {
        closeDrawer();
      }
    });

    // Close on Escape key
    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape" && drawer.classList.contains("is-open")) {
        closeDrawer();
      }
    });
  }

  function formatDurationHMS(totalSeconds) {
    const clamped = Math.max(0, Math.floor(totalSeconds));
    const hours = String(Math.floor(clamped / 3600)).padStart(2, "0");
    const minutes = String(Math.floor((clamped % 3600) / 60)).padStart(2, "0");
    const seconds = String(clamped % 60).padStart(2, "0");
    return `${hours}:${minutes}:${seconds}`;
  }

  let freeAccessIntervalId = null;

  function handleFreeAccessExpired() {
    const statusCard = document.getElementById("freeAccessStatusCard");
    if (statusCard) {
      statusCard.hidden = true;
      statusCard.setAttribute("data-access-state", "STATE_4_EXPIRED");
    }
    try {
      localStorage.removeItem(STORAGE_KEY_24H);
      document.cookie = "insave_free_until=0; path=/; max-age=0; SameSite=Lax";
    } catch (_err) {
      // Ignore storage errors
    }
    if (
      window.InstaSaveDownloader &&
      typeof window.InstaSaveDownloader.onFreeAccessExpired === "function"
    ) {
      window.InstaSaveDownloader.onFreeAccessExpired();
    }
    fetch("/ads/access-status/", { headers: { Accept: "application/json" } }).catch(() => {});
  }

  function initFreeAccessTickers() {
    if (freeAccessIntervalId) {
      clearInterval(freeAccessIntervalId);
      freeAccessIntervalId = null;
    }

    const statusCard = document.getElementById("freeAccessStatusCard");
    const globalTimer = document.getElementById("globalFreeAccessTimer");

    // Hydrate from localStorage if 24h access was unlocked on edge/client
    try {
      const raw = localStorage.getItem(STORAGE_KEY_24H);
      if (raw) {
        const parsed = JSON.parse(raw);
        const expiresAtMs = Number(parsed.expires_at_ms || Date.parse(parsed.expires_at || ""));
        if (!isNaN(expiresAtMs) && expiresAtMs > Date.now()) {
          const remSec = Math.max(1, Math.floor((expiresAtMs - Date.now()) / 1000));
          if (statusCard) {
            statusCard.hidden = false;
            statusCard.setAttribute("data-access-state", "STATE_3_FREE_24H_ACTIVE");
          }
          if (globalTimer) {
            globalTimer.setAttribute("data-free-access-seconds", String(remSec));
            globalTimer.textContent = formatDurationHMS(remSec);
          }
        } else {
          localStorage.removeItem(STORAGE_KEY_24H);
        }
      }
    } catch (_e) {}

    const tickers = Array.from(document.querySelectorAll("[data-free-access-seconds]"));
    if (!tickers.length) return;

    let maxRemaining = 0;
    tickers.forEach((el) => {
      const val = parseInt(el.getAttribute("data-free-access-seconds") || "0", 10);
      if (!isNaN(val) && val > maxRemaining) {
        maxRemaining = val;
      }
    });

    if (maxRemaining <= 0) return;

    let remaining = maxRemaining;
    freeAccessIntervalId = setInterval(() => {
      remaining = Math.max(0, remaining - 1);
      const formatted = formatDurationHMS(remaining);
      tickers.forEach((el) => {
        el.setAttribute("data-free-access-seconds", String(remaining));
        el.textContent = formatted;
      });

      if (remaining <= 0) {
        clearInterval(freeAccessIntervalId);
        freeAccessIntervalId = null;
        handleFreeAccessExpired();
      }
    }, 1000);
  }

  window.InstaSaveAccessEngine = {
    refreshTickers: initFreeAccessTickers,
  };

  function initFaqAccordion() {
    const questionButtons = document.querySelectorAll(".faq-question-btn");
    questionButtons.forEach((btn) => {
      btn.addEventListener("click", () => {
        const row = btn.closest(".faq-row");
        if (!row) return;
        const isExpanded = row.classList.contains("is-expanded");

        // Close other rows for clean single-expanded iOS accordion
        document.querySelectorAll(".faq-row.is-expanded").forEach((other) => {
          if (other !== row) {
            other.classList.remove("is-expanded");
            const otherBtn = other.querySelector(".faq-question-btn");
            if (otherBtn) otherBtn.setAttribute("aria-expanded", "false");
          }
        });

        if (isExpanded) {
          row.classList.remove("is-expanded");
          btn.setAttribute("aria-expanded", "false");
        } else {
          row.classList.add("is-expanded");
          btn.setAttribute("aria-expanded", "true");
        }
      });
    });
  }

  function initContentTypeSelector() {
    const cards = document.querySelectorAll(".content-type-card");
    const toolSlugInput = document.getElementById("instagramToolSlug");
    const urlInput = document.getElementById("instagramUrlInput");

    cards.forEach((card) => {
      card.addEventListener("click", () => {
        cards.forEach((c) => {
          c.classList.remove("is-active");
          c.setAttribute("aria-selected", "false");
        });
        card.classList.add("is-active");
        card.setAttribute("aria-selected", "true");

        const slug = card.getAttribute("data-tool-slug");
        const placeholder = card.getAttribute("data-placeholder");
        if (toolSlugInput && slug) {
          toolSlugInput.value = slug;
        }
        if (urlInput && placeholder) {
          urlInput.placeholder = placeholder;
          urlInput.focus();
        }
      });
    });
  }

  function initThemeToggle() {
    const desktopBtn = document.getElementById("themeToggleBtn");
    const mobileBtn = document.getElementById("themeToggleMobileBtn");
    const root = document.documentElement;

    function getCurrentTheme() {
      const attr = root.getAttribute("data-theme");
      if (attr === "dark" || attr === "light") return attr;
      try {
        const stored = localStorage.getItem(STORAGE_KEY_THEME);
        if (stored === "dark" || stored === "light") return stored;
      } catch (e) {}
      return "light";
    }

    function applyTheme(nextTheme, persist) {
      const normalized = nextTheme === "dark" ? "dark" : "light";
      root.setAttribute("data-theme", normalized);
      root.style.colorScheme = normalized;

      const themeMeta = document.querySelector('meta[name="theme-color"]');
      if (themeMeta) {
        themeMeta.setAttribute("content", normalized === "dark" ? "#0b1120" : "#007AFF");
      }

      if (desktopBtn) {
        desktopBtn.setAttribute("aria-pressed", normalized === "dark" ? "true" : "false");
        desktopBtn.setAttribute(
          "title",
          normalized === "dark" ? "Switch to Light Theme" : "Switch to Dark Theme"
        );
      }

      if (mobileBtn) {
        mobileBtn.setAttribute("aria-pressed", normalized === "dark" ? "true" : "false");
        const labelSpan = mobileBtn.querySelector("span");
        if (labelSpan) {
          labelSpan.textContent =
            normalized === "dark" ? "Switch to Light Theme" : "Switch to Dark Theme";
        }
      }

      if (persist) {
        try {
          localStorage.setItem(STORAGE_KEY_THEME, normalized);
        } catch (e) {}
      }
    }

    applyTheme(getCurrentTheme(), false);

    function toggleTheme() {
      const current = getCurrentTheme();
      applyTheme(current === "dark" ? "light" : "dark", true);
    }

    if (desktopBtn) {
      desktopBtn.addEventListener("click", toggleTheme);
    }
    if (mobileBtn) {
      mobileBtn.addEventListener("click", toggleTheme);
    }
  }

  function initLanguageDropdown() {
    const menus = [
      {
        btn: document.getElementById("langSelectorBtn"),
        dropdown: document.getElementById("langDropdown"),
        label: document.getElementById("currentLangLabel"),
        mode: "short",
      },
      {
        btn: document.getElementById("footerLangSelectorBtn"),
        dropdown: document.getElementById("footerLangDropdown"),
        label: document.getElementById("footerCurrentLangLabel"),
        mode: "full",
      },
    ].filter((m) => m.btn && m.dropdown);

    if (!menus.length) return;

    function applyLanguage(langCode, persist) {
      const safeCode = I18N_DICTIONARY[langCode] ? langCode : "en";
      const dict = I18N_DICTIONARY[safeCode];

      menus.forEach((m) => {
        m.dropdown.querySelectorAll(".lang-option").forEach((opt) => {
          const isMatch = opt.getAttribute("data-lang") === safeCode;
          opt.classList.toggle("is-active", isMatch);
        });
        if (m.label) {
          m.label.textContent =
            m.mode === "full" ? LANG_FULL_NAMES[safeCode] || "English (US)" : safeCode.toUpperCase();
        }
      });

      document.querySelectorAll("[data-i18n]").forEach((el) => {
        const key = el.getAttribute("data-i18n");
        if (key && dict && dict[key]) {
          el.textContent = dict[key];
        }
      });

      if (persist) {
        try {
          localStorage.setItem(STORAGE_KEY_LANG, safeCode);
        } catch (e) {}
      }
    }

    function closeAllMenus(exceptDropdown) {
      menus.forEach((m) => {
        if (m.dropdown !== exceptDropdown) {
          m.dropdown.classList.remove("is-open");
          m.btn.setAttribute("aria-expanded", "false");
        }
      });
    }

    menus.forEach((m) => {
      m.btn.addEventListener("click", (e) => {
        e.stopPropagation();
        closeAllMenus(m.dropdown);
        const isOpen = m.dropdown.classList.toggle("is-open");
        m.btn.setAttribute("aria-expanded", isOpen ? "true" : "false");
      });

      m.dropdown.querySelectorAll(".lang-option").forEach((opt) => {
        opt.addEventListener("click", () => {
          const langCode = opt.getAttribute("data-lang") || "en";
          applyLanguage(langCode, true);
          closeAllMenus(null);
        });
      });
    });

    document.addEventListener("click", (e) => {
      const clickedInside = menus.some(
        (m) => m.btn.contains(e.target) || m.dropdown.contains(e.target)
      );
      if (!clickedInside) {
        closeAllMenus(null);
      }
    });

    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape") {
        closeAllMenus(null);
      }
    });

    try {
      const savedLang = localStorage.getItem(STORAGE_KEY_LANG);
      if (savedLang && I18N_DICTIONARY[savedLang]) {
        applyLanguage(savedLang, false);
      }
    } catch (e) {}
  }

  function initPwaAppInstaller() {
    if (window.PwaInstallEngine && typeof window.PwaInstallEngine.syncInstallState === "function") {
      window.PwaInstallEngine.syncInstallState();
    }
  }

  document.addEventListener("DOMContentLoaded", () => {
    initThemeToggle();
    initScrollReveal();
    initAmbientParticles();
    initFeatureCardPreviews();
    initMobileDrawer();
    initFreeAccessTickers();
    initFaqAccordion();
    initContentTypeSelector();
    initLanguageDropdown();
    initPwaAppInstaller();
  });
})();
