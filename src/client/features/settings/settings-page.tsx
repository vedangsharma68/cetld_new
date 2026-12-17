"use client";
import { AutomationSettingsPanels } from "./automation-settings-panels";
import { BusinessRecords } from "./business-records";
import { BusinessSettingsForm } from "./business-settings-form";
import { ProfileForm } from "./profile-form";
import { useEffect, useRef, useState } from "react";
import { SignOutButton } from "@clerk/nextjs";
import { useQueryClient } from "@tanstack/react-query";
import { LegacyIcon } from "@/client/features/legacy-ui/legacy-icon";
import {
  usePreference,
  writePreference,
} from "@/client/features/legacy-ui/preferences";
import { useWorkspaces } from "@/client/queries/workspaces.queries";
import { useBusinessSettings } from "@/client/queries/settings.queries";
import { QueryBoundary } from "@/client/components/common/query-boundary";
import type { Workspace } from "@/client/api/workspaces.api";
export function SettingsPage() {
  const businesses = useWorkspaces();
  const [selected, setSelected] = useState("");
  const workspace =
    businesses.data?.find((row) => row.id === selected) ?? businesses.data?.[0];
  const dark = usePreference("cetld.theme") === "dark";
  const queryClient = useQueryClient();
  const content = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const panels = content.current;
    const hash = window.location.hash;
    const target = document.getElementById(hash.slice(1));
    if (!panels || !target || !panels.contains(target)) return;

    // A reload can hit the fragment before the business/profile queries expand
    // their panels. Preserve the initial fragment until the user takes over.
    const resize = new ResizeObserver(() => {
      if (window.location.hash === hash) {
        target.scrollIntoView({ block: "start", behavior: "instant" });
      }
    });
    const stop = () => resize.disconnect();
    const interactions = [
      "pointerdown",
      "keydown",
      "wheel",
      "touchstart",
      "hashchange",
    ];
    resize.observe(panels);
    for (const event of interactions)
      window.addEventListener(event, stop, { once: true, passive: true });
    return () => {
      stop();
      for (const event of interactions) window.removeEventListener(event, stop);
    };
  }, []);
  return (
    <>
      <div className="page-intro settings-intro">
        <div>
          <h1>Settings</h1>
          <p>Your business, your preferences.</p>
        </div>
      </div>
      <div className="settings-layout">
        <nav className="settings-nav" aria-label="Settings sections">
          <span className="settings-branch-label">Business</span>
          <div className="settings-branch-children">
            <a href="#profile">
              <LegacyIcon name="profile" />
              <span>Profile</span>
            </a>
            <a href="#follow-up-preferences">
              <LegacyIcon name="clock" />
              <span>Follow-up</span>
            </a>
            <a href="#owner-whatsapp">
              <LegacyIcon name="chat" />
              <span>WhatsApp &amp; assistant</span>
            </a>
            {workspace?.canReadBusinessRecords && (
              <a href="#business-records">
                <LegacyIcon name="records" />
                <span>Business records</span>
              </a>
            )}
            <a href="#preferences">
              <LegacyIcon name="sliders" />
              <span>Preferences</span>
            </a>
            <a href="#account">
              <LegacyIcon name="shield" />
              <span>Account</span>
            </a>
          </div>
        </nav>
        <div className="settings-content" ref={content}>
          <section
            className="panel"
            id="profile"
            aria-labelledby="business-profile-heading"
          >
            <div className="panel-head">
              <div>
                <h2 id="business-profile-heading" className="icon-heading">
                  <LegacyIcon name="profile" />
                  Business profile
                </h2>
                <p>Business details</p>
              </div>
            </div>
            <ProfileForm />
            <QueryBoundary query={businesses}>
              {(rows) => (
                <SettingsBusiness
                  businesses={rows}
                  workspaceId={workspace?.id ?? ""}
                  onSelect={setSelected}
                />
              )}
            </QueryBoundary>
          </section>
          <AutomationSettingsPanels
            workspaceId={workspace?.id ?? ""}
            owned={workspace?.canManageLifecycle === true}
          />
          <div
            id="business-records"
            hidden={!workspace?.canReadBusinessRecords}
          >
            {workspace?.canReadBusinessRecords && (
              <BusinessRecords key={workspace.id} workspaceId={workspace.id} />
            )}
          </div>
          <section className="panel" id="preferences">
            <div className="panel-head">
              <div>
                <h2 className="icon-heading">
                  <LegacyIcon name="sliders" />
                  Preferences
                </h2>
                <p>Saved on this device.</p>
              </div>
            </div>
            <div className="panel-body">
              <label className="setting-row">
                <div>
                  <h3>Dark mode</h3>
                  <p>A softer view in low light.</p>
                </div>
                <input
                  type="checkbox"
                  className="toggle"
                  aria-label="Dark mode"
                  checked={dark}
                  onChange={(event) =>
                    writePreference(
                      "cetld.theme",
                      event.target.checked ? "dark" : "light",
                    )
                  }
                />
              </label>
            </div>
          </section>
          <section className="panel" id="account">
            <div className="panel-head">
              <div>
                <h2 className="icon-heading">
                  <LegacyIcon name="shield" />
                  Account
                </h2>
              </div>
              <span className="tag private">Private</span>
            </div>
            <div className="panel-body">
              <SignOutButton redirectUrl="/">
                <button
                  type="button"
                  className="btn ghost"
                  onClick={() => queryClient.clear()}
                >
                  <LegacyIcon name="logout" /> Sign out
                </button>
              </SignOutButton>
              <p className="settings-hint mt-3">
                Invoices stay private to your business after sign-out.
              </p>
            </div>
          </section>
        </div>
      </div>
    </>
  );
}
function SettingsBusiness({
  businesses,
  workspaceId,
  onSelect,
}: {
  businesses: Workspace[];
  workspaceId: string;
  onSelect: (id: string) => void;
}) {
  const settings = useBusinessSettings(workspaceId);
  return (
    <div className="panel-body space-y-6">
      <label className="flex flex-wrap items-center gap-3">
        Business
        <select
          aria-label="Business"
          className="min-w-0 max-w-full rounded border p-2"
          value={workspaceId}
          onChange={(e) => onSelect(e.target.value)}
        >
          {businesses.map((w) => (
            <option key={w.id} value={w.id}>
              {w.name}
            </option>
          ))}
        </select>
      </label>
      <QueryBoundary query={settings}>
        {(view) => (
          <>
            <section
              className="space-y-4"
              aria-label="General business settings"
            >
              <h2 className="text-lg font-semibold">Business</h2>
              {view.canEdit ? (
                <BusinessSettingsForm
                  key={workspaceId}
                  view={view}
                  workspaceName={
                    businesses.find((business) => business.id === workspaceId)
                      ?.name ?? ""
                  }
                />
              ) : view.settings ? (
                <dl className="space-y-3">
                  <div>
                    <dt className="text-sm muted">Business name</dt>
                    <dd className="break-words">
                      {view.settings.businessName ?? "Not set"}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-sm muted">Default currency</dt>
                    <dd>{view.settings.defaultCurrency}</dd>
                  </div>
                  <div>
                    <dt className="text-sm muted">Default timezone</dt>
                    <dd className="break-words">
                      {view.settings.defaultTimezone}
                    </dd>
                  </div>
                </dl>
              ) : (
                <p>
                  No saved general settings. Nothing was created by viewing this
                  page.
                </p>
              )}
            </section>
            <section className="space-y-4" aria-label="AI model settings">
              <h2 className="text-lg font-semibold">AI models</h2>
              {view.aiSettings ? (
                <dl className="space-y-3">
                  <div>
                    <dt className="text-sm muted">Primary model</dt>
                    <dd className="break-words">
                      {view.aiSettings.primaryModel}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-sm muted">Fallback model</dt>
                    <dd className="break-words">
                      {view.aiSettings.fallbackModel ?? "None"}
                    </dd>
                  </div>
                </dl>
              ) : (
                <p>No saved AI model settings.</p>
              )}
            </section>
            {!view.canEdit && (
              <p className="text-sm muted">
                Business settings are read-only for your role.
              </p>
            )}
          </>
        )}
      </QueryBoundary>
    </div>
  );
}
