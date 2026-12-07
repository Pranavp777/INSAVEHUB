"""Management command to prune expired sessions, anonymous download tokens, and stale temp files."""
import tempfile
from datetime import timedelta
from pathlib import Path

from django.conf import settings
from django.contrib.sessions.models import Session
from django.core.management.base import BaseCommand
from django.utils import timezone

from apps.advertisements.models import AdSession, FreeAccessSession
from apps.core.models import AuditLog
from apps.downloads.models import Download, DownloadAttempt


class Command(BaseCommand):
    help = "Prune expired ad/access sessions, stale anonymous download records, and temporary files."

    def add_arguments(self, parser) -> None:
        parser.add_argument(
            "--days",
            type=int,
            default=30,
            help="Retention period in days for expired records and temporary files (default: 30).",
        )
        parser.add_argument(
            "--dry-run",
            action="store_true",
            help="Show counts that would be cleaned without deleting any records or files.",
        )

    def handle(self, *args, **options) -> None:
        days = max(1, int(options.get("days") or 30))
        dry_run = bool(options.get("dry_run"))
        now = timezone.now()
        cutoff = now - timedelta(days=days)
        cutoff_ts = cutoff.timestamp()

        # 1. Sync active FreeAccessSession rows that passed their expiration
        expired_active_qs = FreeAccessSession.objects.filter(is_active=True, expires_at__lte=now)
        synced_count = expired_active_qs.count()
        if not dry_run and synced_count:
            expired_active_qs.update(is_active=False)

        # 2. Prune stale inactive FreeAccessSession records
        stale_free_qs = FreeAccessSession.objects.filter(is_active=False, expires_at__lt=cutoff)
        free_deleted = stale_free_qs.count()
        if not dry_run and free_deleted:
            stale_free_qs.delete()

        # 3. Prune stale AdSession records
        stale_ad_qs = AdSession.objects.filter(started_at__lt=cutoff)
        ad_deleted = stale_ad_qs.count()
        if not dry_run and ad_deleted:
            stale_ad_qs.delete()

        # 4. Prune transient anonymous Download records and old DownloadAttempt telemetry
        stale_anon_dl_qs = Download.objects.filter(user__isnull=True, created_at__lt=cutoff)
        anon_dl_deleted = stale_anon_dl_qs.count()
        if not dry_run and anon_dl_deleted:
            stale_anon_dl_qs.delete()

        stale_attempts_qs = DownloadAttempt.objects.filter(created_at__lt=cutoff)
        attempts_deleted = stale_attempts_qs.count()
        if not dry_run and attempts_deleted:
            stale_attempts_qs.delete()

        # 5. Clear expired Django HTTP sessions
        expired_django_qs = Session.objects.filter(expire_date__lt=now)
        sessions_deleted = expired_django_qs.count()
        if not dry_run and sessions_deleted:
            expired_django_qs.delete()

        # 6. Remove stale temporary artifacts (inside MEDIA_ROOT/tmp or insave_* system temp)
        temp_files_removed = 0
        candidate_roots = []
        media_root = getattr(settings, "MEDIA_ROOT", None)
        if media_root:
            candidate_roots.append(Path(media_root) / "tmp")
        sys_tmp = Path(tempfile.gettempdir())
        if sys_tmp.exists():
            for p in sys_tmp.glob("insave_*"):
                if p.is_file():
                    try:
                        if p.stat().st_mtime < cutoff_ts:
                            temp_files_removed += 1
                            if not dry_run:
                                p.unlink(missing_ok=True)
                    except OSError:
                        pass

        for root in candidate_roots:
            if root.exists() and root.is_dir():
                for p in root.rglob("*"):
                    if p.is_file():
                        try:
                            if p.stat().st_mtime < cutoff_ts:
                                temp_files_removed += 1
                                if not dry_run:
                                    p.unlink(missing_ok=True)
                        except OSError:
                            pass

        summary = (
            f"{'[DRY-RUN] ' if dry_run else ''}"
            f"Cleanup complete (>{days}d): synced_free={synced_count}, "
            f"free_sessions={free_deleted}, ad_sessions={ad_deleted}, "
            f"anon_downloads={anon_dl_deleted}, attempts={attempts_deleted}, "
            f"django_sessions={sessions_deleted}, temp_files={temp_files_removed}."
        )
        self.stdout.write(self.style.SUCCESS(summary))

        if not dry_run:
            AuditLog.record(
                event_type="data_cleanup_run",
                description=summary,
                severity=AuditLog.Severity.INFO,
                metadata={
                    "retention_days": days,
                    "synced_free": synced_count,
                    "free_deleted": free_deleted,
                    "ad_deleted": ad_deleted,
                    "anon_dl_deleted": anon_dl_deleted,
                    "attempts_deleted": attempts_deleted,
                    "sessions_deleted": sessions_deleted,
                    "temp_files_removed": temp_files_removed,
                },
            )
