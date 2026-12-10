import useStickyTableHeader from '../useStickyTableHeader.js';
import {accountingSectionAllowed} from '../portalNavigation.mjs';
import {useContractAttention} from "./ContractDocuments.jsx";
import {ARIZONA_TIME_ZONE,formatBusinessDate as formatTicketDate,formatArizonaTimestamp as formatDateTime,parseUtcInstant} from "../dateDisplay.mjs";
import AccountingContracts, {useAccountingContracts} from "./AccountingContracts.jsx";
import FloatingEditorShell from "../FloatingEditorShell.jsx";
import {RefreshButton} from "../ViewControls.jsx";
import { useEffect, useRef, useState } from "react";
import AccountingProjects, {useAccountingProjects, AccountingNotificationBell} from "./AccountingProjects.jsx";
import RiggsApplicationMenu from "../RiggsApplicationMenu.jsx";
import "./AccountingWorkspace.css";

const THEME_KEY = "riggs-theme";
const THEME_OPTIONS = ["light", "dark"];

const USAGE_SESSION_STORAGE_KEY =
  "riggs-accounting-usage-session-id";


const USAGE_HEARTBEAT_INTERVAL_MS = 30 * 1000;
const USAGE_RECENT_ACTIVITY_WINDOW_MS = 90 * 1000;
const INACTIVITY_CHECK_INTERVAL_MS = 15 * 1000;



const TICKET_STATUS_OPTIONS = [
  { value: "", label: "All statuses" },
  { value: "PENDING", label: "Pending" },
  { value: "CONFIRMED_WITH_TICKET", label: "Confirmed with ticket" },
  { value: "CONFIRMED_WITHOUT_TICKET", label: "Confirmed without ticket" },
  { value: "WORK_NOT_DONE", label: "Work not done" },
  { value: "REQUESTED_FROM_FIELD", label: "Requested from field" },
];

const EDITABLE_TICKET_STATUS_OPTIONS = TICKET_STATUS_OPTIONS.filter(
  (option) => option.value,
);

function getArizonaDateInputValue(offsetDays = 0) {
  const now = new Date();
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: ARIZONA_TIME_ZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(now);

  const values = Object.fromEntries(
    parts
      .filter((part) => part.type !== "literal")
      .map((part) => [part.type, part.value]),
  );

  const year = Number(values.year);
  const month = Number(values.month);
  const day = Number(values.day);

  const shifted = new Date(
    Date.UTC(year, month - 1, day + offsetDays, 12, 0, 0),
  );

  return [
    shifted.getUTCFullYear(),
    String(shifted.getUTCMonth() + 1).padStart(2, "0"),
    String(shifted.getUTCDate()).padStart(2, "0"),
  ].join("-");
}

function getDefaultTicketFilters() {
  return {
    search: "",
    status: "",
    source: "",
    fromDate: getArizonaDateInputValue(-6),
    throughDate: getArizonaDateInputValue(),
    includeVoided: false,
  };
}

async function readJson(response) {
  const contentType = response.headers.get("content-type") || "";
  if (!contentType.includes("application/json")) return null;

  try {
    return await response.json();
  } catch {
    return null;
  }
}

function redirectForAuthenticationFailure(response, payload) {
  if (response.status !== 401) return false;

  clearUsageSessionId();

  const detail = payload?.detail || "authentication_required";

  if (detail === "session_inactive_timeout") {
    window.location.replace("/?signed_out=timeout");
  } else if (detail === "authentication_required") {
    window.location.replace("/?signed_out=1");
  } else {
    window.location.replace(
      `/?auth_error=${encodeURIComponent(detail)}`,
    );
  }

  return true;
}


function createUsageSessionId() {
  try {
    if (window.crypto?.randomUUID) {
      return window.crypto.randomUUID();
    }
  } catch {
    // Fall through to local UUID generation.
  }

  const bytes = new Uint8Array(16);

  try {
    if (window.crypto?.getRandomValues) {
      window.crypto.getRandomValues(bytes);
    } else {
      for (let index = 0; index < bytes.length; index += 1) {
        bytes[index] = Math.floor(Math.random() * 256);
      }
    }
  } catch {
    for (let index = 0; index < bytes.length; index += 1) {
      bytes[index] = Math.floor(Math.random() * 256);
    }
  }

  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;

  const hex = Array.from(bytes, (value) =>
    value.toString(16).padStart(2, "0"),
  );

  return [
    hex.slice(0, 4).join(""),
    hex.slice(4, 6).join(""),
    hex.slice(6, 8).join(""),
    hex.slice(8, 10).join(""),
    hex.slice(10, 16).join(""),
  ].join("-");
}

function getUsageSessionId() {
  try {
    const existing = window.sessionStorage.getItem(
      USAGE_SESSION_STORAGE_KEY,
    );

    if (existing) return existing;
  } catch {
    // Tracking stays fail-open.
  }

  const created = createUsageSessionId();

  try {
    window.sessionStorage.setItem(
      USAGE_SESSION_STORAGE_KEY,
      created,
    );
  } catch {
    // The in-memory ref is enough for this page lifecycle.
  }

  return created;
}

function clearUsageSessionId() {
  try {
    window.sessionStorage.removeItem(
      USAGE_SESSION_STORAGE_KEY,
    );
  } catch {
    // Tracking must never break auth/UI.
  }
}

function getInitialThemePreference() {
  const saved = window.localStorage.getItem(THEME_KEY);
  if (THEME_OPTIONS.includes(saved)) return saved;

  return window.matchMedia?.("(prefers-color-scheme: dark)").matches
    ? "dark"
    : "light";
}

function initials(name = "") {
  return (
    name
      .split(" ")
      .filter(Boolean)
      .slice(0, 2)
      .map((part) => part[0]?.toUpperCase())
      .join("") || "R"
  );
}

function friendlyError(detail) {
  const messages = {
    entra_not_configured: "Microsoft sign-in is temporarily unavailable for Riggs Accounting.",
    authentication_required: "Sign in with your Riggs Companies Microsoft account to continue.",
    invalid_session: "Your Accounting session is no longer valid. Sign in again to continue.",
    session_inactive_timeout: "Your Accounting session expired after 1 hour of inactivity.",
    application_updated: "Riggs Accounting was updated while your session was open. Sign in again to continue.",
    microsoft_sign_in_failed: "Microsoft sign-in could not be completed. Try again, or contact Riggs IT if the problem continues.",
    microsoft_identity_missing: "Microsoft did not return the identity information Riggs Accounting needs. Try signing in again.",
    invalid_entra_object_id: "Microsoft sign-in returned an identity Riggs Accounting could not verify.",
    accounting_user_not_found: "Your Microsoft account is not authorized for Riggs Accounting.",
    accounting_user_inactive: "Your Riggs Accounting access is inactive.",
    accounting_module_disabled: "The integrated Accounting workspace is not enabled yet.",
    accounting_ticket_writes_disabled: "Ticket writes are not enabled in this workspace.",
    portal_identity_conflict: "The two application identity records disagree. Contact Riggs IT.",
    accounting_invalid_request: "The submitted ticket information is invalid or missing its current revision.",
    accounting_user_not_authorized: "Your Riggs identity is not authorized for this Accounting action.",
    accounting_admin_required: "This action requires Riggs Accounting administrator access.",
    accounting_write_access_required: "Your Riggs Accounting role is read-only.",
    accounting_identity_conflict: "Your Microsoft identity maps to conflicting Riggs Accounting records.",
    entra_tenant_not_authorized: "This Microsoft account belongs to a tenant that is not authorized.",
    data_api_cloudflare_access_rejected: "Cloudflare Access rejected the Accounting application credentials.",
    data_api_service_auth_rejected: "The Riggs Data API rejected the Accounting application credential.",
    data_api_accounting_service_auth_rejected: "The Riggs Data API rejected the Accounting application credential.",
    sql_capacity_unavailable: "RiggsDataHub is temporarily at connection capacity.",
    sql_unavailable: "RiggsDataHub is temporarily unavailable.",
    data_api_unavailable: "The Riggs Data API is temporarily unavailable.",
    invalid_data_api_response: "The Riggs Data API returned an invalid response.",
    data_api_not_configured: "The Accounting Data API client is not fully configured.",
    invalid_ticket_date_range: "The From date cannot be later than the Through date.",
    accounting_ticket_not_found: "This ticket no longer exists.",
    accounting_ticket_voided: "This ticket was voided by its source and can no longer be edited.",
    accounting_ticket_changed: "This ticket changed after you opened it. Reload the list before editing it again.",
    invalid_accounting_ticket_status: "The selected ticket status is not valid.",
    invalid_manual_accounting_ticket: "The no-order ticket is missing required or valid information.",
    accounting_job_not_found: "That job number was not found in Job Information.",
    microsoft_data_api_token_missing: "Microsoft sign-in did not return delegated Accounting access. Sign out and sign in again.",
    accounting_delegated_identity_mismatch: "Microsoft delegated access did not match your Riggs Accounting identity.",
    delegated_identity_rejected: "Microsoft delegated access was rejected. Sign out and sign in again.",
    delegated_auth_configuration_unavailable: "Delegated SharePoint access is not fully configured yet.",
    delegated_auth_unavailable: "Delegated SharePoint access is temporarily unavailable.",
    delegated_session_required: "Your delegated Microsoft session is missing. Sign out and sign in again.",
    missing_delegated_session: "Your delegated Microsoft session is missing. Sign out and sign in again.",
    delegated_session_expired: "Your delegated Microsoft session expired. Sign out and sign in again.",
    delegated_session_actor_mismatch: "Your delegated Microsoft session does not match the signed-in Accounting user.",
  };

  return messages[detail] || detail || "An unexpected application error occurred.";
}

function formatScheduleBusinessDate(value, { endDate = false } = {}) {
  if (!value) return "—";

  const match = String(value).match(
    /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2}):(\d{2}))?/,
  );

  if (!match) return String(value);

  let year = Number(match[1]);
  let month = Number(match[2]);
  let day = Number(match[3]);
  const hour = Number(match[4] || 0);
  const minute = Number(match[5] || 0);
  const second = Number(match[6] || 0);

  // Ordering Center schedule values are business-date fields. SharePoint's
  // full-day end representation arrives as 23:59:59 on the prior calendar
  // date, while the legacy Accounting report displays the following end date.
  // Preserve that business meaning instead of browser/timezone shifting it.
  if (endDate && hour === 23 && minute === 59 && second >= 59) {
    const nextDate = new Date(Date.UTC(year, month - 1, day + 1));
    year = nextDate.getUTCFullYear();
    month = nextDate.getUTCMonth() + 1;
    day = nextDate.getUTCDate();
  }

  return formatTicketDate(`${String(year).padStart(4,'0')}-${String(month).padStart(2,'0')}-${String(day).padStart(2,'0')}`);
}

function formatCurrency(value) {
  if (value === null || value === undefined || value === "") return "—";

  const amount = Number(value);
  if (!Number.isFinite(amount)) return String(value);

  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
    maximumFractionDigits: 2,
  }).format(amount);
}

function formatJobNumber(value) {
  if (value === null || value === undefined || value === "") return "No job";

  const text = String(value).trim();
  if (/^\d+\.0$/.test(text)) return text.slice(0, -2);
  return text;
}

function formatPONumber(value) {
  if (value === null || value === undefined || value === "") return "—";

  const text = String(value).trim();
  if (/^\d+\.0+$/.test(text)) return text.replace(/\.0+$/, "");
  return text;
}

function isMaterialTicket(ticket) {
  const category = String(ticket?.orderCategory || "").trim().toUpperCase();
  return category === "MATERIAL" || category === "MATERIALS";
}

function formatScheduleRange(ticket) {
  const start = formatScheduleBusinessDate(ticket?.scheduledStartDateTime);
  const end = formatScheduleBusinessDate(
    ticket?.scheduledEndDateTime,
    { endDate: true },
  );

  if (start === "—" && end === "—") return "—";
  if (start === "—") return end;
  if (end === "—" || start === end) return start;

  return `${start} – ${end}`;
}

function statusClass(statusValue, isVoided) {
  if (isVoided) return "voided";

  const ticketStatus = String(statusValue || "").toUpperCase();
  if (ticketStatus === "CONFIRMED_WITH_TICKET") return "success";
  if (ticketStatus === "CONFIRMED_WITHOUT_TICKET") return "confirmed";
  if (ticketStatus === "WORK_NOT_DONE") return "danger";
  if (ticketStatus === "REQUESTED_FROM_FIELD") return "warning";
  return "pending";
}

function statusLabel(statusValue) {
  return (
    EDITABLE_TICKET_STATUS_OPTIONS.find((option) => option.value === statusValue)?.label ||
    statusValue ||
    "Unknown"
  );
}

function ThemeControl({ preference, onChange }) {
  const nextTheme = preference === "dark" ? "light" : "dark";

  return (
    <button
      type="button"
      className="theme-toggle"
      onClick={() => onChange(nextTheme)}
      title={`Switch to ${nextTheme} mode`}
      aria-label={`Switch to ${nextTheme} mode`}
    >
      {preference === "dark" ? "☀" : "☾"}
    </button>
  );
}

function StatusDot({ tone = "neutral" }) {
  return <span className={`status-dot ${tone}`} aria-hidden="true" />;
}

function MicrosoftMark() {
  return (
    <span className="microsoft-mark" aria-hidden="true">
      <span />
      <span />
      <span />
      <span />
    </span>
  );
}

function SignInView({ authError }) {
  const params = new URLSearchParams(window.location.search);
  const signedOutValue = params.get("signed_out");

  const isSignedOut = signedOutValue === "1";

  const isTimeout =
    signedOutValue === "timeout" ||
    authError === "session_inactive_timeout";

  const isApplicationUpdated =
    authError === "application_updated";

  const hasError =
    Boolean(authError) &&
    !isTimeout &&
    !isApplicationUpdated;

  let statusLabel = "SIGN IN";
  let heading = "Sign in to Accounting";
  let message =
    "Use your Riggs Companies Microsoft account to continue.";
  let actionLabel = "Continue with Microsoft";
  let statusClassName = "";

  if (isSignedOut) {
    statusLabel = "SIGNED OUT";
    heading = "You're signed out";
    message =
      "Your Riggs Accounting session has ended securely.";
    actionLabel = "Sign back in";
    statusClassName = "success";
  } else if (isTimeout) {
    statusLabel = "SESSION ENDED";
    heading = "Your session ended";
    message = friendlyError("session_inactive_timeout");
    actionLabel = "Sign in again";
    statusClassName = "notice";
  } else if (isApplicationUpdated) {
    statusLabel = "APP UPDATED";
    heading = "Accounting was updated";
    message = friendlyError("application_updated");
    actionLabel = "Sign in again";
    statusClassName = "notice";
  } else if (hasError) {
    statusLabel = "SIGN-IN ISSUE";
    heading = "We couldn't sign you in";
    message = friendlyError(authError);
    actionLabel = "Try again";
    statusClassName = "error";
  }

  return (
    <div className="auth-page riggs-accounting">
      <div className="auth-blueprint-grid" aria-hidden="true" />

      <header className="auth-header">
        <div className="auth-company-brand">
          <div className="auth-riggs-mark">R</div>

          <div className="auth-company-copy">
            <strong>RIGGS COMPANIES</strong>
            <span>Internal Business Systems</span>
          </div>
        </div>

        <div className="auth-header-note">
          Authorized personnel only
        </div>
      </header>

      <main className="auth-layout">
        <section className="auth-intro">
          <div className="auth-kicker">
            ACCOUNTING · TICKET CONTROL · FIELD CONFIRMATIONS
          </div>

          <h1>Accounting</h1>

          <div className="auth-product-title">
            Ticket Control
          </div>

          <p className="auth-intro-copy">
            A secure internal workspace for reviewing field tickets,
            recording Accounting decisions, and maintaining a clear
            confirmation history.
          </p>

          <div className="auth-trust-list">
            <div>
              <span className="auth-trust-icon">✓</span>
              <span>
                Riggs Companies Microsoft account required
              </span>
            </div>

            <div>
              <span className="auth-trust-icon">✓</span>
              <span>
                Access limited to authorized Accounting users
              </span>
            </div>

            <div>
              <span className="auth-trust-icon">✓</span>
              <span>
                Sessions automatically expire after 1 hour of inactivity
              </span>
            </div>
          </div>
        </section>

        <section className="auth-access-column">
          <div className="auth-access-panel">
            <div
              className={`auth-state-label ${statusClassName}`}
            >
              {statusLabel}
            </div>

            <h2>{heading}</h2>

            <p className="auth-access-copy">
              {message}
            </p>

            {hasError && (
              <div className="auth-support-note" role="alert">
                If this continues, contact Riggs IT.
              </div>
            )}

            <a
              className="auth-microsoft-button"
              href={isContractsPath() ? "/api/auth/login?return_to=%2Faccounting%2Fcontracts" : "/api/auth/login?return_to=%2Faccounting"}
            >
              <span className="auth-microsoft-button-main">
                <MicrosoftMark />
                <span>{actionLabel}</span>
              </span>

              <span
                className="auth-button-arrow"
                aria-hidden="true"
              >
                →
              </span>
            </a>

            <a href="/" className="auth-protection-note">Return to Bid Log</a>
            <div className="auth-protection-note">
              Protected by Riggs Companies Microsoft authentication
            </div>
          </div>
        </section>
      </main>

      <footer className="auth-footer">
        <span>
          © {new Date().getFullYear()} Riggs Companies
        </span>

        <span>
          Accounting · Internal application
        </span>
      </footer>
    </div>
  );
}

function TicketSortHeader({
  label,
  sortKey,
  sortState,
  onSort,
  firstDirection = "asc",
  numeric = false,
}) {
  const active = sortState.key === sortKey;

  return (
    <th
      className={numeric ? "numeric sortable-column" : "sortable-column"}
      aria-sort={
        active
          ? (sortState.direction === "asc" ? "ascending" : "descending")
          : "none"
      }
    >
      <button
        type="button"
        className={active ? "table-sort-button active" : "table-sort-button"}
        onClick={() => onSort(sortKey, firstDirection)}
      >
        <span>{label}</span>
        <span className="table-sort-indicator" aria-hidden="true">
          {active ? (sortState.direction === "asc" ? "↑" : "↓") : "↕"}
        </span>
      </button>
    </th>
  );
}

function compareTicketSortValues(aValue, bValue, type, direction) {
  const multiplier = direction === "asc" ? 1 : -1;

  const missing = (value) => (
    value === null
    || value === undefined
    || String(value).trim() === ""
  );

  const aMissing = missing(aValue);
  const bMissing = missing(bValue);

  if (aMissing && bMissing) return 0;
  if (aMissing) return 1;
  if (bMissing) return -1;

  if (type === "number") {
    const aNumber = Number(aValue);
    const bNumber = Number(bValue);
    const safeA = Number.isFinite(aNumber) ? aNumber : Number.NEGATIVE_INFINITY;
    const safeB = Number.isFinite(bNumber) ? bNumber : Number.NEGATIVE_INFINITY;
    return (safeA - safeB) * multiplier;
  }

  if (type === "utcInstant") {
    const aTime = parseUtcInstant(aValue)?.valueOf();
    const bTime = parseUtcInstant(bValue)?.valueOf();
    if (aTime != null && bTime != null) return (aTime - bTime) * multiplier;
    if (aTime != null) return -1;
    if (bTime != null) return 1;
    return 0;
  }
  if (type === "date") {
    const aTime = new Date(aValue).getTime();
    const bTime = new Date(bValue).getTime();
    const safeA = Number.isFinite(aTime) ? aTime : 0;
    const safeB = Number.isFinite(bTime) ? bTime : 0;
    return (safeA - safeB) * multiplier;
  }

  return String(aValue).localeCompare(
    String(bValue),
    undefined,
    { numeric: true, sensitivity: "base" },
  ) * multiplier;
}

function ticketSortValue(ticket, key) {
  switch (key) {
    case "ticketTrackingId":
      return ticket.ticketTrackingId;
    case "ticketDate":
      return ticket.ticketDate || "";
    case "orderCategory":
      return ticket.orderCategory || "";
    case "jobName":
      return ticket.jobName || "";
    case "orderType2":
      return ticket.orderType2 || "";
    case "scheduledStartDateTime":
      return ticket.scheduledStartDateTime || "";
    case "poNumber":
      return ticket.poNumber || "";
    case "onSiteContact":
      return ticket.onSiteContact || "";
    case "supplier":
      return ticket.supplier || "";
    case "status":
      return ticket.isVoided ? "Voided" : (ticket.ticketStatusDisplay || ticket.ticketStatus || "");
    case "updatedAtUtc":
      return ticket.updatedAtUtc;
    default:
      return "";
  }
}

const TICKET_SORT_TYPES = {
  ticketTrackingId: "number",
  ticketDate: "date",
  orderCategory: "text",
  jobName: "text",
  orderType2: "text",
  scheduledStartDateTime: "date",
  poNumber: "text",
  onSiteContact: "text",
  supplier: "text",
  status: "text",
  updatedAtUtc: "utcInstant",
};

function TicketTable({ tickets, loading, error, canEdit, onEdit }) {
  const tableHeaderRef = useStickyTableHeader('accounting');
  const [sortState, setSortState] = useState({
    key: "ticketTrackingId",
    direction: "desc",
  });

  function handleSort(sortKey, firstDirection = "asc") {
    setSortState((current) => {
      if (current.key !== sortKey) {
        return { key: sortKey, direction: firstDirection };
      }

      return {
        key: sortKey,
        direction: current.direction === "asc" ? "desc" : "asc",
      };
    });
  }

  const sortedTickets = [...tickets].sort((a, b) => {
    const type = TICKET_SORT_TYPES[sortState.key] || "text";
    const result = compareTicketSortValues(
      ticketSortValue(a, sortState.key),
      ticketSortValue(b, sortState.key),
      type,
      sortState.direction,
    );

    if (result !== 0) return result;
    return Number(b.ticketTrackingId || 0) - Number(a.ticketTrackingId || 0);
  });

  if (loading) {
    return (
      <div className="ticket-state" role="status">
        <span className="ticket-state-spinner" aria-hidden="true" />
        <strong>Loading tickets</strong>
        <span>Reading the Accounting dashboard through the Riggs Data API…</span>
      </div>
    );
  }

  if (error) {
    return <div className="ticket-state"><strong>Ticket data unavailable</strong><span>The queue could not be read. Retry the data connection above.</span></div>;
  }

  if (tickets.length === 0) {
    return (
      <div className="ticket-state">
        <strong>No tickets matched</strong>
        <span>Change the filters or reset them to the most recent seven days.</span>
      </div>
    );
  }

  return (
    <div className="bid-log-table-wrap ticket-table-wrap" ref={tableHeaderRef}>
      <table className="bid-log-table ticket-table">
        <thead>
          <tr>
            <TicketSortHeader label="Ticket" sortKey="ticketTrackingId" sortState={sortState} onSort={handleSort} firstDirection="desc" />
            <TicketSortHeader label="Ticket Date" sortKey="ticketDate" sortState={sortState} onSort={handleSort} firstDirection="desc" />
            <TicketSortHeader label="Type of Order" sortKey="orderCategory" sortState={sortState} onSort={handleSort} />
            <TicketSortHeader label="Job Name" sortKey="jobName" sortState={sortState} onSort={handleSort} />
            <TicketSortHeader label="Purpose" sortKey="orderType2" sortState={sortState} onSort={handleSort} />
            <TicketSortHeader label="Schedule / Delivery" sortKey="scheduledStartDateTime" sortState={sortState} onSort={handleSort} firstDirection="desc" />
            <TicketSortHeader label="On-Site Contact" sortKey="onSiteContact" sortState={sortState} onSort={handleSort} />
            <TicketSortHeader label="Supplier" sortKey="supplier" sortState={sortState} onSort={handleSort} />
            <TicketSortHeader label="PO" sortKey="poNumber" sortState={sortState} onSort={handleSort} />
            <TicketSortHeader label="Status" sortKey="status" sortState={sortState} onSort={handleSort} />
            <TicketSortHeader label="Updated" sortKey="updatedAtUtc" sortState={sortState} onSort={handleSort} firstDirection="desc" />
          </tr>
        </thead>

        <tbody>
          {sortedTickets.map((ticket) => {
            const editable = canEdit && !ticket.isVoided;


            return (
            <tr
              key={ticket.ticketTrackingId}
              className={[
                "bid-log-data-row",
                "ticket-data-row",
                "editable-row",
                ticket.isVoided ? "voided-row" : "",
                ticket.sourceSharePointId == null ? "no-order-row" : "",
              ].filter(Boolean).join(" ")}
              tabIndex={0}
              role="button"
              aria-label={`${editable ? "Edit" : "View"} TKT-${ticket.ticketTrackingId}`}
              onClick={() => onEdit(ticket)}
              onKeyDown={(event) => {
                if (event.key === "Enter" || event.key === " ") {
                  event.preventDefault();
                  onEdit(ticket);
                }
              }}
            >
              <td>
                <div className="ticket-id-cell">
                  <strong>TKT-{ticket.ticketTrackingId}</strong>
                  {ticket.sourceSharePointId == null && (
                    <span className="no-order-badge">NO ORDER</span>
                  )}
                </div>
              </td>

              <td className="nowrap">{formatTicketDate(ticket.ticketDate)}</td>
              <td>{ticket.orderCategory || "—"}</td>
              <td>{ticket.jobName || "—"}</td>
              <td>{ticket.orderType2 || "—"}</td>
              <td>
                <div className="ticket-primary-cell compact schedule-delivery-cell">
                  <strong>{formatScheduleRange(ticket)}</strong>
                  <span>{isMaterialTicket(ticket) ? "Est. delivery" : "Scheduled"}</span>
                </div>
              </td>
              <td>{ticket.onSiteContact || "—"}</td>
              <td>{ticket.supplier || "—"}</td>
              <td className="nowrap">{formatPONumber(ticket.poNumber)}</td>

              <td className="ticket-status-cell">
                <span className={`project-status-pill ticket-status ${statusClass(ticket.ticketStatus, ticket.isVoided)}`} title={ticket.isVoided ? "Voided" : ticket.ticketStatusDisplay}>
                  {ticket.isVoided ? "Voided" : ticket.ticketStatusDisplay}
                </span>
              </td>

              <td>
                <div className="ticket-primary-cell compact">
                  <strong>{ticket.updatedBy || "System"}</strong>
                  <span>{formatDateTime(ticket.updatedAtUtc)}</span>
                </div>
              </td>

            </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}


function ManualTicketEditor({ onClose, onCreated }) {
  const [uncertain, setUncertain] = useState(false);
  const [form, setForm] = useState({
    ticketDate: getArizonaDateInputValue(),
    jobNumber: "",
    jobName: "",
    supplier: "",
    orderCategory: "",
    orderType2: "",
    poNumber: "",
    costCode: "",
    totalCost: "",
    onSiteContact: "",
    additionalInformation: "",
    ticketStatus: "CONFIRMED_WITH_TICKET",
    notes: "",
  });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState(null);
  const [jobContext, setJobContext] = useState(null);
  const [jobLookupState, setJobLookupState] = useState("idle");
  const [jobLookupError, setJobLookupError] = useState(null);

  useEffect(() => {
    function onKeyDown(event) {
      if (event.key === "Escape" && !saving) onClose();
    }

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose, saving]);

  useEffect(() => {
    const jobNumber = form.jobNumber.trim();

    if (!jobNumber) {
      setJobContext(null);
      setJobLookupState("idle");
      setJobLookupError(null);
      setForm((current) => ({
        ...current,
        jobName: "",
        onSiteContact: "",
      }));
      return undefined;
    }

    let cancelled = false;
    setJobLookupState("loading");
    setJobLookupError(null);

    const timer = window.setTimeout(async () => {
      try {
        const response = await fetch(
          `/api/accounting/tickets/manual/job-context?jobNumber=${encodeURIComponent(jobNumber)}`,
          {
            credentials: "same-origin",
            headers: { Accept: "application/json" },
          },
        );

        const payload = await readJson(response);

        if (cancelled) return;
        if (redirectForAuthenticationFailure(response, payload)) return;

        if (!response.ok || !payload) {
          setJobContext(null);
          setJobLookupState("error");
          setJobLookupError(payload?.detail || `HTTP ${response.status}`);
          setForm((current) => ({
            ...current,
            jobName: "",
            onSiteContact: "",
          }));
          return;
        }

        setJobContext(payload);
        setJobLookupState("ready");
        setJobLookupError(null);
        setForm((current) => ({
          ...current,
          jobNumber: payload.jobNumber || current.jobNumber,
          jobName: payload.jobName || "",
          onSiteContact: payload.defaultOnSiteContact || "",
        }));
      } catch {
        if (cancelled) return;
        setJobContext(null);
        setJobLookupState("error");
        setJobLookupError("Unable to reach the Accounting backend.");
        setForm((current) => ({
          ...current,
          jobName: "",
          onSiteContact: "",
        }));
      }
    }, 400);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [form.jobNumber]);

  function updateField(field, value) {
    setForm((current) => ({ ...current, [field]: value }));
  }

  async function createTicket(event) {
    event.preventDefault();
    if (uncertain || saving) return;
    setSaving(true);
    setError(null);

    const trimmedJobNumber = form.jobNumber.trim();
    const trimmedJobName = form.jobName.trim();

    if (
      !form.ticketDate
      || !trimmedJobNumber
      || !trimmedJobName
      || jobLookupState !== "ready"
      || !jobContext
    ) {
      setError(jobLookupError || "invalid_manual_accounting_ticket");
      setSaving(false);
      return;
    }

    const totalCost = form.totalCost.trim() === "" ? null : Number(form.totalCost);
    if (totalCost !== null && (!Number.isFinite(totalCost) || totalCost < 0)) {
      setError("invalid_manual_accounting_ticket");
      setSaving(false);
      return;
    }

    try {
      const response = await fetch("/api/accounting/tickets/manual", {
        method: "POST",
        credentials: "same-origin",
        headers: {
          Accept: "application/json",
          "Content-Type": "application/json",
          "X-Riggs-Accounting-Write": "1",
        },
        body: JSON.stringify({
          ticketDate: form.ticketDate,
          jobNumber: trimmedJobNumber,
          jobName: trimmedJobName,
          supplier: form.supplier.trim() || null,
          orderCategory: form.orderCategory.trim() || null,
          orderType2: form.orderType2.trim() || null,
          poNumber: form.poNumber.trim() || null,
          costCode: form.costCode.trim() || null,
          totalCost,
          onSiteContact: form.onSiteContact.trim() || null,
          additionalInformation: form.additionalInformation.trim() || null,
          ticketStatus: form.ticketStatus,
          notes: form.notes.trim() || null,
        }),
      });

      const payload = await readJson(response);

      if (redirectForAuthenticationFailure(response, payload)) return;

      if (!response.ok || !payload) {
        if (response.status >= 500 || response.ok) {setUncertain(true); setError("Outcome unknown. Close and verify the ticket list before creating another ticket.");}
        else setError(payload?.detail || `HTTP ${response.status}`);
        setSaving(false);
        return;
      }

      await onCreated(payload);
    } catch {
      setUncertain(true);
      setError("Outcome unknown. Close and verify the ticket list before creating another ticket.");
      setSaving(false);
    }
  }

  return (
    <FloatingEditorShell eyebrow="PROCESS EXCEPTION" title="Add no-order ticket" subtitle="Create a ticket confirmation when the field bypassed the Ordering Center." backLabel="Back to Ticket Confirmation" onClose={onClose} saving={saving} className="bid-log-edit-drawer" scrollSurface>
          <div className="manual-ticket-warning">
            <strong>No Ordering Center order</strong>
            <span>This will be highlighted in Accounting so the process exception can be identified and followed up.</span>
          </div>

          <form className="manual-ticket-form" onSubmit={createTicket}>
            <div className="manual-ticket-form-grid">
              <label>
                <span>Ticket date *</span>
                <input type="date" value={form.ticketDate} onChange={(event) => updateField("ticketDate", event.target.value)} required disabled={saving} />
              </label>

              <label>
                <span>Starting status *</span>
                <select value={form.ticketStatus} onChange={(event) => updateField("ticketStatus", event.target.value)} disabled={saving}>
                  {EDITABLE_TICKET_STATUS_OPTIONS.map((option) => (
                    <option key={option.value} value={option.value}>{option.label}</option>
                  ))}
                </select>
              </label>

              <label>
                <span>Job number *</span>
                <input
                  type="text"
                  maxLength="50"
                  value={form.jobNumber}
                  onChange={(event) => updateField("jobNumber", event.target.value)}
                  placeholder="26590"
                  required
                  disabled={saving}
                  autoComplete="off"
                />
                <small className={`manual-field-help ${jobLookupState === "error" ? "is-error" : ""}`}>
                  {jobLookupState === "loading" && "Looking up Job Information…"}
                  {jobLookupState === "ready" && "Job Information matched."}
                  {jobLookupState === "error" && friendlyError(jobLookupError)}
                  {jobLookupState === "idle" && "Enter a Job Number to load the project and field contacts."}
                </small>
              </label>

              <label>
                <span>Job name *</span>
                <input
                  type="text"
                  maxLength="250"
                  value={form.jobName}
                  placeholder="Loaded from Job Information"
                  required
                  readOnly
                  disabled={saving}
                  className="manual-readonly-field"
                />
                <small className="manual-field-help">Automatically filled from Job Information.</small>
              </label>

              <label>
                <span>Supplier / vendor</span>
                <input type="text" maxLength="200" value={form.supplier} onChange={(event) => updateField("supplier", event.target.value)} disabled={saving} />
              </label>

              <label>
                <span>Type of order</span>
                <input type="text" maxLength="50" value={form.orderCategory} onChange={(event) => updateField("orderCategory", event.target.value)} placeholder="Materials, Concrete…" disabled={saving} />
              </label>

              <label>
                <span>Purpose</span>
                <input type="text" maxLength="250" value={form.orderType2} onChange={(event) => updateField("orderType2", event.target.value)} disabled={saving} />
              </label>

              <label>
                <span>On-site contact</span>
                <select
                  value={form.onSiteContact}
                  onChange={(event) => updateField("onSiteContact", event.target.value)}
                  disabled={uncertain || saving || jobLookupState !== "ready"}
                >
                  <option value="">No contact selected</option>
                  {(jobContext?.contacts || []).map((contact) => (
                    <option
                      key={`${contact.role}:${contact.displayName}:${contact.phoneNumber || ""}`}
                      value={contact.contactValue || contact.displayName}
                    >
                      {contact.contactValue || contact.displayName} — {contact.role === "FIELD_SUPPORT" ? "Field Support" : contact.role === "SUPERINTENDENT" ? "Superintendent" : contact.role === "FOREMAN" ? "Foreman" : "APM"}
                    </option>
                  ))}
                </select>
                <small className="manual-field-help">Defaults from the job; choose another Foreman, Superintendent, Field Support, or APM when needed.</small>
              </label>

              <label>
                <span>PO number</span>
                <input type="text" maxLength="50" value={form.poNumber} onChange={(event) => updateField("poNumber", event.target.value)} disabled={saving} />
              </label>

              <label>
                <span>Cost code</span>
                <input type="text" maxLength="50" value={form.costCode} onChange={(event) => updateField("costCode", event.target.value)} disabled={saving} />
              </label>

              <label>
                <span>Total cost</span>
                <input type="number" min="0" step="0.01" value={form.totalCost} onChange={(event) => updateField("totalCost", event.target.value)} placeholder="0.00" disabled={saving} />
              </label>
            </div>

            <label className="manual-ticket-wide-field">
              <span>Additional information</span>
              <textarea rows="3" maxLength="4000" value={form.additionalInformation} onChange={(event) => updateField("additionalInformation", event.target.value)} placeholder="What was ordered or what Accounting received from the field…" disabled={saving} />
            </label>

            <label className="manual-ticket-wide-field">
              <span>Accounting notes</span>
              <textarea rows="4" maxLength="4000" value={form.notes} onChange={(event) => updateField("notes", event.target.value)} placeholder="Why this ticket is being entered without an Ordering Center order…" disabled={saving} />
            </label>

            {error && (
              <div className="editor-error" role="alert">
                <strong>Ticket not created</strong>
                <span>{friendlyError(error)}</span>
              </div>
            )}

            <div className="ticket-editor-actions">
              <button type="button" className="secondary-button" onClick={onClose} disabled={saving}>Cancel</button>
              <button type="submit" className="primary-button" disabled={uncertain || saving || jobLookupState !== "ready"}>{saving ? "Creating…" : "Create no-order ticket"}</button>
            </div>
          </form>
    </FloatingEditorShell>
  );
}

function TicketEditor({ ticket, onClose, onSaved, canEdit }) {
  const [detail, setDetail] = useState(null);
  const [history, setHistory] = useState([]);
  const [detailLoading, setDetailLoading] = useState(true);
  const [ticketStatus, setTicketStatus] = useState(ticket.ticketStatus);
  const [notes, setNotes] = useState(ticket.notes || "");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState(null);

  const current = detail || ticket;
  const writable = canEdit && detail && !detail.isVoided && /^[0-9a-fA-F]{16}$/.test(detail.rowVersion || "");

  useEffect(() => {
    let cancelled = false;

    async function loadTicketContext() {
      setDetailLoading(true);
      setError(null);

      try {
        const [detailResponse, historyResponse] = await Promise.all([
          fetch(`/api/accounting/tickets/${ticket.ticketTrackingId}`, {
            credentials: "same-origin",
            headers: { Accept: "application/json" },
          }),
          fetch(`/api/accounting/tickets/${ticket.ticketTrackingId}/history`, {
            credentials: "same-origin",
            headers: { Accept: "application/json" },
          }),
        ]);

        const [detailPayload, historyPayload] = await Promise.all([
          readJson(detailResponse),
          readJson(historyResponse),
        ]);

        if (cancelled) return;

        if (
          redirectForAuthenticationFailure(detailResponse, detailPayload) ||
          redirectForAuthenticationFailure(historyResponse, historyPayload)
        ) {
          return;
        }

        if (!detailResponse.ok || !detailPayload) {
          setError(detailPayload?.detail || `HTTP ${detailResponse.status}`);
          setDetailLoading(false);
          return;
        }

        if (!historyResponse.ok || !Array.isArray(historyPayload)) {
          setError(historyPayload?.detail || `HTTP ${historyResponse.status}`);
          setDetailLoading(false);
          return;
        }

        setDetail(detailPayload);
        setHistory(historyPayload);
        setTicketStatus(detailPayload.ticketStatus);
        setNotes(detailPayload.notes || "");
        setDetailLoading(false);
      } catch {
        if (!cancelled) {
          setError("Unable to load ticket detail and history.");
          setDetailLoading(false);
        }
      }
    }

    void loadTicketContext();

    return () => {
      cancelled = true;
    };
  }, [ticket.ticketTrackingId]);

  useEffect(() => {
    function onKeyDown(event) {
      if (event.key === "Escape" && !saving) onClose();
    }

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose, saving]);

  async function saveTicket(event) {
    event.preventDefault();
    if (!writable || saving) return;
    setSaving(true);
    setError(null);

    try {
      const response = await fetch(`/api/accounting/tickets/${ticket.ticketTrackingId}`, {
        method: "PATCH",
        credentials: "same-origin",
        headers: {
          Accept: "application/json",
          "Content-Type": "application/json",
          "X-Riggs-Accounting-Write": "1",
        },
        body: JSON.stringify({
          ticketStatus,
          notes: notes.trim() || null,
          expectedRowVersion: current.rowVersion || null,
        }),
      });

      const payload = await readJson(response);

      if (redirectForAuthenticationFailure(response, payload)) {
        return;
      }

      if (!response.ok || !payload) {
        setError(payload?.detail || `HTTP ${response.status}`);
        setSaving(false);
        return;
      }

      await onSaved(payload);
    } catch {
      setError("Unable to reach the Accounting backend.");
      setSaving(false);
    }
  }

  return (
    <FloatingEditorShell eyebrow="ACCOUNTING TICKET" title={`TKT-${ticket.ticketTrackingId}`} subtitle={`${formatTicketDate(current.ticketDate)} · Job ${formatJobNumber(current.jobNumber)}`} backLabel="Back to Ticket Confirmation" onClose={onClose} saving={saving} className="bid-log-edit-drawer" scrollSurface>
          {detailLoading ? (
            <div className="ticket-detail-loading">Loading ticket detail and history…</div>
          ) : (
            <>
              <section className="ticket-editor-section">
                <div className="ticket-editor-section-heading">
                  <div>
                    <span className="card-eyebrow">TICKET CONTEXT</span>
                    <h3>Order information</h3>
                  </div>
                </div>

                {current.sourceSharePointId == null && (
                  <div className="manual-ticket-warning compact">
                    <strong>NO ORDER</strong>
                    <span>This ticket was entered manually because no Ordering Center order exists.</span>
                  </div>
                )}

                <div className="ticket-editor-context expanded">
                  <div><span>Type of order</span><strong>{current.orderCategory || "—"}</strong></div>
                  <div><span>Purpose</span><strong>{current.orderType2 || "—"}</strong></div>
                  <div><span>Supplier</span><strong>{current.supplier || "—"}</strong></div>
                  <div><span>PO</span><strong>{formatPONumber(current.poNumber)}</strong></div>
                  <div><span>Cost</span><strong>{formatCurrency(current.totalCost)}</strong></div>
                  <div><span>Job</span><strong>{formatJobNumber(current.jobNumber)}</strong></div>
                  <div><span>Job name</span><strong>{current.jobName || "—"}</strong></div>
                  {isMaterialTicket(current) ? (
                    <div><span>Estimated delivery</span><strong>{formatScheduleRange(current)}</strong></div>
                  ) : (
                    <>
                      <div><span>Start</span><strong>{formatScheduleBusinessDate(current.scheduledStartDateTime)}</strong></div>
                      <div><span>End</span><strong>{formatScheduleBusinessDate(current.scheduledEndDateTime, { endDate: true })}</strong></div>
                    </>
                  )}
                  <div><span>PM</span><strong>{current.pm || "—"}</strong></div>
                  <div><span>PE</span><strong>{current.pe || "—"}</strong></div>
                  <div><span>Superintendent</span><strong>{current.superintendent || "—"}</strong></div>
                  <div><span>On-site contact</span><strong>{current.onSiteContact || "—"}</strong></div>
                  <div><span>Ordered by</span><strong>{current.orderedBy || "—"}</strong></div>
                  <div><span>Source item</span><strong>{current.sourceSharePointId == null ? "No Ordering Center order" : `SP ${current.sourceSharePointId}`}</strong></div>
                  <div><span>Updated by</span><strong>{current.updatedBy || "System"}</strong></div>
                </div>

                {current.additionalInformation && (
                  <div className="ticket-editor-information">
                    <span>Additional information</span>
                    <p>{current.additionalInformation}</p>
                  </div>
                )}
              </section>

              <section className="ticket-editor-section">
                <div className="ticket-editor-section-heading">
                  <div>
                    <span className="card-eyebrow">ACCOUNTING DECISION</span>
                    <h3>Status & notes</h3>
                  </div>
                  <span className={`project-status-pill ticket-status ${statusClass(current.ticketStatus, current.isVoided)}`}>
                    {current.isVoided ? "Voided" : statusLabel(current.ticketStatus)}
                  </span>
                </div>

                <form className="ticket-editor-form" onSubmit={saveTicket}>
                  <label>
                    <span>Ticket status</span>
                    <select value={ticketStatus} onChange={(event) => setTicketStatus(event.target.value)} disabled={saving || !writable}>
                      {EDITABLE_TICKET_STATUS_OPTIONS.map((option) => (
                        <option key={option.value} value={option.value}>{option.label}</option>
                      ))}
                    </select>
                  </label>

                  <label>
                    <span>Accounting notes</span>
                    <textarea
                      rows="7"
                      maxLength="4000"
                      value={notes}
                      onChange={(event) => setNotes(event.target.value)}
                      placeholder="Add the accounting follow-up, ticket confirmation, or field request notes…"
                      disabled={saving || !writable}
                    />
                    <small>{notes.length.toLocaleString()} / 4,000</small>
                  </label>

                  <div className="ticket-editor-meta-row">
                    <div>
                      <span>Last updated</span>
                      <strong>{formatDateTime(current.updatedAtUtc)}</strong>
                    </div>
                    <div>
                      <span>Resolved</span>
                      <strong>{current.resolvedAtUtc ? formatDateTime(current.resolvedAtUtc) : "—"}</strong>
                    </div>
                  </div>

                  {error && (
                    <div className="editor-error" role="alert">
                      <strong>Update not saved</strong>
                      <span>{friendlyError(error)}</span>
                    </div>
                  )}

                  <div className="ticket-editor-actions">
                    <button type="button" className="secondary-button" onClick={onClose} disabled={saving}>
                      Cancel
                    </button>
                    <button type="submit" className="primary-button" disabled={saving || !writable}>
                      {saving ? "Saving…" : "Save ticket"}
                    </button>
                  </div>
                </form>
              </section>

              <section className="ticket-editor-section history-section">
                <div className="ticket-editor-section-heading">
                  <div>
                    <span className="card-eyebrow">AUDIT TRAIL</span>
                    <h3>Ticket history</h3>
                  </div>
                  <span className="history-count">{history.length}</span>
                </div>

                {history.length === 0 ? (
                  <div className="history-empty">No recorded ticket changes yet.</div>
                ) : (
                  <div className="ticket-history-list">
                    {history.map((entry) => {
                      const notesChanged = (entry.previousNotes || "") !== (entry.newNotes || "");

                      return (
                        <article className="ticket-history-item" key={entry.ticketHistoryId}>
                          <div className="ticket-history-topline">
                            <strong>{entry.changedBy || "System"}</strong>
                            <span>{formatDateTime(entry.changedAtUtc)}</span>
                          </div>

                          <div className="ticket-history-status-line">
                            <span>{entry.previousStatus ? statusLabel(entry.previousStatus) : "Initial"}</span>
                            <b>→</b>
                            <span>{statusLabel(entry.newStatus)}</span>
                            <em>{entry.changeSource === "APP" ? "App" : entry.changeSource}</em>
                          </div>

                          {notesChanged && (
                            <div className="ticket-history-notes">
                              <span>Notes</span>
                              <p>{entry.newNotes || "Notes cleared"}</p>
                            </div>
                          )}
                        </article>
                      );
                    })}
                  </div>
                )}
              </section>
            </>
          )}

          {error && detailLoading && (
            <div className="editor-error" role="alert">
              <strong>Ticket detail unavailable</strong>
              <span>{friendlyError(error)}</span>
            </div>
          )}
    </FloatingEditorShell>
  );
}

function isContractsPath() {
  return /^\/accounting\/contracts\/?$/.test(window.location.pathname);
}

function AccountingWorkspace() {
  const [workspace, setWorkspace] = useState(() => isContractsPath() ? "contracts" : /^\/accounting\/projects\/?$/.test(window.location.pathname) ? "projects" : "tickets");

  function openWorkspace(section) {
    if(contractLocked)return;
    if(section!=="contracts")setContractTarget(null);
    const path = section === "contracts" ? "/accounting/contracts" : section === "projects" ? "/accounting/projects" : "/accounting/tickets";
    if (window.location.pathname !== path) {
      window.history.replaceState(window.history.state, "", path);
    }
    setWorkspace(section);
  }
  const [selectedProject, setSelectedProject] = useState(null);
  const [projectDirty, setProjectDirty] = useState(false);
  const [projectBusy, setProjectBusy] = useState(false);
  const workspaceRef = useRef(workspace);
  workspaceRef.current = workspace;
  const [themePreference, setThemePreference] = useState(getInitialThemePreference);
  const [authState, setAuthState] = useState({ loading: true, user: null, error: null });
  const accountingProjects = useAccountingProjects(authState.user);
  const accountingContracts = useAccountingContracts(authState.user,workspace === "contracts");
  const [contractTarget,setContractTarget]=useState(null);
  const [contractActivity,setContractActivity]=useState({dirty:false,busy:false});
  const contractLocked=contractActivity.dirty||contractActivity.busy;
  const contractAttention=useContractAttention(authState.user);
  const [foundationState, setFoundationState] = useState({ loading: false, result: null, error: null });
  const ticketsLoadedFor = useRef(null);
  const [ticketFilters, setTicketFilters] = useState(getDefaultTicketFilters);
  const [ticketState, setTicketState] = useState({ loading: false, items: [], error: null });
  const listRequest = useRef(0);
  const [editingTicket, setEditingTicket] = useState(null);
  const [manualTicketOpen, setManualTicketOpen] = useState(false);
  const [saveMessage, setSaveMessage] = useState(null);
  const [filterDrawerOpen, setFilterDrawerOpen] = useState(false);
  const [ticketFiltersVisible, setTicketFiltersVisible] = useState(true);

  useEffect(() => {
    if (!editingTicket && !manualTicketOpen && !projectDirty && !projectBusy && !contractLocked) return;
    const warn = event => { event.preventDefault(); event.returnValue = ""; };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [editingTicket, manualTicketOpen, projectDirty, projectBusy, contractLocked]);

  const usageSessionIdRef = useRef(null);
  const lastHumanActivityAtRef = useRef(Date.now());
  const logoutInProgressRef = useRef(false);

  useEffect(() => {
    document.documentElement.dataset.theme = themePreference;
    window.localStorage.setItem(THEME_KEY, themePreference);
  }, [themePreference]);


  useEffect(() => {
    const user = authState.user;

    if (!user) {
      usageSessionIdRef.current = null;
      return undefined;
    }

    let stopped = false;
    const usageSessionId = getUsageSessionId();

    usageSessionIdRef.current = usageSessionId;
    lastHumanActivityAtRef.current = Date.now();
    let humanActivityObserved = false;
    const INACTIVITY_TIMEOUT_MS = (Number(user.sessionIdleTimeoutSeconds) || 3600) * 1000;
    logoutInProgressRef.current = false;

    function markHumanActivity() {
      if (stopped) return;

      // Never let the first click/keypress after a long sleep revive an
      // already-expired session before the 15-second watchdog runs.
      if (idleMilliseconds() >= INACTIVITY_TIMEOUT_MS) {
        void finishTimeout();
        return;
      }

      humanActivityObserved = true;
      lastHumanActivityAtRef.current = Date.now();
    }

    function idleMilliseconds() {
      return Date.now() - lastHumanActivityAtRef.current;
    }

    async function endUsage(reason) {
      const currentUsageSessionId = usageSessionIdRef.current;

      if (!currentUsageSessionId) return;

      try {
        await fetch("/api/accounting/usage/end", {
          method: "POST",
          credentials: "same-origin",
          headers: { "Content-Type": "application/json", "X-Riggs-Accounting-Write": "1" },
          body: JSON.stringify({
            usageSessionId: currentUsageSessionId,
            endReason: reason,
          }),
        });
      } catch {
        // Usage tracking must never block logout.
      }
    }

    async function finishTimeout() {
      if (logoutInProgressRef.current) return;

      logoutInProgressRef.current = true;
      stopped = true;

      await endUsage("inactivity_timeout");

      try {
        await fetch("/api/auth/logout", {
          method: "POST",
          credentials: "same-origin",
        });
      } catch {
        // Redirect regardless; the server timeout remains a fallback.
      }

      clearUsageSessionId();
      usageSessionIdRef.current = null;

      window.location.replace("/?signed_out=timeout");
    }

    async function heartbeat() {
      if (stopped || document.visibilityState !== "visible") return;

      if (idleMilliseconds() >= INACTIVITY_TIMEOUT_MS) {
        await finishTimeout();
        return;
      }

      try {
        const response = await fetch("/api/accounting/usage/heartbeat", {
          method: "POST",
          credentials: "same-origin",
          headers: { "Content-Type": "application/json", "X-Riggs-Accounting-Write": "1" },
          body: JSON.stringify({
            usageSessionId: usageSessionIdRef.current,
            currentPage: workspaceRef.current === "contracts" ? "Contracts" : workspaceRef.current === "projects" ? "Projects" : "Ticket Confirmation",
            clientActive:
              humanActivityObserved && idleMilliseconds() <= USAGE_RECENT_ACTIVITY_WINDOW_MS,
          }),
        });

        if (response.status === 401) {
          const payload = await readJson(response);

          stopped = true;
          usageSessionIdRef.current = null;
          redirectForAuthenticationFailure(response, payload);
        }
      } catch {
        // Telemetry is additive and must fail open.
      }
    }

    function checkInactivity() {
      if (idleMilliseconds() >= INACTIVITY_TIMEOUT_MS) {
        void finishTimeout();
      }
    }

    function handleVisibleActivity() {
      if (idleMilliseconds() >= INACTIVITY_TIMEOUT_MS) {
        void finishTimeout();
        return;
      }

      void heartbeat();
    }

    function handleVisibilityChange() {
      if (document.visibilityState !== "visible") return;
      handleVisibleActivity();
    }

    function handleWindowFocus() {
      if (document.visibilityState !== "visible") return;
      handleVisibleActivity();
    }

    const activityEvents = [
      "pointerdown",
      "keydown",
      "scroll",
      "touchstart",
    ];

    for (const eventName of activityEvents) {
      window.addEventListener(eventName, markHumanActivity, {
        passive: true,
      });
    }

    document.addEventListener(
      "visibilitychange",
      handleVisibilityChange,
    );

    window.addEventListener(
      "focus",
      handleWindowFocus,
    );

    void heartbeat();

    const heartbeatTimer = window.setInterval(
      () => void heartbeat(),
      USAGE_HEARTBEAT_INTERVAL_MS,
    );

    const inactivityTimer = window.setInterval(
      checkInactivity,
      INACTIVITY_CHECK_INTERVAL_MS,
    );

    return () => {
      stopped = true;
      window.clearInterval(heartbeatTimer);
      window.clearInterval(inactivityTimer);

      for (const eventName of activityEvents) {
        window.removeEventListener(
          eventName,
          markHumanActivity,
        );
      }

      document.removeEventListener(
        "visibilitychange",
        handleVisibilityChange,
      );

      window.removeEventListener(
        "focus",
        handleWindowFocus,
      );
    };
  }, [authState.user]);

  useEffect(() => {
    let cancelled = false;

    async function loadUser() {
      try {
        const response = await fetch("/api/accounting/me", {
          credentials: "same-origin",
          headers: { Accept: "application/json" },
        });
        const payload = await readJson(response);

        if (cancelled) return;

        if (response.status === 401) {
          clearUsageSessionId();

          const params = new URLSearchParams(
            window.location.search,
          );

          const signedOut = params.get("signed_out");
          const callbackError = params.get("auth_error");
          const detail =
            payload?.detail || "authentication_required";

          let authError = null;

          if (signedOut === "timeout") {
            authError = "session_inactive_timeout";
          } else if (callbackError) {
            authError = callbackError;
          } else if (detail !== "authentication_required") {
            authError = detail;
          }

          setAuthState({
            loading: false,
            user: null,
            error: authError,
          });

          return;
        }

        if (!response.ok || !payload) {
          setAuthState({
            loading: false,
            user: null,
            error: payload?.detail || `HTTP ${response.status}`,
          });
          return;
        }

        setAuthState({ loading: false, user: payload, error: null });
      } catch {
        if (!cancelled) {
          setAuthState({
            loading: false,
            user: null,
            error: "Unable to reach the Riggs Accounting backend.",
          });
        }
      }
    }

    loadUser();
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!authState.user || workspace !== "tickets" || ticketsLoadedFor.current === authState.user) return;
    ticketsLoadedFor.current = authState.user;

    const defaults = getDefaultTicketFilters();
    setTicketFilters(defaults);
    loadTickets(defaults);

    if (String(authState.user.appRole || "").toUpperCase() === "ADMIN") {
      checkFoundation();
    }
  }, [authState.user, workspace]);

  useEffect(() => {
    if (!authState.user || workspace !== "tickets") {
      setTicketFiltersVisible(true);
      return undefined;
    }

    const element = document.querySelector(".ticket-filters");
    if (!element || typeof IntersectionObserver === "undefined") {
      setTicketFiltersVisible(true);
      return undefined;
    }

    const observer = new IntersectionObserver(
      (entries) => {
        const entry = entries[0];
        setTicketFiltersVisible(Boolean(entry?.isIntersecting));
      },
      {
        threshold: 0.08,
        rootMargin: "-72px 0px 0px 0px",
      },
    );

    observer.observe(element);
    return () => observer.disconnect();
  }, [authState.user, workspace]);

  useEffect(() => {
    if (!filterDrawerOpen) return undefined;

    const onKeyDown = (event) => {
      if (event.key === "Escape") setFilterDrawerOpen(false);
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [filterDrawerOpen]);

  async function checkFoundation() {
    setFoundationState({ loading: true, result: null, error: null });

    try {
      const response = await fetch("/api/accounting/foundation/status", {
        credentials: "same-origin",
        headers: { Accept: "application/json" },
      });
      const payload = await readJson(response);

      if (redirectForAuthenticationFailure(response, payload)) {
        return;
      }

      if (!response.ok || !payload) {
        setFoundationState({
          loading: false,
          result: null,
          error: payload?.detail || `HTTP ${response.status}`,
        });
        return;
      }

      setFoundationState({ loading: false, result: payload, error: null });
    } catch {
      setFoundationState({
        loading: false,
        result: null,
        error: "Unable to reach the Accounting backend.",
      });
    }
  }

  async function refreshTickets(filters = ticketFilters) {
    if (authState.user?.ticketWritesEnabled !== true) return loadTickets(filters);
    setTicketState((current) => ({
      loading: true,
      items: current.items,
      error: null,
    }));

    try {
      const response = await fetch("/api/accounting/tickets/sync", {
        method: "POST",
        credentials: "same-origin",
        headers: { Accept: "application/json", "Content-Type": "application/json", "X-Riggs-Accounting-Write": "1" },
        body: "{}",
      });
      const payload = await readJson(response);

      if (redirectForAuthenticationFailure(response, payload)) {
        return;
      }

      if (!response.ok || !payload) {
        setTicketState((current) => ({
          loading: false,
          items: current.items,
          error: payload?.detail || `HTTP ${response.status}`,
        }));
        return;
      }
    } catch {
      setTicketState((current) => ({
        loading: false,
        items: current.items,
        error: "Unable to refresh the Accounting queue from the Ordering Center.",
      }));
      return;
    }

    await loadTickets(filters);
  }

  async function loadTickets(filters = ticketFilters) {
    const requestId = ++listRequest.current;
    setTicketState((current) => ({
      loading: true,
      items: current.items,
      error: null,
    }));

    const params = new URLSearchParams();

    // Search and status stay client-side so typing filters immediately and
    // the overview cards retain counts for the entire loaded date queue.
    if (filters.fromDate) params.set("fromDate", filters.fromDate);
    if (filters.throughDate) params.set("throughDate", filters.throughDate);
    if (filters.includeVoided) params.set("includeVoided", "true");

    const query = params.toString();
    const url = query ? `/api/accounting/tickets?${query}` : "/api/accounting/tickets";

    try {
      const response = await fetch(url, {
        credentials: "same-origin",
        headers: { Accept: "application/json" },
      });
      const payload = await readJson(response);
      if (requestId !== listRequest.current) return;

      if (redirectForAuthenticationFailure(response, payload)) {
        return;
      }

      if (!response.ok || !Array.isArray(payload)) {
        setTicketState({
          loading: false,
          items: [],
          error: payload?.detail || `HTTP ${response.status}`,
        });
        return;
      }

      setTicketState({ loading: false, items: payload, error: null });
    } catch {
      if (requestId !== listRequest.current) return;
      setTicketState({
        loading: false,
        items: [],
        error: "Unable to reach the Accounting backend.",
      });
    }
  }

  function submitTicketFilters(event) {
    event.preventDefault();
    setSaveMessage(null);
    loadTickets(ticketFilters);
  }

  function submitDrawerFilters(event) {
    event.preventDefault();
    setSaveMessage(null);
    loadTickets(ticketFilters);
    setFilterDrawerOpen(false);
  }

  function setTicketStatusFilter(status) {
    setTicketFilters((current) => ({
      ...current,
      status: current.status === status ? "" : status,
    }));
  }

  function resetTicketFilters() {
    const defaults = getDefaultTicketFilters();
    setTicketFilters(defaults);
    setSaveMessage(null);
    loadTickets(defaults);
  }

  async function handleTicketSaved() {
    const savedTicketId = editingTicket?.ticketTrackingId;
    setEditingTicket(null);
    setSaveMessage(savedTicketId ? `TKT-${savedTicketId} updated successfully.` : "Ticket updated successfully.");
    await loadTickets(ticketFilters);
  }

  async function handleManualTicketCreated(createdTicket) {
    setManualTicketOpen(false);
    const createdTicketId = createdTicket?.ticketTrackingId;
    setSaveMessage(
      createdTicketId
        ? `TKT-${createdTicketId} created as a NO ORDER process exception.`
        : "No-order ticket created successfully.",
    );
    await loadTickets(ticketFilters);
  }

  async function signOut() {
    if (logoutInProgressRef.current) return;
    try { window.sessionStorage.removeItem("riggs-bid-log-usage-session-id"); } catch {}

    logoutInProgressRef.current = true;

    const usageSessionId = usageSessionIdRef.current;

    if (usageSessionId) {
      try {
        await window.fetch("/api/accounting/usage/end", {
          method: "POST",
          credentials: "same-origin",
          headers: { "Content-Type": "application/json", "X-Riggs-Accounting-Write": "1" },
          body: JSON.stringify({
            usageSessionId,
            endReason: "manual_logout",
          }),
        });
      } catch {
        // Usage tracking must never block sign-out.
      }
    }

    try {
      const response = await window.fetch(
        "/api/auth/logout",
        {
          method: "POST",
          credentials: "same-origin",
        },
      );

      let logoutUrl = "/?signed_out=1";

      if (response.ok) {
        const payload = await response.json();

        if (
          typeof payload?.logoutUrl === "string"
          && payload.logoutUrl.trim()
        ) {
          logoutUrl = payload.logoutUrl;
        }
      }

      clearUsageSessionId();
      usageSessionIdRef.current = null;

      window.location.assign(logoutUrl);
    } catch {
      clearUsageSessionId();
      usageSessionIdRef.current = null;

      window.location.assign("/?signed_out=1");
    }
  }


  if (authState.loading) {
    return (
      <div className="loading-screen auth-loading-screen riggs-accounting">
        <div className="auth-loading-brand">
          <div className="auth-riggs-mark">R</div>

          <div>
            <strong>RIGGS ACCOUNTING</strong>
            <span>Verifying secure access…</span>
          </div>
        </div>
      </div>
    );
  }

  if (!authState.user) {
    return (
      <SignInView
        authError={authState.error}
      />
    );
  }

  const user = authState.user;
  const normalizedRole = String(user.appRole || "").toUpperCase();
  const isAdmin = normalizedRole === "ADMIN";
  const canEdit = user.ticketWritesEnabled === true && (normalizedRole === "ADMIN" || normalizedRole === "ACCOUNTING");
  const ticketCounts = ticketState.items.reduce(
    (counts, ticket) => {
      if (ticket.sourceSharePointId == null) counts.noOrder += 1;

      if (ticket.isVoided) {
        counts.voided += 1;
        return counts;
      }

      const statusValue = String(ticket.ticketStatus || "").toUpperCase();
      if (statusValue === "CONFIRMED_WITH_TICKET") counts.confirmedWith += 1;
      else if (statusValue === "CONFIRMED_WITHOUT_TICKET") counts.confirmedWithout += 1;
      else if (statusValue === "WORK_NOT_DONE") counts.workNotDone += 1;
      else if (statusValue === "REQUESTED_FROM_FIELD") counts.requested += 1;
      else counts.pending += 1;

      return counts;
    },
    {
      pending: 0,
      confirmedWith: 0,
      confirmedWithout: 0,
      workNotDone: 0,
      requested: 0,
      noOrder: 0,
      voided: 0,
    },
  );

  const normalizedTicketSearch = ticketFilters.search.trim().toLowerCase();

  const visibleTickets = ticketState.items.filter((ticket) => {
    if (
      ticketFilters.status
      && (
        ticket.isVoided
        || String(ticket.ticketStatus || "").toUpperCase() !== ticketFilters.status
      )
    ) {
      return false;
    }

    if (
      ticketFilters.source === "ORDERING_CENTER"
      && ticket.sourceSharePointId == null
    ) {
      return false;
    }

    if (
      ticketFilters.source === "NO_ORDER"
      && ticket.sourceSharePointId != null
    ) {
      return false;
    }

    if (!normalizedTicketSearch) return true;

    const searchValues = [
      ticket.ticketTrackingId,
      ticket.ticketTrackingId ? `TKT-${ticket.ticketTrackingId}` : "",
      ticket.sourceSharePointId,
      ticket.sourceSharePointId == null ? "no order process exception" : "ordering center",
      ticket.ticketDate,
      formatTicketDate(ticket.ticketDate),
      ticket.orderCategory,
      ticket.jobNumber,
      ticket.jobName,
      ticket.orderType2,
      formatScheduleBusinessDate(ticket.scheduledStartDateTime),
      formatScheduleBusinessDate(ticket.scheduledEndDateTime, { endDate: true }),
      ticket.onSiteContact,
      ticket.supplier,
      ticket.poNumber,
      ticket.costCode,
      ticket.pm,
      ticket.pe,
      ticket.superintendent,
      ticket.orderedBy,
      ticket.ticketStatus,
      ticket.ticketStatusDisplay,
      ticket.notes,
      ticket.updatedBy,
    ];

    return searchValues
      .map((value) => String(value ?? "").toLowerCase())
      .join(" ")
      .includes(normalizedTicketSearch);
  });

  return (
    <div className="app-shell riggs-accounting">
      <header className="topbar">
        <div className="brand-area">
          <div className="brand">
            <RiggsApplicationMenu currentModule="accounting" canViewBidLog={user.canViewBidLog === true} canViewAdministration={user.canViewAdministration === true} />
            <div className="brand-copy">
              <strong>Accounting</strong>
              <span>Riggs Companies</span>
            </div>
          </div>

          <nav className="app-nav" aria-label="Riggs Accounting modules">
            <button type="button" className={workspace === "tickets" ? "active" : ""} disabled={contractLocked || projectBusy || projectDirty || !!selectedProject} onClick={() => openWorkspace("tickets")}>Ticket Confirmation</button>
            <button type="button" className={workspace === "projects" ? "active" : ""} disabled={contractLocked || Boolean(editingTicket || manualTicketOpen)} onClick={() => openWorkspace("projects")}>Projects</button>
            {user.contractsEnabled === true && <button type="button" className={workspace === "contracts" ? "active" : ""} disabled={contractLocked || Boolean(editingTicket || manualTicketOpen || selectedProject || projectBusy || projectDirty)} onClick={() => openWorkspace("contracts")}>Contracts</button>}
          </nav>
        </div>

        <div className="topbar-actions">
          <RefreshButton label={workspace === "tickets" ? "Refresh tickets" : workspace === "projects" ? "Refresh projects" : "Refresh contracts"} title={null}
            busy={workspace === "tickets" ? ticketState.loading : workspace === "projects" ? accountingProjects.loading : accountingContracts.loading}
            disabled={contractLocked || Boolean(editingTicket || manualTicketOpen || selectedProject || projectBusy || projectDirty || (workspace === "contracts" && user.contractsEnabled !== true))}
            onClick={() => {if(workspace === "tickets")void refreshTickets(ticketFilters);else if(workspace === "projects")void accountingProjects.refresh();else accountingContracts.refresh();}}/>
          <div className="current-user">
            <strong>{user.displayName}</strong>
            <span>Riggs Companies</span>
          </div>

          <AccountingNotificationBell projects={accountingProjects} contracts={contractAttention} onSelectContract={item=>{if(contractLocked)return;setContractTarget(old=>({id:item.contractId,revision:item.revision,sequence:(old?.sequence??0)+1}));openWorkspace("contracts");}} disabled={contractLocked || Boolean(editingTicket || manualTicketOpen || selectedProject || projectBusy || projectDirty)} onSelect={key=>{openWorkspace("projects");setSelectedProject(key);}} />
          <ThemeControl preference={themePreference} onChange={setThemePreference} />

          <button type="button" className="signout-button" disabled={contractLocked||projectBusy||projectDirty} onClick={signOut}>
            Sign out
          </button>
        </div>
      </header>

      <main className="page-shell">
        {!accountingSectionAllowed(workspace, user) ? <section className="panel"><h2>Workspace unavailable</h2><p>This workspace is unavailable for your account.</p></section> : workspace === "contracts" ? <AccountingContracts key={user.eid+":"+(contractTarget?.sequence??0)} contracts={accountingContracts} user={user} activity={contractActivity} onActivity={setContractActivity} target={contractTarget} refreshAttention={contractAttention.refresh}/> : workspace === "projects" ? <AccountingProjects projects={accountingProjects} user={user} selected={selectedProject} setSelected={setSelectedProject} onDirty={setProjectDirty} onBusy={setProjectBusy} /> : <>
        <div className="page-heading">
          <div>
            <div className="eyebrow">ACCOUNTING</div>
            <h1>Ticket Confirmation</h1>
            {!canEdit && <p role="status">Read-only access. Ticket writes are not enabled for this session.</p>}
            <p>Review field ticket decisions, update status and notes, and keep Accounting current from one workspace.</p>
          </div>

        </div>


        {isAdmin && foundationState.error && (
          <section className="alert error-alert" role="alert">
            <div>
              <strong>Data platform connection needs attention</strong>
              <span>{friendlyError(foundationState.error)}</span>
            </div>
            <button type="button" className="secondary-button" onClick={checkFoundation}>Retry</button>
          </section>
        )}

        {saveMessage && (
          <section className="ticket-save-success" role="status">
            <StatusDot tone="success" />
            <span>{saveMessage}</span>
            <button type="button" onClick={() => setSaveMessage(null)} aria-label="Dismiss update message">×</button>
          </section>
        )}

        <section className="ticket-overview" aria-label="Filter current ticket queue by status">
          <button
            type="button"
            className={`ticket-overview-card primary ${ticketFilters.status === "PENDING" ? "selected" : ""}`}
            aria-pressed={ticketFilters.status === "PENDING"}
            onClick={() => setTicketStatusFilter("PENDING")}
          >
            <span>Pending review</span>
            <strong>{(ticketState.loading || ticketState.error) ? "—" : ticketCounts.pending}</strong>
          </button>

          <button
            type="button"
            className={`ticket-overview-card ${ticketFilters.status === "CONFIRMED_WITH_TICKET" ? "selected" : ""}`}
            aria-pressed={ticketFilters.status === "CONFIRMED_WITH_TICKET"}
            onClick={() => setTicketStatusFilter("CONFIRMED_WITH_TICKET")}
          >
            <span>Confirmed with ticket</span>
            <strong>{(ticketState.loading || ticketState.error) ? "—" : ticketCounts.confirmedWith}</strong>
          </button>

          <button
            type="button"
            className={`ticket-overview-card ${ticketFilters.status === "CONFIRMED_WITHOUT_TICKET" ? "selected" : ""}`}
            aria-pressed={ticketFilters.status === "CONFIRMED_WITHOUT_TICKET"}
            onClick={() => setTicketStatusFilter("CONFIRMED_WITHOUT_TICKET")}
          >
            <span>Confirmed without ticket</span>
            <strong>{(ticketState.loading || ticketState.error) ? "—" : ticketCounts.confirmedWithout}</strong>
          </button>

          <button
            type="button"
            className={`ticket-overview-card attention ${ticketFilters.status === "REQUESTED_FROM_FIELD" ? "selected" : ""}`}
            aria-pressed={ticketFilters.status === "REQUESTED_FROM_FIELD"}
            onClick={() => setTicketStatusFilter("REQUESTED_FROM_FIELD")}
          >
            <span>Requested from field</span>
            <strong>{(ticketState.loading || ticketState.error) ? "—" : ticketCounts.requested}</strong>
          </button>

          <button
            type="button"
            className={`ticket-overview-card danger ${ticketFilters.status === "WORK_NOT_DONE" ? "selected" : ""}`}
            aria-pressed={ticketFilters.status === "WORK_NOT_DONE"}
            onClick={() => setTicketStatusFilter("WORK_NOT_DONE")}
          >
            <span>Work not done</span>
            <strong>{(ticketState.loading || ticketState.error) ? "—" : ticketCounts.workNotDone}</strong>
          </button>

          <button
            type="button"
            className={`ticket-overview-card process-exception ${ticketFilters.source === "NO_ORDER" ? "selected" : ""}`}
            aria-pressed={ticketFilters.source === "NO_ORDER"}
            onClick={() => setTicketFilters((current) => ({
              ...current,
              source: current.source === "NO_ORDER" ? "" : "NO_ORDER",
            }))}
          >
            <span>No Ordering Center order</span>
            <strong>{(ticketState.loading || ticketState.error) ? "—" : ticketCounts.noOrder}</strong>
          </button>
        </section>

        <section className="workspace-grid ticket-workspace-grid user-mode">
          <article className="workspace-card primary-workspace-card ticket-workspace-card">
            <div className="card-heading ticket-card-heading">
              <div>
                <span className="card-eyebrow">CURRENT QUEUE</span>
                <h2>Ticket review</h2>
                <p className="ticket-card-copy">Open a ticket to record the Accounting decision or update notes.</p>
              </div>

              <div className="ticket-heading-actions">
                {canEdit && (
                  <button
                    type="button"
                    className="primary-button manual-ticket-button"
                    onClick={() => {
                      setSaveMessage(null);
                      setManualTicketOpen(true);
                    }}
                  >
                    + Add no-order ticket
                  </button>
                )}

                <span className="ticket-count-badge">
                  {ticketState.loading
                    ? "Loading…"
                    : ticketState.error ? "Unavailable" : ticketFilters.status || ticketFilters.source || normalizedTicketSearch
                      ? `${visibleTickets.length} of ${ticketState.items.length} tickets`
                      : `${ticketState.items.length} tickets`}
                </span>
              </div>
            </div>

            <form className="ticket-filters" onSubmit={submitTicketFilters}>
              <label className="filter-search">
                <span>Search</span>
                <input
                  type="search"
                  value={ticketFilters.search}
                  onChange={(event) => setTicketFilters((current) => ({ ...current, search: event.target.value }))}
                  placeholder="Job, PO, purpose, contact, supplier, ticket…"
                />
              </label>

              <label>
                <span>Status</span>
                <select
                  value={ticketFilters.status}
                  onChange={(event) => setTicketFilters((current) => ({ ...current, status: event.target.value }))}
                >
                  {TICKET_STATUS_OPTIONS.map((option) => (
                    <option key={option.value || "all"} value={option.value}>{option.label}</option>
                  ))}
                </select>
              </label>

              <label>
                <span>Source</span>
                <select
                  value={ticketFilters.source}
                  onChange={(event) => setTicketFilters((current) => ({ ...current, source: event.target.value }))}
                >
                  <option value="">All sources</option>
                  <option value="ORDERING_CENTER">Ordering Center</option>
                  <option value="NO_ORDER">No Ordering Center order</option>
                </select>
              </label>

              <label>
                <span>Ticket Date From</span>
                <input
                  type="date"
                  value={ticketFilters.fromDate}
                  onChange={(event) => setTicketFilters((current) => ({ ...current, fromDate: event.target.value }))}
                />
              </label>

              <label>
                <span>Ticket Date Through</span>
                <input
                  type="date"
                  value={ticketFilters.throughDate}
                  onChange={(event) => setTicketFilters((current) => ({ ...current, throughDate: event.target.value }))}
                />
              </label>

              <label className="filter-checkbox">
                <input
                  type="checkbox"
                  checked={ticketFilters.includeVoided}
                  onChange={(event) => setTicketFilters((current) => ({ ...current, includeVoided: event.target.checked }))}
                />
                <span>Include voided</span>
              </label>

              <div className="filter-actions">
                <button type="submit" className="primary-button" disabled={ticketState.loading}>Apply</button>
                <button type="button" className="secondary-button" onClick={resetTicketFilters} disabled={ticketState.loading}>Reset 7 days</button>
              </div>
            </form>

            <div className="ticket-filter-caption">
              Default view: most recent 7 ticket dates. Ticket Date is the expected Accounting ticket date. For Materials, Schedule / Delivery shows the estimated delivery date or range from Ordering Center. Clear either date filter to widen the range.
            </div>

            {ticketState.error && (
              <div className="ticket-error" role="alert">
                <div>
                  <strong>Unable to load tickets</strong>
                  <span>{friendlyError(ticketState.error)}</span>
                </div>
                <button type="button" className="secondary-button" onClick={() => refreshTickets(ticketFilters)}>Retry</button>
              </div>
            )}

            <TicketTable
              tickets={visibleTickets}
              loading={ticketState.loading}
              error={ticketState.error}
              canEdit={canEdit}
              onEdit={(ticket) => {
                setSaveMessage(null);
                setEditingTicket(ticket);
              }}
            />
          </article>

        </section>

        {!ticketFiltersVisible && !filterDrawerOpen && (
          <button
            type="button"
            className="floating-filter-tab"
            onClick={() => setFilterDrawerOpen(true)}
            aria-label="Open ticket filters"
          >
            <span>Filters</span>
          </button>
        )}

        {filterDrawerOpen && (
          <div
            className="side-filter-backdrop"
            role="presentation"
            onMouseDown={(event) => {
              if (event.target === event.currentTarget) {
                setFilterDrawerOpen(false);
              }
            }}
          >
            <aside
              className="side-filter-drawer"
              role="dialog"
              aria-modal="true"
              aria-labelledby="ticket-side-filter-title"
            >
              <header className="side-filter-header">
                <div>
                  <span className="card-eyebrow">TICKET CONTROL</span>
                  <h2 id="ticket-side-filter-title">Filters</h2>
                  <p>These control the current ticket queue.</p>
                </div>

                <button
                  type="button"
                  className="side-filter-close"
                  onClick={() => setFilterDrawerOpen(false)}
                  aria-label="Close filters"
                >
                  ×
                </button>
              </header>

              <form className="side-filter-body" onSubmit={submitDrawerFilters}>
                <section className="side-filter-section">
                  <div className="side-filter-section-title">Queue</div>

                  <div className="side-filter-fields">
                    <label>
                      <span>Search</span>
                      <input
                        type="search"
                        value={ticketFilters.search}
                        onChange={(event) => setTicketFilters((current) => ({ ...current, search: event.target.value }))}
                        placeholder="Job, PO, purpose, contact, supplier, ticket…"
                      />
                    </label>

                    <label>
                      <span>Status</span>
                      <select
                        value={ticketFilters.status}
                        onChange={(event) => setTicketFilters((current) => ({ ...current, status: event.target.value }))}
                      >
                        {TICKET_STATUS_OPTIONS.map((option) => (
                          <option key={option.value || "all"} value={option.value}>
                            {option.label}
                          </option>
                        ))}
                      </select>
                    </label>

                    <label>
                      <span>Source</span>
                      <select
                        value={ticketFilters.source}
                        onChange={(event) => setTicketFilters((current) => ({ ...current, source: event.target.value }))}
                      >
                        <option value="">All sources</option>
                        <option value="ORDERING_CENTER">Ordering Center</option>
                        <option value="NO_ORDER">No Ordering Center order</option>
                      </select>
                    </label>

                    <label>
                      <span>Ticket Date From</span>
                      <input
                        type="date"
                        value={ticketFilters.fromDate}
                        onChange={(event) => setTicketFilters((current) => ({ ...current, fromDate: event.target.value }))}
                      />
                    </label>

                    <label>
                      <span>Ticket Date Through</span>
                      <input
                        type="date"
                        value={ticketFilters.throughDate}
                        onChange={(event) => setTicketFilters((current) => ({ ...current, throughDate: event.target.value }))}
                      />
                    </label>

                    <label className="side-filter-checkbox">
                      <input
                        type="checkbox"
                        checked={ticketFilters.includeVoided}
                        onChange={(event) => setTicketFilters((current) => ({ ...current, includeVoided: event.target.checked }))}
                      />
                      <span>Include voided</span>
                    </label>
                  </div>
                </section>

                <footer className="side-filter-footer">
                  <button
                    type="button"
                    className="text-button"
                    onClick={() => {
                      resetTicketFilters();
                      setFilterDrawerOpen(false);
                    }}
                    disabled={ticketState.loading}
                  >
                    Reset 7 days
                  </button>

                  <button
                    type="submit"
                    className="secondary-button"
                    disabled={ticketState.loading}
                  >
                    {ticketState.loading ? "Applying…" : "Apply & close"}
                  </button>
                </footer>
              </form>
            </aside>
          </div>
        )}
        </>}
      </main>

      {manualTicketOpen && canEdit && (
        <ManualTicketEditor
          onClose={() => setManualTicketOpen(false)}
          onCreated={handleManualTicketCreated}
        />
      )}

      {editingTicket && (
        <TicketEditor
          canEdit={canEdit}
          ticket={editingTicket}
          onClose={() => setEditingTicket(null)}
          onSaved={handleTicketSaved}
        />
      )}
    </div>
  );
}

export default AccountingWorkspace;
