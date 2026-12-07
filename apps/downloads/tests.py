"""Tests for URL analysis, invalid/restricted URLs, download authorization, and download history."""
import json

from django.core.cache import cache
from django.test import Client, TestCase
from django.urls import reverse

from apps.downloads.models import Download


class DownloadAndValidationTests(TestCase):
    def setUp(self) -> None:
        cache.clear()

    def test_valid_url_analysis_and_download_history(self) -> None:
        resp = self.client.post(
            reverse("downloads:analyze_api"),
            data=json.dumps({"url": "https://www.instagram.com/reel/C8xYz123AbC/"}),
            content_type="application/json",
            HTTP_ACCEPT="application/json",
        )
        self.assertEqual(resp.status_code, 200)
        payload = resp.json()
        self.assertEqual(payload["status"], "ok")
        self.assertEqual(payload["download"]["shortcode"], "C8xYz123AbC")
        self.assertIn("?preview=1", payload["download"]["preview_url"])
        self.assertFalse(payload["access"]["ad_required"])

        # Inline video preview endpoint streams with inline Content-Disposition
        preview_resp = self.client.get(payload["download"]["preview_url"])
        self.assertEqual(preview_resp.status_code, 200)
        self.assertIn("inline;", preview_resp["Content-Disposition"])

        # History page displays the analyzed item
        hist_resp = self.client.get(reverse("downloads:history"))
        self.assertEqual(hist_resp.status_code, 200)
        self.assertContains(hist_resp, "C8xYz123AbC")

    def test_invalid_and_restricted_urls_rejected(self) -> None:
        # 1. Non-Instagram domain
        bad_domain = self.client.post(
            reverse("downloads:analyze_api"),
            data=json.dumps({"url": "https://example.com/reel/12345/"}),
            content_type="application/json",
            HTTP_ACCEPT="application/json",
        )
        self.assertEqual(bad_domain.status_code, 400)
        self.assertEqual(bad_domain.json()["code"], "unsupported_domain")

        # 2. Private / restricted stories endpoint
        restricted = self.client.post(
            reverse("downloads:analyze_api"),
            data=json.dumps({"url": "https://www.instagram.com/stories/private_user/12345/"}),
            content_type="application/json",
            HTTP_ACCEPT="application/json",
        )
        self.assertEqual(restricted.status_code, 400)
        self.assertEqual(restricted.json()["code"], "restricted_content")

    def test_unauthorized_cross_session_download_token_rejected(self) -> None:
        # Client A analyzes a URL
        resp = self.client.post(
            reverse("downloads:analyze_api"),
            data=json.dumps({"url": "https://www.instagram.com/p/C9pQr456LmN/"}),
            content_type="application/json",
            HTTP_ACCEPT="application/json",
        )
        execute_url = resp.json()["download"]["execute_url"]

        # Client B (different session) attempts to use Client A's download token
        other_client = Client()
        unauth_resp = other_client.get(execute_url, HTTP_ACCEPT="application/json")
        self.assertEqual(unauth_resp.status_code, 403)
        self.assertEqual(unauth_resp.json()["code"], "unauthorized_download")

    def test_single_media_does_not_enable_carousel(self) -> None:
        resp = self.client.post(
            reverse("downloads:analyze_api"),
            data=json.dumps({"url": "https://www.instagram.com/reel/C8xSinglePost/"}),
            content_type="application/json",
            HTTP_ACCEPT="application/json",
        )
        self.assertEqual(resp.status_code, 200)
        dl = resp.json()["download"]
        self.assertFalse(dl["is_carousel"])
        self.assertEqual(dl["carousel_count"], 1)
        self.assertEqual(dl["zip_url"], "")

    def test_multiple_media_carousel_detection_individual_and_zip_download(self) -> None:
        import io
        import zipfile

        # Analyze a post identified as a multi-media carousel
        resp = self.client.post(
            reverse("downloads:analyze_api"),
            data=json.dumps({"url": "https://www.instagram.com/p/carouselPost99/"}),
            content_type="application/json",
            HTTP_ACCEPT="application/json",
        )
        self.assertEqual(resp.status_code, 200)
        payload = resp.json()
        dl = payload["download"]

        # 1. Multiple media detection
        self.assertTrue(dl["is_carousel"])
        self.assertEqual(dl["carousel_count"], 3)
        self.assertEqual(len(dl["media_items"]), 3)

        # 2. Meaningful filenames and types
        item1 = dl["media_items"][0]
        self.assertEqual(item1["index"], 1)
        self.assertEqual(item1["type"], "image")
        self.assertEqual(item1["filename"], "instagram_01.jpg")

        item2 = dl["media_items"][1]
        self.assertEqual(item2["index"], 2)
        self.assertEqual(item2["type"], "video")
        self.assertEqual(item2["filename"], "instagram_02.mp4")

        item3 = dl["media_items"][2]
        self.assertEqual(item3["index"], 3)
        self.assertEqual(item3["type"], "image")
        self.assertEqual(item3["filename"], "instagram_03.jpg")

        execute_url = dl["execute_url"]

        # 3. Individual slide download
        item2_resp = self.client.get(f"{execute_url}?item=2")
        self.assertEqual(item2_resp.status_code, 200)
        self.assertEqual(item2_resp["Content-Type"], "video/mp4")
        self.assertIn('filename="instagram_02.mp4"', item2_resp["Content-Disposition"])

        # 4. Individual slide preview
        item1_prev = self.client.get(f"{execute_url}?item=1&preview=1")
        self.assertEqual(item1_prev.status_code, 200)
        self.assertEqual(item1_prev["Content-Type"], "image/jpeg")
        self.assertIn('inline; filename="instagram_01.jpg"', item1_prev["Content-Disposition"])

        # 5. Download All (ZIP packaging)
        zip_resp = self.client.get(f"{execute_url}?zip=1")
        self.assertEqual(zip_resp.status_code, 200)
        self.assertEqual(zip_resp["Content-Type"], "application/zip")
        self.assertIn("carouselPost99", zip_resp["Content-Disposition"])

        # Verify ZIP contains all items
        zf = zipfile.ZipFile(io.BytesIO(zip_resp.content))
        zip_names = zf.namelist()
        self.assertIn("instagram_01.jpg", zip_names)
        self.assertIn("instagram_02.mp4", zip_names)
        self.assertIn("instagram_03.jpg", zip_names)

    def test_ssrf_and_malicious_urls_rejected(self) -> None:
        # 1. Reject embedded userinfo/credentials
        resp_userinfo = self.client.post(
            reverse("downloads:analyze_api"),
            data=json.dumps({"url": "https://admin:secret@instagram.com/p/validcode1/"}),
            content_type="application/json",
            HTTP_ACCEPT="application/json",
        )
        self.assertEqual(resp_userinfo.status_code, 400)
        self.assertEqual(resp_userinfo.json()["code"], "invalid_url")

        # 2. Reject non-standard ports
        resp_port = self.client.post(
            reverse("downloads:analyze_api"),
            data=json.dumps({"url": "https://instagram.com:8443/p/validcode1/"}),
            content_type="application/json",
            HTTP_ACCEPT="application/json",
        )
        self.assertEqual(resp_port.status_code, 400)
        self.assertEqual(resp_port.json()["code"], "invalid_port")

        # 3. Reject localhost and private IP targets
        resp_local = self.client.post(
            reverse("downloads:analyze_api"),
            data=json.dumps({"url": "http://127.0.0.1/p/validcode1/"}),
            content_type="application/json",
            HTTP_ACCEPT="application/json",
        )
        self.assertEqual(resp_local.status_code, 400)
        self.assertEqual(resp_local.json()["code"], "unsupported_domain")

        # 4. Reject cloud metadata IP
        resp_meta = self.client.post(
            reverse("downloads:analyze_api"),
            data=json.dumps({"url": "http://169.254.169.254/latest/meta-data/"}),
            content_type="application/json",
            HTTP_ACCEPT="application/json",
        )
        self.assertEqual(resp_meta.status_code, 400)
        self.assertEqual(resp_meta.json()["code"], "unsupported_domain")

    def test_cdn_url_ssrf_validator(self) -> None:
        from apps.downloads.extractor import is_safe_cdn_url

        # Legitimate Meta CDN
        self.assertTrue(is_safe_cdn_url("https://scontent.cdninstagram.com/v/t51/video.mp4", check_dns=False))
        self.assertTrue(is_safe_cdn_url("https://video.fbcdn.net/v/t1/sample.mp4", check_dns=False))

        # Malicious SSRF targets
        self.assertFalse(is_safe_cdn_url("http://169.254.169.254/latest/meta-data/", check_dns=False))
        self.assertFalse(is_safe_cdn_url("http://127.0.0.1:8000/admin/", check_dns=False))
        self.assertFalse(is_safe_cdn_url("https://admin:pass@cdninstagram.com/video.mp4", check_dns=False))
        self.assertFalse(is_safe_cdn_url("https://cdninstagram.com:8080/video.mp4", check_dns=False))
        self.assertFalse(is_safe_cdn_url("https://attacker-cdninstagram.com/video.mp4", check_dns=False))
        self.assertFalse(is_safe_cdn_url("ftp://cdninstagram.com/video.mp4", check_dns=False))

    def test_health_check_endpoint(self) -> None:
        resp = self.client.get(reverse("core:health_check"))
        self.assertEqual(resp.status_code, 200)
        data = resp.json()
        self.assertEqual(data["status"], "operational")
        self.assertEqual(data["service"], "instasave-hub")

    def test_format_query_metadata_and_thumbnail_downloads(self) -> None:
        resp = self.client.post(
            reverse("downloads:analyze_api"),
            data=json.dumps({"url": "https://www.instagram.com/reel/FmtReel123/"}),
            content_type="application/json",
            HTTP_ACCEPT="application/json",
        )
        self.assertEqual(resp.status_code, 200)
        exec_url = resp.json()["download"]["execute_url"]

        meta_resp = self.client.get(f"{exec_url}?format=metadata")
        self.assertEqual(meta_resp.status_code, 200)
        self.assertIn("application/json", meta_resp["Content-Type"])
        self.assertIn("insave-metadata-FmtReel123.json", meta_resp["Content-Disposition"])
        meta_json = json.loads(meta_resp.content.decode("utf-8"))
        self.assertEqual(meta_json["shortcode"], "FmtReel123")
        self.assertIn("technical_metadata", meta_json)

        thumb_resp = self.client.get(f"{exec_url}?format=thumbnail")
        self.assertEqual(thumb_resp.status_code, 200)
        self.assertEqual(thumb_resp["Content-Type"], "image/jpeg")
        self.assertIn("insave-cover-FmtReel123.jpg", thumb_resp["Content-Disposition"])

    def test_profile_url_analysis_and_restricted_paths(self) -> None:
        prof_resp = self.client.post(
            reverse("downloads:analyze_api"),
            data=json.dumps({"url": "https://www.instagram.com/natgeo/"}),
            content_type="application/json",
            HTTP_ACCEPT="application/json",
        )
        self.assertEqual(prof_resp.status_code, 200)
        self.assertEqual(prof_resp.json()["download"]["content_type"], "profile")

        for restricted in (
            "https://www.instagram.com/stories/natgeo/123456/",
            "https://www.instagram.com/direct/inbox/",
            "https://www.instagram.com/accounts/login/",
        ):
            r = self.client.post(
                reverse("downloads:analyze_api"),
                data=json.dumps({"url": restricted}),
                content_type="application/json",
                HTTP_ACCEPT="application/json",
            )
            self.assertEqual(r.status_code, 400)

    def test_cleanup_expired_data_command(self) -> None:
        from datetime import timedelta
        from io import StringIO

        from django.contrib.auth import get_user_model
        from django.core.management import call_command
        from django.utils import timezone

        from apps.advertisements.models import FreeAccessSession
        from apps.downloads.models import DownloadAttempt

        User = get_user_model()
        owner = User.objects.create_user(username="keep_user", password="KeepUser123!")
        stale_time = timezone.now() - timedelta(days=45)

        stale_free = FreeAccessSession.objects.create(
            session_key="old-sess",
            ip_hash="oldhash",
            started_at=stale_time,
            expires_at=stale_time + timedelta(hours=24),
            is_active=True,
        )
        stale_dl = Download.objects.create(
            user=None,
            session_key="old-sess",
            source_url="https://www.instagram.com/p/OldAnon1/",
            shortcode="OldAnon1",
            content_type=Download.ContentType.IMAGE,
        )
        Download.objects.filter(pk=stale_dl.pk).update(created_at=stale_time)

        keep_dl = Download.objects.create(
            user=owner,
            session_key="keep-sess",
            source_url="https://www.instagram.com/p/KeepUser1/",
            shortcode="KeepUser1",
            content_type=Download.ContentType.IMAGE,
        )
        Download.objects.filter(pk=keep_dl.pk).update(created_at=stale_time)

        stale_attempt = DownloadAttempt.objects.create(
            raw_url="https://www.instagram.com/p/OldAnon1/",
            ip_hash="oldhash",
            status=DownloadAttempt.AttemptStatus.INVALID_URL,
        )
        DownloadAttempt.objects.filter(pk=stale_attempt.pk).update(created_at=stale_time)

        out = StringIO()
        call_command("cleanup_expired_data", days=30, stdout=out)
        self.assertFalse(FreeAccessSession.objects.filter(pk=stale_free.pk).exists())
        self.assertFalse(Download.objects.filter(pk=stale_dl.pk).exists())
        self.assertFalse(DownloadAttempt.objects.filter(pk=stale_attempt.pk).exists())
        self.assertTrue(Download.objects.filter(pk=keep_dl.pk).exists())
        self.assertIn("Cleanup complete", out.getvalue())

