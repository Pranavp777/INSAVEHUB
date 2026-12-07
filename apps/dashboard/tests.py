"""Tests for User Dashboard authorization and Admin Analytics permission enforcement."""
from django.contrib.auth import get_user_model
from django.core.cache import cache
from django.test import TestCase
from django.urls import reverse

User = get_user_model()


class DashboardAndAdminPermissionTests(TestCase):
    def setUp(self) -> None:
        cache.clear()
        self.regular_user = User.objects.create_user(
            username="regular_op",
            email="regular@example.com",
            password="RegularPassword123!",
        )
        self.admin_user = User.objects.create_superuser(
            username="admin_op",
            email="admin@example.com",
            password="AdminPassword123!",
        )

    def test_unauthenticated_dashboard_requests_redirect_to_login(self) -> None:
        resp = self.client.get(reverse("dashboard:index"))
        self.assertEqual(resp.status_code, 302)
        self.assertIn(reverse("accounts:login"), resp["Location"])

    def test_admin_analytics_blocks_regular_user_with_403_and_allows_staff(self) -> None:
        # Regular user receives 403 Forbidden on Admin Analytics
        self.client.login(username="regular_op", password="RegularPassword123!")
        user_dash = self.client.get(reverse("dashboard:index"))
        self.assertEqual(user_dash.status_code, 200)

        forbidden_resp = self.client.get(reverse("dashboard:admin_analytics"))
        self.assertEqual(forbidden_resp.status_code, 403)

        # Staff/Admin user receives 200 OK and can update platform configuration
        self.client.login(username="admin_op", password="AdminPassword123!")
        admin_resp = self.client.get(reverse("dashboard:admin_analytics"))
        self.assertEqual(admin_resp.status_code, 200)
        self.assertContains(admin_resp, "Admin Analytics")
        self.assertContains(admin_resp, "Server Health")
        self.assertContains(admin_resp, "Downloads by Content Type")

    def test_admin_analytics_seo_rate_limits_and_maintenance_mode(self) -> None:
        from apps.core.models import SiteConfiguration

        self.client.login(username="admin_op", password="AdminPassword123!")
        url = reverse("dashboard:admin_analytics")

        # Update SEO / AdSense settings
        seo_resp = self.client.post(
            url,
            {
                "admin_action": "update_seo_adsense",
                "site_name": "INSTASAVE HUB",
                "tagline": "Fast Public Instagram Downloader",
                "adsense_publisher_id": "pub-7764836554568456",
                "adsense_ad_slot": "8738112208",
                "google_search_console_verification": "verify-token-xyz",
                "enable_adsense": "on",
                "enable_adsense_auto_ads": "on",
            },
        )
        self.assertEqual(seo_resp.status_code, 302)
        config = SiteConfiguration.get_solo()
        self.assertEqual(config.google_search_console_verification, "verify-token-xyz")

        # Update Rate Limits
        rl_resp = self.client.post(
            url,
            {
                "admin_action": "update_rate_limits",
                "rate_limit_analyze_per_min": "20",
                "rate_limit_download_per_min": "15",
                "rate_limit_auth_per_min": "10",
                "rate_limit_password_reset_per_hour": "6",
                "rate_limit_oauth_per_min": "12",
                "rate_limit_donation_per_min": "8",
            },
        )
        self.assertEqual(rl_resp.status_code, 302)
        config = SiteConfiguration.get_solo()
        self.assertEqual(config.rate_limit_analyze_per_min, 20)
        self.assertEqual(config.rate_limit_download_per_min, 15)

        # Toggle Maintenance Mode ON -> blocks regular public visitor with 503, allows staff
        maint_on = self.client.post(url, {"admin_action": "toggle_maintenance"})
        self.assertEqual(maint_on.status_code, 302)
        self.assertTrue(SiteConfiguration.get_solo().maintenance_mode)

        staff_home = self.client.get(reverse("core:home"))
        self.assertEqual(staff_home.status_code, 200)

        anon_client = self.client_class()
        anon_home = anon_client.get(reverse("core:home"))
        self.assertEqual(anon_home.status_code, 503)

        # Toggle Maintenance Mode OFF
        self.client.post(url, {"admin_action": "toggle_maintenance"})
        self.assertFalse(SiteConfiguration.get_solo().maintenance_mode)
