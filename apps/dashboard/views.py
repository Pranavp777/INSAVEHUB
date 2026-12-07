"""Views for the User Glass Control Center and Custom Admin Analytics Dashboard."""
import shutil
import sys
from datetime import timedelta
from decimal import Decimal

import django
from django.conf import settings
from django.contrib import messages
from django.contrib.auth import get_user_model
from django.contrib.auth.decorators import login_required
from django.core.cache import cache
from django.core.management import call_command
from django.db import connection
from django.db.models import Count, Q, Sum
from django.http import HttpRequest, HttpResponse
from django.shortcuts import redirect, render
from django.utils import timezone

from apps.accounts.models import get_or_create_user_profile
from apps.advertisements.models import AdSession, FreeAccessSession
from apps.advertisements.services import (
    _build_actor_filter,
    expire_stale_sessions,
    get_user_access_summary,
)
from apps.core.models import AuditLog, SiteConfiguration
from apps.donations.models import Donation
from apps.downloads.models import Download, DownloadAttempt, Tool
from apps.downloads.services import ensure_default_tools

User = get_user_model()


@login_required
def dashboard_index_view(request: HttpRequest) -> HttpResponse:
    """Render the User Dashboard Glass Control Center."""
    ensure_default_tools()
    profile = get_or_create_user_profile(request.user)
    config = SiteConfiguration.get_solo()
    access_summary = get_user_access_summary(request)

    actor_q = _build_actor_filter(request)
    downloads_qs = Download.objects.select_related("tool").filter(actor_q)
    recent_downloads = downloads_qs.order_by("-created_at")[:12]

    total_downloads = downloads_qs.count()
    completed_downloads = downloads_qs.filter(status=Download.Status.COMPLETED).count()
    ad_completed_count = AdSession.objects.filter(
        actor_q, status=AdSession.Status.COMPLETED
    ).count()

    tools = Tool.objects.filter(is_active=True).order_by("display_order")
    user_donations = Donation.objects.filter(user=request.user).order_by("-created_at")[:5]

    return render(
        request,
        "dashboard/index.html",
        {
            "page_title": "Control Center Dashboard | INSTASAVE HUB",
            "meta_description": "Manage your Instagram utilities, 24-hour free access pass, and download history.",
            "profile": profile,
            "tools": tools,
            "recent_downloads": recent_downloads,
            "total_downloads": total_downloads,
            "completed_downloads": completed_downloads,
            "ad_completed_count": ad_completed_count,
            "access_summary": access_summary,
            "preset_amounts": config.get_preset_amounts_list(),
            "user_donations": user_donations,
        },
    )


def _parse_bounded_int(raw_val: str, default_val: int, min_val: int, max_val: int) -> int:
    """Safely parse and clamp an integer form field within inclusive bounds."""
    parsed = int(str(raw_val or default_val).strip())
    return max(min_val, min(max_val, parsed))


def _collect_server_health(config: SiteConfiguration) -> dict:
    """Collect real database, cache, disk storage, and extractor health status."""
    db_status = "OK"
    try:
        connection.ensure_connection()
    except Exception:
        db_status = "ERROR"

    cache_status = "OK"
    try:
        probe_key = "insave_health_probe"
        cache.set(probe_key, "1", timeout=10)
        if cache.get(probe_key) != "1":
            cache_status = "DEGRADED"
    except Exception:
        cache_status = "ERROR"

    disk_free_gb = "N/A"
    disk_used_pct = 0
    try:
        usage = shutil.disk_usage(settings.BASE_DIR)
        disk_free_gb = f"{usage.free / (1024 ** 3):.1f} GB"
        disk_used_pct = int(round((usage.used / usage.total) * 100)) if usage.total else 0
    except OSError:
        pass

    ytdlp_version = "Unavailable"
    try:
        import yt_dlp  # type: ignore

        ytdlp_version = getattr(getattr(yt_dlp, "version", None), "__version__", "Installed")
    except Exception:
        pass

    return {
        "db_status": db_status,
        "cache_status": cache_status,
        "disk_free_gb": disk_free_gb,
        "disk_used_pct": disk_used_pct,
        "ytdlp_version": ytdlp_version,
        "python_version": sys.version.split()[0],
        "django_version": django.get_version(),
        "maintenance_mode": config.maintenance_mode,
        "debug_mode": bool(settings.DEBUG),
    }


@login_required
def admin_analytics_view(request: HttpRequest) -> HttpResponse:
    """
    Custom Admin Analytics and Platform Operations Dashboard.
    Strictly enforces staff/admin authorization (`is_staff` or `is_superuser`).
    """
    if not (request.user.is_staff or request.user.is_superuser):
        AuditLog.record(
            event_type="admin.unauthorized_access",
            description="Non-staff user attempted to access the Admin Analytics Dashboard.",
            request=request,
            user=request.user,
            severity=AuditLog.Severity.WARNING,
        )
        return render(
            request,
            "errors/403.html",
            {
                "error_code": "403",
                "error_title": "Administrative Clearance Required",
                "error_message": "This control surface is restricted to authorized platform administrators.",
            },
            status=403,
        )

    ensure_default_tools()
    expire_stale_sessions()
    config = SiteConfiguration.get_solo()

    if request.method == "POST":
        action = request.POST.get("admin_action", "")
        if action == "toggle_tool":
            tool_id = request.POST.get("tool_id")
            tool = Tool.objects.filter(pk=tool_id).first()
            if tool:
                tool.is_active = not tool.is_active
                tool.save(update_fields=["is_active", "updated_at"])
                AuditLog.record(
                    event_type="admin.tool_toggled",
                    description=f"Administrator toggled tool '{tool.name}' active={tool.is_active}.",
                    request=request,
                    user=request.user,
                )
                messages.success(request, f"Updated tool '{tool.name}' status.")
        elif action == "update_access_rules":
            try:
                countdown = _parse_bounded_int(
                    request.POST.get("ad_countdown_seconds"), config.ad_countdown_seconds, 5, 300
                )
                free_hours = _parse_bounded_int(
                    request.POST.get("free_access_hours"), config.free_access_hours, 1, 168
                )
                free_before = _parse_bounded_int(
                    request.POST.get("free_downloads_before_ad"), config.free_downloads_before_ad, 0, 20
                )
                config.ad_countdown_seconds = countdown
                config.free_access_hours = free_hours
                config.free_downloads_before_ad = free_before
                config.enable_advertisements = request.POST.get("enable_advertisements") == "on"
                config.enable_donations = request.POST.get("enable_donations") == "on"
                config.enable_guest_downloads = request.POST.get("enable_guest_downloads") == "on"
                config.save()
                AuditLog.record(
                    event_type="admin.config_updated",
                    description=f"Updated platform rules: ad={countdown}s, free_access={free_hours}h.",
                    request=request,
                    user=request.user,
                )
                messages.success(request, "Platform access and advertisement parameters updated.")
            except ValueError:
                messages.error(request, "Invalid numeric configuration values.")
        elif action == "update_seo_adsense":
            site_name = (request.POST.get("site_name") or "").strip()[:80]
            tagline = (request.POST.get("tagline") or "").strip()[:180]
            pub_id = (request.POST.get("adsense_publisher_id") or "").strip()[:32]
            ad_slot = (request.POST.get("adsense_ad_slot") or "").strip()[:32]
            gsc_token = (request.POST.get("google_search_console_verification") or "").strip()[:120]
            sponsor_title = (request.POST.get("ad_sponsor_title") or "").strip()[:120]
            sponsor_body = (request.POST.get("ad_sponsor_body") or "").strip()[:600]
            sponsor_cta = (request.POST.get("ad_sponsor_cta_text") or "").strip()[:60]
            sponsor_url = (request.POST.get("ad_sponsor_cta_url") or "").strip()[:200]

            if site_name:
                config.site_name = site_name
            if tagline:
                config.tagline = tagline
            config.enable_adsense = request.POST.get("enable_adsense") == "on"
            config.enable_adsense_auto_ads = request.POST.get("enable_adsense_auto_ads") == "on"
            config.adsense_publisher_id = pub_id
            config.adsense_ad_slot = ad_slot
            config.google_search_console_verification = gsc_token
            if sponsor_title:
                config.ad_sponsor_title = sponsor_title
            if sponsor_body:
                config.ad_sponsor_body = sponsor_body
            if sponsor_cta:
                config.ad_sponsor_cta_text = sponsor_cta
            if sponsor_url.startswith(("https://", "http://")):
                config.ad_sponsor_cta_url = sponsor_url
            config.save()
            AuditLog.record(
                event_type="admin.seo_adsense_updated",
                description="Updated site identity, AdSense configuration, and Search Console verification.",
                request=request,
                user=request.user,
            )
            messages.success(request, "SEO, AdSense, and site identity settings updated.")
        elif action == "update_rate_limits":
            try:
                config.rate_limit_analyze_per_min = _parse_bounded_int(
                    request.POST.get("rate_limit_analyze_per_min"), config.rate_limit_analyze_per_min, 1, 500
                )
                config.rate_limit_download_per_min = _parse_bounded_int(
                    request.POST.get("rate_limit_download_per_min"), config.rate_limit_download_per_min, 1, 500
                )
                config.rate_limit_auth_per_min = _parse_bounded_int(
                    request.POST.get("rate_limit_auth_per_min"), config.rate_limit_auth_per_min, 1, 120
                )
                config.rate_limit_password_reset_per_hour = _parse_bounded_int(
                    request.POST.get("rate_limit_password_reset_per_hour"), config.rate_limit_password_reset_per_hour, 1, 60
                )
                config.rate_limit_oauth_per_min = _parse_bounded_int(
                    request.POST.get("rate_limit_oauth_per_min"), config.rate_limit_oauth_per_min, 1, 120
                )
                config.rate_limit_donation_per_min = _parse_bounded_int(
                    request.POST.get("rate_limit_donation_per_min"), config.rate_limit_donation_per_min, 1, 120
                )
                config.save()
                AuditLog.record(
                    event_type="admin.rate_limits_updated",
                    description=(
                        f"Updated rate limits: analyze={config.rate_limit_analyze_per_min}/m, "
                        f"download={config.rate_limit_download_per_min}/m."
                    ),
                    request=request,
                    user=request.user,
                )
                messages.success(request, "Endpoint rate-limit policies updated.")
            except ValueError:
                messages.error(request, "Invalid numeric values in rate-limit form.")
        elif action == "toggle_maintenance":
            config.maintenance_mode = not config.maintenance_mode
            config.save(update_fields=["maintenance_mode", "updated_at"])
            AuditLog.record(
                event_type="admin.maintenance_toggled",
                description=f"Administrator set maintenance_mode={config.maintenance_mode}.",
                request=request,
                user=request.user,
                severity=AuditLog.Severity.WARNING if config.maintenance_mode else AuditLog.Severity.INFO,
            )
            messages.warning(
                request,
                "Maintenance mode ENABLED. Public requests are paused cleanly."
                if config.maintenance_mode
                else "Maintenance mode DISABLED. Public service resumed.",
            )
        elif action == "run_cleanup":
            call_command("cleanup_expired_data", days=30)
            messages.success(request, "Expired sessions and stale anonymous download records cleaned up.")
        return redirect("dashboard:admin_analytics")

    now = timezone.now()
    last_24h = now - timedelta(hours=24)
    total_users = User.objects.count()
    active_users = User.objects.filter(is_active=True).count()

    total_downloads = Download.objects.count()
    successful_downloads = Download.objects.filter(status=Download.Status.COMPLETED).count()
    downloads_24h = Download.objects.filter(created_at__gte=last_24h).count()
    attempts_24h = DownloadAttempt.objects.filter(created_at__gte=last_24h).count()
    rate_limit_blocks_24h = DownloadAttempt.objects.filter(
        created_at__gte=last_24h,
        status=DownloadAttempt.AttemptStatus.BLOCKED_RATE_LIMIT,
    ).count()

    failed_downloads = DownloadAttempt.objects.filter(
        Q(status=DownloadAttempt.AttemptStatus.INVALID_URL)
        | Q(status=DownloadAttempt.AttemptStatus.RESTRICTED_CONTENT)
        | Q(status=DownloadAttempt.AttemptStatus.BLOCKED_RATE_LIMIT)
    ).count()

    content_breakdown = list(
        Download.objects.values("content_type")
        .annotate(total=Count("id"))
        .order_by("-total")
    )

    ad_completions = AdSession.objects.filter(status=AdSession.Status.COMPLETED).count()
    active_24h_sessions = FreeAccessSession.objects.filter(
        is_active=True, expires_at__gt=now
    ).count()

    total_donations_count = Donation.objects.count()
    completed_donations_qs = Donation.objects.filter(status=Donation.Status.COMPLETED)
    completed_donations_count = completed_donations_qs.count()
    donation_revenue_total = (
        completed_donations_qs.aggregate(total=Sum("amount"))["total"] or Decimal("0.00")
    )

    popular_tools = Tool.objects.all().order_by("-total_uses", "display_order")
    recent_audit_logs = AuditLog.objects.select_related("user").order_by("-created_at")[:15]
    error_audit_logs = (
        AuditLog.objects.select_related("user")
        .filter(
            severity__in=[
                AuditLog.Severity.WARNING,
                AuditLog.Severity.ERROR,
                AuditLog.Severity.CRITICAL,
            ]
        )
        .order_by("-created_at")[:12]
    )
    recent_attempts = DownloadAttempt.objects.select_related("user", "tool").order_by("-created_at")[:12]
    server_health = _collect_server_health(config)

    return render(
        request,
        "dashboard/admin_analytics.html",
        {
            "page_title": "Admin Telemetry & Operations | INSTASAVE HUB",
            "total_users": total_users,
            "active_users": active_users,
            "total_downloads": total_downloads,
            "successful_downloads": successful_downloads,
            "downloads_24h": downloads_24h,
            "attempts_24h": attempts_24h,
            "rate_limit_blocks_24h": rate_limit_blocks_24h,
            "failed_downloads": failed_downloads,
            "content_breakdown": content_breakdown,
            "ad_completions": ad_completions,
            "active_24h_sessions": active_24h_sessions,
            "total_donations_count": total_donations_count,
            "completed_donations_count": completed_donations_count,
            "donation_revenue_total": donation_revenue_total,
            "popular_tools": popular_tools,
            "recent_audit_logs": recent_audit_logs,
            "error_audit_logs": error_audit_logs,
            "recent_attempts": recent_attempts,
            "server_health": server_health,
        },
    )
