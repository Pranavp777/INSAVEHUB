"""
Cloudflare Pages & Workers build script invoked by `npm run build`.
Works in both full SQLite/PostgreSQL environments and Cloudflare's build image
where Python is compiled without the `_sqlite3` C extension.
"""
import json
import os
import shutil
import sys
from pathlib import Path
from types import SimpleNamespace

BASE_DIR = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(BASE_DIR))

# Check whether Python's _sqlite3 C extension is available in this build container
try:
    import _sqlite3  # noqa: F401

    HAS_SQLITE3 = True
except ImportError:
    HAS_SQLITE3 = False

os.environ.setdefault("DJANGO_SETTINGS_MODULE", "config.settings")
os.environ.setdefault("DJANGO_ENV", "development")

import django  # noqa: E402
from django.conf import settings  # noqa: E402


def _configure_dummy_db_if_needed() -> None:
    """Switch DATABASES to django.db.backends.dummy if _sqlite3 is unavailable."""
    if not HAS_SQLITE3:
        settings.DATABASES = {
            "default": {
                "ENGINE": "django.db.backends.dummy",
            }
        }


def _build_tool_objects():
    """Construct in-memory Tool objects matching DEFAULT_TOOLS for template rendering."""
    from apps.downloads.services import DEFAULT_TOOLS

    category_labels = {
        "reel": "Reel Utility",
        "video": "Video Utility",
        "image": "Image Utility",
        "post": "Public Post Utility",
        "profile": "Profile Media Utility",
        "metadata": "Content Information Extractor",
    }
    tools = []
    for idx, item in enumerate(DEFAULT_TOOLS, start=1):
        cat = str(item["category"])
        cat_label = category_labels.get(cat, "Instagram Utility")
        tools.append(
            SimpleNamespace(
                pk=idx,
                id=idx,
                name=item["name"],
                slug=item["slug"],
                category=cat,
                short_description=item["short_description"],
                detailed_description=item["detailed_description"],
                supported_url_hint=item["supported_url_hint"],
                output_formats=item["output_formats"],
                badge_code=item["badge_code"],
                is_active=True,
                is_featured=True,
                display_order=item["display_order"],
                total_uses=0,
                get_category_display=lambda label=cat_label: label,
            )
        )
    return tools


def _render_without_db(dist_dir: Path) -> None:
    """Render all application templates into dist_dir without requiring _sqlite3."""
    from django.template.loader import render_to_string
    from django.test import RequestFactory
    from apps.core.views import robots_txt, service_worker, web_manifest
    from apps.accounts.forms import LoginForm, RegistrationForm

    rf = RequestFactory()
    tools = _build_tool_objects()

    site_config = SimpleNamespace(
        platform_name="INSTASAVE HUB",
        tagline="Precision Instagram Media & Content Control Center",
        support_email="support@insavehub.com",
        enable_advertisements=True,
        ad_countdown_seconds=30,
        free_access_hours=24,
        free_downloads_before_ad=1,
        enable_donations=True,
        donation_currency="INR",
        donation_preset_amounts="100,250,500,1000",
        minimum_donation_amount=50,
        maximum_donation_amount=50000,
        enable_google_oauth=True,
        enable_guest_downloads=True,
        maintenance_mode=False,
    )
    access_state = {
        "state": "STATE_1",
        "mode": "initial_free",
        "label": "Free Download Ready",
        "sublabel": "Direct 1080p high-speed download ready",
        "has_free_24h": False,
        "free_24h_expires_at": None,
        "free_24h_remaining_seconds": 0,
        "free_24h_formatted": "00:00:00",
        "ad_required": False,
        "initial_5s_ad_required": False,
        "first_download_completed": False,
        "can_download_immediately": True,
        "completed_in_cycle": 0,
        "free_allowance": 1,
        "active_ad_session_id": None,
        "active_ad_remaining_seconds": 0,
    }
    anon_user = SimpleNamespace(is_authenticated=False, is_staff=False, is_superuser=False, username="")
    canonical_base = getattr(settings, "CANONICAL_BASE_URL", "https://insavehub.com").rstrip("/")
    canonical_host = canonical_base.split("://")[-1].split("/")[0]

    def make_ctx(path: str, extra: dict) -> dict:
        req = rf.get(path, HTTP_HOST=canonical_host, HTTP_X_FORWARDED_PROTO="https")
        req.user = anon_user
        req.session = {}
        base_ctx = {
            "request": req,
            "user": anon_user,
            "site_config": site_config,
            "access_state": access_state,
            "canonical_base_url": canonical_base,
            "google_oauth_enabled": True,
            "messages": [],
            "csrf_token": "cloudflare-edge-csrf-token",
            "adsense_publisher_id": getattr(settings, "ADSENSE_PUBLISHER_ID", "pub-7764836554568456").strip() or "pub-7764836554568456",
            "adsense_client": "ca-pub-7764836554568456",
            "adsense_ad_slot": getattr(settings, "ADSENSE_AD_SLOT", "8738112208").strip() or "8738112208",
            "adsense_enabled": getattr(settings, "ENABLE_ADSENSE", True),
            "adsense_auto_ads": True,
            "google_search_console_verification": getattr(settings, "GOOGLE_SEARCH_CONSOLE_VERIFICATION", "").strip(),
        }
        base_ctx.update(extra)
        return base_ctx

    faqs = [
        {
            "question": "Is InstaSave Pro free to use?",
            "answer": (
                "Yes, InstaSave Pro is free to use. There are no subscriptions "
                "or login walls for analyzing and saving supported public Instagram "
                "videos, reels, photos, carousels, and profile avatars."
            ),
        },
        {
            "question": "Do I need to log into my Instagram account?",
            "answer": (
                "No. You never need to enter your login credentials, passwords, or "
                "connect your Instagram account. Simply paste any public Instagram URL to download."
            ),
        },
        {
            "question": "What is the maximum video quality available?",
            "answer": (
                "We fetch the original source media streams directly from Instagram, "
                "delivering up to 1080p Full HD at 60fps (and 4K when available) with "
                "high-bitrate AAC audio."
            ),
        },
        {
            "question": "Can I download private Instagram posts or Stories?",
            "answer": (
                "No. To protect creator privacy and respect platform access controls, InstaSave Pro "
                "only processes publicly accessible Instagram Reels, Videos, Photos, Carousels, and public profiles."
            ),
        },
        {
            "question": "Where are downloaded files saved on my device?",
            "answer": (
                "On iPhone and iPad (Safari), downloads appear in the Files app under the "
                "'Downloads' folder and can be saved directly to your Camera Roll. On Android, "
                "Mac, and Windows, files are saved in your default browser 'Downloads' directory."
            ),
        },
        {
            "question": "Does InstaSave Pro work on iPhone and Android?",
            "answer": (
                "Yes. InstaSave Pro is fully web-based and responsive across all smartphones, "
                "tablets, and computers. You can also install it to your home screen as a standalone web app."
            ),
        },
    ]

    dummy_ad_session = SimpleNamespace(
        id="00000000-0000-0000-0000-000000000001",
        ad_type="unlock_30s",
        nonce_token="edge-ad-nonce-token",
        remaining_seconds=30,
        required_duration_seconds=30,
        pending_download=None,
    )

    pages = [
        (
            "/",
            "index.html",
            "home.html",
            {
                "page_title": "INSTASAVE HUB — Free Instagram Video, Reel & Photo Downloader (1080p HD)",
                "meta_description": (
                    "Download Instagram Videos, Reels, Photos, Carousels, and Profile Pictures in original "
                    "1080p Full HD MP4 & JPG with live video preview. Fast, free, no login required."
                ),
                "meta_keywords": (
                    "instagram video downloader, instagram reel downloader, download instagram reels, "
                    "instagram photo downloader, instasave hub, save instagram video 1080p, ig video preview"
                ),
                "tools": tools,
                "preset_amounts": [100, 250, 500, 1000],
                "faqs": faqs,
            },
        ),
        (
            "/tools/",
            "tools/index.html",
            "tools/index.html",
            {
                "page_title": "Instagram Video, Reel, Photo & Post Downloader Tools | INSTASAVE HUB",
                "meta_description": (
                    "Free Instagram Downloader tools to preview and save Instagram Reels, Videos, "
                    "Photos, Carousels, and HD Profile Pictures in 1080p MP4 & JPG."
                ),
                "tools": tools,
            },
        ),
        (
            "/downloads/",
            "downloads/index.html",
            "downloads/interface.html",
            {
                "page_title": "Instagram Video & Reel Downloader with Live Preview | INSTASAVE HUB",
                "meta_description": (
                    "Paste any public Instagram URL to preview videos in 1080p HD and download "
                    "Instagram Reels, Videos, Photos, and Carousels instantly."
                ),
                "tools": tools,
                "selected_tool_slug": "",
                "prefill_url": "",
                "recent_downloads": [],
            },
        ),
        (
            "/downloads/history/",
            "downloads/history/index.html",
            "downloads/history.html",
            {
                "page_title": "Download History | INSTASAVE HUB",
                "meta_description": "Review your analyzed Instagram content and completed downloads.",
                "downloads": [],
            },
        ),
        (
            "/about/",
            "about/index.html",
            "pages/about.html",
            {
                "page_title": "About Us | INSTASAVE HUB",
                "meta_description": "About INSTASAVE HUB - High-speed zero-retention Instagram downloader.",
            },
        ),
        (
            "/contact/",
            "contact/index.html",
            "pages/contact.html",
            {
                "page_title": "Contact Us | INSTASAVE HUB",
                "meta_description": "Contact INSTASAVE HUB technical support and inquiries.",
            },
        ),
        (
            "/privacy/",
            "privacy/index.html",
            "pages/privacy.html",
            {
                "page_title": "Privacy Policy | INSTASAVE HUB",
                "meta_description": "Privacy Policy and Google AdSense compliance for INSTASAVE HUB.",
            },
        ),
        (
            "/privacy-policy/",
            "privacy-policy/index.html",
            "pages/privacy.html",
            {
                "page_title": "Privacy Policy | INSTASAVE HUB",
                "meta_description": "Privacy Policy and Google AdSense compliance for INSTASAVE HUB.",
            },
        ),
        (
            "/terms/",
            "terms/index.html",
            "pages/terms.html",
            {
                "page_title": "Terms & Conditions | INSTASAVE HUB",
                "meta_description": "Terms and conditions of use for INSTASAVE HUB.",
            },
        ),
        (
            "/terms-of-service/",
            "terms-of-service/index.html",
            "pages/terms.html",
            {
                "page_title": "Terms of Service | INSTASAVE HUB",
                "meta_description": "Terms of Service and Acceptable Use for INSTASAVE HUB.",
            },
        ),
        (
            "/terms-and-conditions/",
            "terms-and-conditions/index.html",
            "pages/terms.html",
            {
                "page_title": "Terms & Conditions | INSTASAVE HUB",
                "meta_description": "Terms and conditions of use for INSTASAVE HUB.",
            },
        ),
        (
            "/disclaimer/",
            "disclaimer/index.html",
            "pages/disclaimer.html",
            {
                "page_title": "Legal Disclaimer | INSTASAVE HUB",
                "meta_description": "Legal disclaimer and trademark notice for INSTASAVE HUB.",
            },
        ),
        (
            "/dmca/",
            "dmca/index.html",
            "pages/dmca.html",
            {
                "page_title": "DMCA & Copyright Policy | INSTASAVE HUB",
                "meta_description": "Official DMCA notice and takedown policy for INSTASAVE HUB.",
            },
        ),
        (
            "/faq/",
            "faq/index.html",
            "pages/faq.html",
            {
                "page_title": "Frequently Asked Questions (FAQ) | INSTASAVE HUB",
                "meta_description": "Frequently asked questions for INSTASAVE HUB.",
            },
        ),
        (
            "/editorial-standards/",
            "editorial-standards/index.html",
            "pages/editorial_standards.html",
            {
                "page_title": "Editorial & Publishing Standards | INSTASAVE HUB",
                "meta_description": "Review INSTASAVE HUB's editorial guidelines, testing methodology, and zero-retention privacy commitments.",
            },
        ),
        (
            "/status/",
            "status/index.html",
            "pages/status.html",
            {
                "page_title": "Platform Status & Maintenance Logs | INSTASAVE HUB",
                "meta_description": "Live system health, edge network latency, and structural maintenance changelog.",
            },
        ),
        (
            "/guides/",
            "guides/index.html",
            "guides/index.html",
            {
                "page_title": "Instagram Media & Video Creator Knowledge Hub | INSTASAVE HUB",
                "meta_description": "Comprehensive technical guides, encoding specifications, and fair use guidelines for creators.",
            },
        ),
        (
            "/guides/instagram-video-specs/",
            "guides/instagram-video-specs/index.html",
            "guides/instagram_video_specs.html",
            {
                "page_title": "Complete Instagram Video Specifications Guide (1080p Bitrates & Codecs) | INSTASAVE HUB",
                "meta_description": "Engineering breakdown of Instagram video specifications: 9:16 Reels, 4:5 feed, bitrates, and FFmpeg export commands.",
            },
        ),
        (
            "/guides/troubleshoot-blurry-videos/",
            "guides/troubleshoot-blurry-videos/index.html",
            "guides/troubleshoot_blurry_videos.html",
            {
                "page_title": "Why Instagram Compresses Videos & How to Preserve 1080p Quality | INSTASAVE HUB",
                "meta_description": "Troubleshoot blurry Instagram uploads. Learn about Adaptive Bitrate Streaming (ABR) and export presets.",
            },
        ),
        (
            "/guides/reels-vs-stories-vs-posts/",
            "guides/reels-vs-stories-vs-posts/index.html",
            "guides/reels_vs_stories_vs_posts.html",
            {
                "page_title": "Reels vs Stories vs Posts: Technical Media Architecture & Preservation | INSTASAVE HUB",
                "meta_description": "Technical comparison of Meta's CDN storage models: ephemeral 24h Story blobs versus permanent Reels.",
            },
        ),
        (
            "/guides/fair-use-copyright-guide/",
            "guides/fair-use-copyright-guide/index.html",
            "guides/fair_use_copyright_guide.html",
            {
                "page_title": "Social Media Fair Use, Copyright & Content Attribution Guide | INSTASAVE HUB",
                "meta_description": "Essential legal and ethical framework for creators using social media content under Section 107 Fair Use doctrine.",
            },
        ),
        (
            "/donations/",
            "donations/index.html",
            "donations/index.html",
            {
                "page_title": "Buy Us Coffee | INSTASAVE HUB",
                "meta_description": "Buy Us Coffee on INSTASAVE HUB.",
                "preset_amounts": [100, 250, 500, 1000],
                "currency": "INR",
                "recent_donations": [],
            },
        ),
        (
            "/auth/login/",
            "auth/login/index.html",
            "auth/login.html",
            {
                "page_title": "Sign In | INSTASAVE HUB",
                "form": LoginForm(),
            },
        ),
        (
            "/auth/register/",
            "auth/register/index.html",
            "auth/register.html",
            {
                "page_title": "Create Account | INSTASAVE HUB",
                "form": RegistrationForm(),
            },
        ),
        (
            "/404/",
            "404.html",
            "errors/404.html",
            {
                "error_code": "404",
                "error_title": "Requested Coordinate Not Found",
                "error_message": "The page you requested does not exist at this address.",
            },
        ),
        (
            "/offline/",
            "offline/index.html",
            "offline.html",
            {
                "page_title": "Offline Mode | INSTASAVE HUB",
                "meta_description": "You are currently offline. Check your network connection to access INSTASAVE HUB.",
            },
        ),
    ]

    for tool in tools:
        other_tools = [t for t in tools if t.slug != tool.slug]
        pages.append(
            (
                f"/tools/{tool.slug}/",
                f"tools/{tool.slug}/index.html",
                "tools/tool_detail.html",
                {
                    "page_title": f"{tool.name} — Free 1080p HD Preview & Download | INSTASAVE HUB",
                    "meta_description": f"{tool.short_description} Live video preview and fast 1080p download on INSTASAVE HUB.",
                    "tool": tool,
                    "other_tools": other_tools,
                },
            )
        )

    for route_path, target_rel, tpl_name, extra_ctx in pages:
        html_str = render_to_string(tpl_name, make_ctx(route_path, extra_ctx))
        out_file = dist_dir / target_rel
        out_file.parent.mkdir(parents=True, exist_ok=True)
        out_file.write_text(html_str, encoding="utf-8")
        print(f"[INSTASAVE HUB Build] Rendered {route_path} -> dist/{target_rel}")

    req_root = rf.get("/", HTTP_HOST=canonical_host, HTTP_X_FORWARDED_PROTO="https")
    manifest_bytes = web_manifest(req_root).content
    sw_bytes = service_worker(req_root).content
    (dist_dir / "manifest.json").write_bytes(manifest_bytes)
    (dist_dir / "manifest.webmanifest").write_bytes(manifest_bytes)
    (dist_dir / "service-worker.js").write_bytes(sw_bytes)
    (dist_dir / "sw.js").write_bytes(sw_bytes)
    (dist_dir / "robots.txt").write_bytes(robots_txt(req_root).content)

    pub_id = getattr(settings, "ADSENSE_PUBLISHER_ID", "").strip() or "pub-7764836554568456"
    import re
    clean_pub = re.sub(r"^ca-", "", pub_id, flags=re.IGNORECASE).strip()
    if not clean_pub.lower().startswith("pub-"):
        clean_pub = f"pub-{clean_pub}"
    ads_txt_body = f"google.com, {clean_pub}, DIRECT, f08c47fec0942fa0\n"
    (dist_dir / "ads.txt").write_text(ads_txt_body, encoding="utf-8")

    health_dir = dist_dir / "health"
    health_dir.mkdir(parents=True, exist_ok=True)
    (health_dir / "index.html").write_text(
        json.dumps({
            "status": "operational",
            "service": "instasave-hub",
            "edge": "static-assets",
            "timestamp": "2026-01-01T00:00:00Z",
        }),
        encoding="utf-8",
    )

    tool_sitemap_entries = "\n".join(
        f"  <url><loc>{canonical_base}/tools/{t.slug}/</loc><changefreq>weekly</changefreq><priority>0.8</priority></url>"
        for t in tools
    )
    sitemap_xml_content = f"""<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
  <url><loc>{canonical_base}/</loc><changefreq>daily</changefreq><priority>1.0</priority></url>
  <url><loc>{canonical_base}/downloads/</loc><changefreq>weekly</changefreq><priority>0.9</priority></url>
  <url><loc>{canonical_base}/tools/</loc><changefreq>weekly</changefreq><priority>0.9</priority></url>
{tool_sitemap_entries}
  <url><loc>{canonical_base}/guides/</loc><changefreq>weekly</changefreq><priority>0.9</priority></url>
  <url><loc>{canonical_base}/guides/instagram-video-specs/</loc><changefreq>weekly</changefreq><priority>0.8</priority></url>
  <url><loc>{canonical_base}/guides/troubleshoot-blurry-videos/</loc><changefreq>weekly</changefreq><priority>0.8</priority></url>
  <url><loc>{canonical_base}/guides/reels-vs-stories-vs-posts/</loc><changefreq>weekly</changefreq><priority>0.8</priority></url>
  <url><loc>{canonical_base}/guides/fair-use-copyright-guide/</loc><changefreq>weekly</changefreq><priority>0.8</priority></url>
  <url><loc>{canonical_base}/editorial-standards/</loc><changefreq>monthly</changefreq><priority>0.8</priority></url>
  <url><loc>{canonical_base}/status/</loc><changefreq>weekly</changefreq><priority>0.8</priority></url>
  <url><loc>{canonical_base}/about/</loc><changefreq>monthly</changefreq><priority>0.8</priority></url>
  <url><loc>{canonical_base}/contact/</loc><changefreq>monthly</changefreq><priority>0.8</priority></url>
  <url><loc>{canonical_base}/privacy/</loc><changefreq>monthly</changefreq><priority>0.7</priority></url>
  <url><loc>{canonical_base}/privacy-policy/</loc><changefreq>monthly</changefreq><priority>0.7</priority></url>
  <url><loc>{canonical_base}/terms/</loc><changefreq>monthly</changefreq><priority>0.7</priority></url>
  <url><loc>{canonical_base}/terms-of-service/</loc><changefreq>monthly</changefreq><priority>0.7</priority></url>
  <url><loc>{canonical_base}/terms-and-conditions/</loc><changefreq>monthly</changefreq><priority>0.7</priority></url>
  <url><loc>{canonical_base}/disclaimer/</loc><changefreq>monthly</changefreq><priority>0.7</priority></url>
  <url><loc>{canonical_base}/dmca/</loc><changefreq>monthly</changefreq><priority>0.7</priority></url>
  <url><loc>{canonical_base}/faq/</loc><changefreq>weekly</changefreq><priority>0.8</priority></url>
  <url><loc>{canonical_base}/donations/</loc><changefreq>monthly</changefreq><priority>0.6</priority></url>
</urlset>"""
    (dist_dir / "sitemap.xml").write_text(sitemap_xml_content, encoding="utf-8")


def main() -> None:
    print(f"[INSTASAVE HUB Build] Initializing Django (HAS_SQLITE3={HAS_SQLITE3})...")
    _configure_dummy_db_if_needed()
    django.setup()

    dist_dir = BASE_DIR / "dist"
    if dist_dir.exists():
        shutil.rmtree(dist_dir)
    dist_dir.mkdir(parents=True, exist_ok=True)

    # Copy static assets directly into dist/static/ and ./staticfiles/
    static_src = BASE_DIR / "static"
    staticfiles_dir = BASE_DIR / "staticfiles"
    if staticfiles_dir.exists():
        shutil.rmtree(staticfiles_dir)
    def _copy_safe(src: Path, dst: Path) -> None:
        for root, _dirs, files in os.walk(src):
            rel = Path(root).relative_to(src)
            t_dir = dst / rel
            t_dir.mkdir(parents=True, exist_ok=True)
            for f in files:
                s_file = Path(root) / f
                d_file = t_dir / f
                try:
                    d_file.write_bytes(s_file.read_bytes())
                except Exception:
                    pass

    _copy_safe(static_src, staticfiles_dir)
    _copy_safe(static_src, dist_dir / "static")

    if HAS_SQLITE3:
        from django.core.management import call_command
        from django.test import Client
        from apps.downloads.models import Tool
        from apps.downloads.services import ensure_default_tools

        call_command("migrate", interactive=False, verbosity=0)
        call_command("collectstatic", interactive=False, clear=True, verbosity=0)
        _copy_safe(staticfiles_dir, dist_dir / "static")
        ensure_default_tools()

        canonical_base = getattr(settings, "CANONICAL_BASE_URL", "https://insavehub.com").rstrip("/")
        canonical_host = canonical_base.split("://")[-1].split("/")[0]
        client = Client(HTTP_HOST=canonical_host, HTTP_X_FORWARDED_PROTO="https")
        routes = [
            ("/", "index.html"),
            ("/tools/", "tools/index.html"),
            ("/downloads/", "downloads/index.html"),
            ("/downloads/history/", "downloads/history/index.html"),
            ("/about/", "about/index.html"),
            ("/contact/", "contact/index.html"),
            ("/privacy/", "privacy/index.html"),
            ("/privacy-policy/", "privacy-policy/index.html"),
            ("/terms/", "terms/index.html"),
            ("/terms-of-service/", "terms-of-service/index.html"),
            ("/terms-and-conditions/", "terms-and-conditions/index.html"),
            ("/disclaimer/", "disclaimer/index.html"),
            ("/dmca/", "dmca/index.html"),
            ("/faq/", "faq/index.html"),
            ("/editorial-standards/", "editorial-standards/index.html"),
            ("/status/", "status/index.html"),
            ("/guides/", "guides/index.html"),
            ("/guides/instagram-video-specs/", "guides/instagram-video-specs/index.html"),
            ("/guides/troubleshoot-blurry-videos/", "guides/troubleshoot-blurry-videos/index.html"),
            ("/guides/reels-vs-stories-vs-posts/", "guides/reels-vs-stories-vs-posts/index.html"),
            ("/guides/fair-use-copyright-guide/", "guides/fair-use-copyright-guide/index.html"),
            ("/donations/", "donations/index.html"),
            ("/auth/login/", "auth/login/index.html"),
            ("/auth/register/", "auth/register/index.html"),
            ("/offline/", "offline/index.html"),
            ("/manifest.json", "manifest.json"),
            ("/manifest.webmanifest", "manifest.webmanifest"),
            ("/service-worker.js", "service-worker.js"),
            ("/sw.js", "sw.js"),
            ("/robots.txt", "robots.txt"),
            ("/ads.txt", "ads.txt"),
            ("/sitemap.xml", "sitemap.xml"),
            ("/health/", "health/index.html"),
        ]
        for tool in Tool.objects.filter(is_active=True):
            routes.append((f"/tools/{tool.slug}/", f"tools/{tool.slug}/index.html"))

        for route_path, target_rel in routes:
            resp = client.get(route_path)
            if resp.status_code == 200:
                out_file = dist_dir / target_rel
                out_file.parent.mkdir(parents=True, exist_ok=True)
                out_file.write_bytes(resp.content)
                print(f"[INSTASAVE HUB Build] Rendered {route_path} -> dist/{target_rel}")

        from django.test import override_settings
        with override_settings(DEBUG=False):
            resp_404 = client.get("/non-existent-route-404-preview/")
            (dist_dir / "404.html").write_bytes(resp_404.content)
    else:
        _render_without_db(dist_dir)

    # Write Cloudflare _headers & _redirects
    headers_content = """/*
  X-Content-Type-Options: nosniff
  X-Frame-Options: SAMEORIGIN
  Referrer-Policy: strict-origin-when-cross-origin
  Permissions-Policy: interest-cohort=()
  Strict-Transport-Security: max-age=31536000; includeSubDomains; preload

/static/*
  Cache-Control: public, max-age=31536000, immutable

/ads.txt
  Content-Type: text/plain; charset=utf-8
  Cache-Control: public, max-age=3600

/robots.txt
  Content-Type: text/plain; charset=utf-8
  Cache-Control: public, max-age=3600

/sitemap.xml
  Content-Type: application/xml; charset=utf-8
  Cache-Control: public, max-age=3600

/service-worker.js
  Content-Type: application/javascript; charset=utf-8
  Service-Worker-Allowed: /
  Cache-Control: no-cache, no-store, must-revalidate

/sw.js
  Content-Type: application/javascript; charset=utf-8
  Service-Worker-Allowed: /
  Cache-Control: no-cache, no-store, must-revalidate

/manifest.json
  Content-Type: application/manifest+json; charset=utf-8
  Cache-Control: public, max-age=86400

/manifest.webmanifest
  Content-Type: application/manifest+json; charset=utf-8
  Cache-Control: public, max-age=86400

/auth/*
  Cache-Control: no-store, no-cache, max-age=0
  Pragma: no-cache

/login
  Cache-Control: no-store, no-cache, max-age=0
  Pragma: no-cache

/login/*
  Cache-Control: no-store, no-cache, max-age=0
  Pragma: no-cache

/signup
  Cache-Control: no-store, no-cache, max-age=0
  Pragma: no-cache

/signup/*
  Cache-Control: no-store, no-cache, max-age=0
  Pragma: no-cache

/forgot-password
  Cache-Control: no-store, no-cache, max-age=0
  Pragma: no-cache

/forgot-password/*
  Cache-Control: no-store, no-cache, max-age=0
  Pragma: no-cache

/reset-password
  Cache-Control: no-store, no-cache, max-age=0
  Pragma: no-cache

/reset-password/*
  Cache-Control: no-store, no-cache, max-age=0
  Pragma: no-cache
"""
    (dist_dir / "_headers").write_text(headers_content, encoding="utf-8")

    redirects_content = """/privacy-policy /privacy/ 301
/terms-of-service /terms/ 301
/terms-and-conditions /terms/ 301
"""
    (dist_dir / "_redirects").write_text(redirects_content, encoding="utf-8")

    # Post-process all rendered text/HTML files to guarantee no residual localhost references
    canonical_base = getattr(settings, "CANONICAL_BASE_URL", "https://insavehub.com").rstrip("/")
    for target_file in dist_dir.rglob("*"):
        if target_file.is_file() and target_file.suffix in (".html", ".xml", ".txt", ".json", ".webmanifest"):
            try:
                content = target_file.read_text(encoding="utf-8")
                if "http://localhost:8000" in content or "http://localhost" in content:
                    content = content.replace("http://localhost:8000", canonical_base)
                    content = content.replace("http://localhost", canonical_base)
                    target_file.write_text(content, encoding="utf-8")
            except Exception:
                pass

    for alias in ("public", "build"):
        alias_dir = BASE_DIR / alias
        if alias_dir.exists():
            shutil.rmtree(alias_dir)
        shutil.copytree(dist_dir, alias_dir)

    print("[INSTASAVE HUB Build] Build completed successfully.")


if __name__ == "__main__":
    main()
