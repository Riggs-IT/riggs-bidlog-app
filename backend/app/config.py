from functools import lru_cache
import os
from typing import Literal
from uuid import UUID

from pydantic import model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    app_name: str = "Riggs Bid Log"
    app_version: str = "0.1.0"
    app_env: Literal["development", "production"] = "development"

    auth_mode: Literal["entra", "dev"] = "entra"

    entra_tenant_id: str = ""
    entra_client_id: str = ""
    entra_client_secret: str = ""
    entra_redirect_uri: str = ""
    entra_post_logout_redirect_uri: str = ""
    entra_data_api_scope: str = ""

    bid_log_delegated_auth_enabled: bool = False
    bid_log_delegated_writes_enabled: bool = False
    bid_log_award_async_enabled: bool = False  # gated independently from production API/worker

    # Accounting write services retain dedicated credentials.
    accounting_award_clients_enabled: bool = False
    accounting_award_client_edits_enabled: bool = False
    accounting_contract_documents_enabled: bool = False
    accounting_contract_review_writes_enabled: bool = False
    accounting_ticket_writes_enabled: bool = False
    n6_accounting_review_enabled: bool = False
    n6_numbering_assignment_enabled: bool = False
    accounting_delegated_auth_enabled: bool = False
    accounting_projects_enabled: bool = False
    accounting_projects_dev_read_enabled: bool = False
    accounting_project_followup_writes_enabled: bool = False
    accounting_data_api_client_token: str = ""
    accounting_data_api_cf_access_client_id: str = ""
    accounting_data_api_cf_access_client_secret: str = ""

    session_secret: str = ""
    session_cookie_secure: bool = True
    session_max_age_seconds: int = 28800
    session_idle_timeout_seconds: int = 3600

    dev_auth_entra_object_id: str = ""

    # Optional until provisioned. Missing means ALL private Admin routes deny.
    admin_owner_entra_object_id: str = ""
    # Fail-closed pin for the one approved second administrator (EID 176).
    # Populate using a secure Cloud Run/Secret Manager setting, never Git.
    admin_secondary_entra_object_id: str = ""

    # Owner-only Power Platform monitoring. SSO and the experimental runtime
    # reader are independently opt-in; encrypted vault custody is server-only.
    # The historical separate Connect flow remains a consent fallback.
    power_platform_monitoring_enabled: bool = False
    power_platform_refresh_enabled: bool = False  # opt-in encrypted offline_access custody
    power_platform_sso_enabled: bool = False  # opt-in same-login resource exchange
    power_platform_runtime_probe_enabled: bool = False  # unsupported API canary ONLY
    power_platform_redirect_uri: str = ""
    power_platform_token_key: str = ""  # Secret Manager -> Cloud Run env
    power_platform_firestore_collection: str = "riggs_power_platform_connections"

    data_api_base_url: str = "https://api.riggsdata.net"
    data_api_client_token: str = ""

    data_api_cf_access_client_id: str = ""
    data_api_cf_access_client_secret: str = ""

    data_api_connect_timeout_seconds: float = 3.0
    data_api_read_timeout_seconds: float = 5.0
    data_api_dashboard_read_timeout_seconds: float = 15.0

    model_config = SettingsConfigDict(
        env_file=".env",
        env_file_encoding="utf-8",
        case_sensitive=False,
        extra="ignore",
    )

    @property
    def is_production_runtime(self) -> bool:
        return (
            self.app_env == "production"
            or bool(os.getenv("K_SERVICE"))
        )

    @property
    def session_revision(self) -> str:
        cloud_run_revision = (
            os.getenv("K_REVISION", "")
            .strip()
        )

        if cloud_run_revision:
            return cloud_run_revision

        return (
            self.app_version.strip()
            or "development"
        )

    @property
    def entra_metadata_url(self) -> str:
        return (
            "https://login.microsoftonline.com/"
            f"{self.entra_tenant_id}"
            "/v2.0/.well-known/openid-configuration"
        )

    @property
    def entra_oauth_scope(self) -> str:
        scopes = [
            "openid",
            "profile",
            "email",
        ]
        # One-login opt-in requests an encrypted renewable grant. Only the
        # independently pinned Administration owner may persist it.
        if self.power_platform_sso_enabled and self.power_platform_refresh_enabled:
            scopes.append("offline_access")

        if self.bid_log_delegated_auth_enabled or self.accounting_delegated_auth_enabled:
            delegated_scope = (
                self.entra_data_api_scope
                .strip()
            )

            if delegated_scope:
                scopes.append(
                    delegated_scope
                )

        return " ".join(
            scopes
        )

    @property
    def entra_configured(self) -> bool:
        base_configured = all(
            [
                self.entra_tenant_id,
                self.entra_client_id,
                self.entra_client_secret,
                self.entra_redirect_uri,
                self.session_secret,
            ]
        )

        if not base_configured:
            return False

        if self.bid_log_delegated_auth_enabled or self.accounting_delegated_auth_enabled:
            return bool(
                self.entra_data_api_scope
                .strip()
            )

        return True

    @property
    def data_api_base_configured(self) -> bool:
        value = self.data_api_base_url.strip()

        if value.startswith("https://"):
            return True

        return (
            self.app_env == "development"
            and value.startswith("http://")
        )

    @property
    def data_api_cf_access_configured(self) -> bool:
        return bool(
            self.data_api_cf_access_client_id.strip()
            and self.data_api_cf_access_client_secret.strip()
        )

    @property
    def data_api_bid_log_configured(self) -> bool:
        return bool(
            self.data_api_base_configured
            and self.data_api_client_token.strip()
            and self.data_api_cf_access_configured
        )

    @model_validator(mode="after")
    def validate_security_configuration(self):
        cf_id = self.data_api_cf_access_client_id.strip()
        cf_secret = (
            self.data_api_cf_access_client_secret.strip()
        )

        if bool(cf_id) != bool(cf_secret):
            raise ValueError(
                "DATA_API_CF_ACCESS_CLIENT_ID and "
                "DATA_API_CF_ACCESS_CLIENT_SECRET must either "
                "both be configured or both be blank."
            )

        if self.power_platform_sso_enabled and not self.power_platform_refresh_enabled:
            raise ValueError("POWER_PLATFORM_SSO_ENABLED requires POWER_PLATFORM_REFRESH_ENABLED.")
        if self.power_platform_runtime_probe_enabled and not self.power_platform_refresh_enabled:
            raise ValueError("POWER_PLATFORM_RUNTIME_PROBE_ENABLED requires POWER_PLATFORM_REFRESH_ENABLED.")

        if self.data_api_connect_timeout_seconds <= 0:
            raise ValueError(
                "DATA_API_CONNECT_TIMEOUT_SECONDS must be "
                "greater than zero."
            )

        if self.data_api_read_timeout_seconds <= 0:
            raise ValueError(
                "DATA_API_READ_TIMEOUT_SECONDS must be "
                "greater than zero."
            )
        if self.data_api_dashboard_read_timeout_seconds <= 0:
            raise ValueError(
                "DATA_API_DASHBOARD_READ_TIMEOUT_SECONDS must be "
                "greater than zero."
            )

        if self.session_max_age_seconds <= 0:
            raise ValueError(
                "SESSION_MAX_AGE_SECONDS must be greater than zero."
            )

        if self.session_idle_timeout_seconds <= 0:
            raise ValueError(
                "SESSION_IDLE_TIMEOUT_SECONDS must be "
                "greater than zero."
            )

        if (
            self.session_idle_timeout_seconds
            > self.session_max_age_seconds
        ):
            raise ValueError(
                "SESSION_IDLE_TIMEOUT_SECONDS cannot exceed "
                "SESSION_MAX_AGE_SECONDS."
            )

        # Fail closed on malformed pins; never infer the Administration
        # owner from ADMIN/MANAGEMENT_ADMIN or a browser-supplied EID.
        owner_oid = self.admin_owner_entra_object_id.strip()
        if owner_oid:
            try:
                parsed_owner_oid = UUID(owner_oid)
            except (ValueError, TypeError, AttributeError) as exc:
                raise ValueError(
                    "ADMIN_OWNER_ENTRA_OBJECT_ID must be a valid UUID."
                ) from exc
            if parsed_owner_oid.int == 0:
                raise ValueError(
                    "ADMIN_OWNER_ENTRA_OBJECT_ID cannot be the zero UUID."
                )

        secondary_oid = self.admin_secondary_entra_object_id.strip()
        if secondary_oid:
            try:
                parsed_secondary_oid = UUID(secondary_oid)
            except (ValueError, TypeError, AttributeError) as exc:
                raise ValueError(
                    "ADMIN_SECONDARY_ENTRA_OBJECT_ID must be a valid UUID."
                ) from exc
            if parsed_secondary_oid.int == 0:
                raise ValueError(
                    "ADMIN_SECONDARY_ENTRA_OBJECT_ID cannot be the zero UUID."
                )
            if owner_oid and UUID(owner_oid) == parsed_secondary_oid:
                raise ValueError(
                    "Administration owner and secondary identity cannot match."
                )

        if self.auth_mode == "dev":
            if self.is_production_runtime:
                raise ValueError(
                    "AUTH_MODE=dev is only allowed for local "
                    "development and is blocked on Cloud Run."
                )

            object_id = (
                self.dev_auth_entra_object_id.strip()
            )

            if not object_id:
                raise ValueError(
                    "DEV_AUTH_ENTRA_OBJECT_ID is required "
                    "when AUTH_MODE=dev."
                )

            try:
                UUID(object_id)
            except (
                ValueError,
                TypeError,
                AttributeError,
            ) as exc:
                raise ValueError(
                    "DEV_AUTH_ENTRA_OBJECT_ID must be a valid GUID."
                ) from exc

            if not self.data_api_bid_log_configured:
                raise ValueError(
                    "Bid Log Data API and Cloudflare credentials "
                    "must be configured when AUTH_MODE=dev."
                )

        if self.is_production_runtime:
            if self.auth_mode != "entra":
                raise ValueError(
                    "Production Bid Log authentication must "
                    "use AUTH_MODE=entra."
                )

            if not self.session_cookie_secure:
                raise ValueError(
                    "SESSION_COOKIE_SECURE must be true "
                    "in production."
                )

            if not self.entra_configured:
                raise ValueError(
                    "Microsoft Entra ID and SESSION_SECRET "
                    "must be configured in production."
                )

            if not self.data_api_bid_log_configured:
                raise ValueError(
                    "The Bid Log Riggs Data API client and "
                    "Cloudflare credentials must be configured "
                    "in production."
                )

        return self


@lru_cache
def get_settings() -> Settings:
    return Settings()
