"use client";

import { SignOutButton } from "@clerk/nextjs";
import { useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { LegacyIcon } from "@/client/features/legacy-ui/legacy-icon";
import { useInvoices } from "@/client/queries/invoices.queries";
import { useProfile } from "@/client/queries/profile.queries";
import { useWorkspaces } from "@/client/queries/workspaces.queries";
import {
  usePreference,
  writePreference,
} from "@/client/features/legacy-ui/preferences";
import { useAssistantClearance } from "./assistant-clearance";
import "@/client/features/legacy-ui/legacy-ui.css";
import "./dashboard-shell.css";

// Order, labels, icons and layout follow render() in the deployed app.js.
const navigation = [
  { label: "Overview", icon: "grid", href: "/app" },
  { label: "Assistant", icon: "assistant" },
  { label: "Business records", icon: "records", href: "/business-records" },
  { label: "Invoices", icon: "invoice", href: "/invoices" },
  { label: "Conversations", icon: "chat", href: "/conversations" },
  { label: "Payments", icon: "wallet" },
  { label: "Connections", icon: "link" },
] as const;

const mobileQuery = "(max-width: 800px)";
export function DashboardShell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const router = useRouter();
  const queryClient = useQueryClient();
  const profile = useProfile();
  const workspaces = useWorkspaces();
  const business =
    workspaces.data?.length === 1 ? workspaces.data[0] : undefined;
  const invoices = useInvoices({
    workspaceId: business?.id ?? "",
    page: 1,
    pageSize: 1,
  });
  const invoiceCount = invoices.data?.meta.total;

  const fullName = profile.data?.fullName?.trim() || "Account";
  const businessName = business?.name ?? "Business";
  const words = fullName.split(/\s+/);
  const initials =
    fullName === "Account"
      ? "AC"
      : words.length === 1
        ? fullName.slice(0, 2).toUpperCase()
        : (words[0][0] + words[words.length - 1][0]).toUpperCase();
  const page = pathname.startsWith("/settings")
    ? "Settings"
    : pathname.startsWith("/customers")
      ? "Customers"
      : navigation.find(
          (item) =>
            "href" in item &&
            (pathname === item.href || pathname.startsWith(item.href + "/")),
        )?.label;

  const [open, setOpen] = useState(false);
  const collapsed = usePreference("cetld.sidebar-collapsed") === "true";
  const dark = usePreference("cetld.theme") === "dark";
  const root = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const launcher = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLButtonElement>(null);
  const sidebar = useRef<HTMLElement>(null);
  useAssistantClearance(root, content, launcher, pathname);
  useEffect(() => {
    if (!window.location.hash) content.current?.scrollTo({ top: 0 });
  }, [pathname]);
  useEffect(() => {
    const layout = matchMedia(mobileQuery);
    const closeOnDesktop = () => {
      if (!layout.matches) setOpen(false);
      if (sidebar.current)
        sidebar.current.inert =
          layout.matches && !sidebar.current.classList.contains("open");
    };
    closeOnDesktop();
    layout.addEventListener("change", closeOnDesktop);
    return () => layout.removeEventListener("change", closeOnDesktop);
  }, []);
  useEffect(() => {
    if (sidebar.current)
      sidebar.current.inert = matchMedia(mobileQuery).matches && !open;
    if (open) sidebar.current?.querySelector<HTMLElement>("nav a")?.focus();
  }, [open]);
  useEffect(() => {
    const color = document.querySelector<HTMLMetaElement>(
      'meta[name="theme-color"]',
    );
    if (color) color.content = dark ? "#101820" : "#f3f5f6";
  }, [dark]);

  const dismiss = (restoreFocus = false) => {
    setOpen(false);
    if (restoreFocus) requestAnimationFrame(() => menu.current?.focus());
  };
  const collapseLabel = `${collapsed ? "Expand" : "Collapse"} navigation`;

  return (
    <div
      className={`legacy-ui${dark ? " dark" : ""}`}
      ref={root}
      onKeyDown={(event) => {
        if (event.key === "Escape" && open) dismiss(true);
      }}
    >
      <div className={`shell${collapsed ? " sidebar-collapsed" : ""}`}>
        <button
          className={`nav-scrim${open ? " open" : ""}`}
          type="button"
          tabIndex={-1}
          aria-label="Close navigation"
          onClick={() => dismiss(true)}
        />
        <aside
          className={`sidebar${open ? " open" : ""}`}
          id="app-navigation"
          ref={sidebar}
        >
          <div className="sidebar-brand-row">
            <div className="brand">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src="/legacy-ui/favicon.svg" alt="" width="38" height="38" />
              cetld
            </div>
            <button
              type="button"
              className="btn ghost square collapse-nav"
              aria-label={collapseLabel}
              title={collapseLabel}
              onClick={() =>
                writePreference("cetld.sidebar-collapsed", String(!collapsed))
              }
            >
              <LegacyIcon name="menu" />
            </button>
          </div>
          <div className="nav-label">Business</div>
          <nav className="nav" aria-label="Main navigation">
            {navigation.map((item) => {
              const label = (
                <>
                  <LegacyIcon name={item.icon} />
                  <span className="nav-text">{item.label}</span>
                  {item.label === "Invoices" && invoiceCount !== undefined && (
                    <small aria-hidden="true">{invoiceCount}</small>
                  )}
                </>
              );
              return "href" in item ? (
                <Link
                  key={item.label}
                  href={item.href}
                  prefetch={false}
                  title={item.label}
                  className={page === item.label ? "active" : ""}
                  aria-current={page === item.label ? "page" : undefined}
                  onClick={() => dismiss()}
                >
                  {label}
                </Link>
              ) : (
                <button
                  key={item.label}
                  type="button"
                  disabled
                  title={`${item.label} is unavailable in this preview`}
                >
                  {label}
                </button>
              );
            })}
          </nav>
          <div className="setup-card">
            <span className="setup-progress">
              <i />
            </span>
            <div>
              <strong>Business setup</strong>
              <small>
                {invoiceCount ? "2 of 3 complete" : "1 of 3 complete"}
              </small>
            </div>
            <button
              type="button"
              className="btn ghost square"
              disabled
              aria-label="Business setup is unavailable in this preview"
            >
              <LegacyIcon name="arrow" />
            </button>
          </div>
          <div className="sidebar-bottom">
            <div className="nav-label">Business</div>
            <nav className="nav utility-nav" aria-label="Business settings">
              <Link
                href="/settings"
                prefetch={false}
                title="Settings"
                className={page === "Settings" ? "active" : ""}
                aria-current={page === "Settings" ? "page" : undefined}
                onClick={() => dismiss()}
              >
                <LegacyIcon name="cog" />
                <span className="nav-text">Settings</span>
              </Link>
              <SignOutButton redirectUrl="/">
                <button
                  type="button"
                  className="sign-out"
                  title="Sign out"
                  onClick={() => queryClient.clear()}
                >
                  <LegacyIcon name="logout" />
                  <span className="nav-text">Sign out</span>
                </button>
              </SignOutButton>
            </nav>
            <div
              className="workspace-badge"
              aria-label={`${fullName}, ${businessName}`}
            >
              <span className="avatar" aria-hidden="true">
                {initials}
              </span>
              <div>
                <strong title={fullName}>{fullName}</strong>
                <small title={businessName}>{businessName}</small>
              </div>
            </div>
          </div>
        </aside>
        <main className="main" inert={open}>
          <header className="topbar">
            <div className="row">
              <button
                type="button"
                className="btn ghost square mobile-menu"
                aria-label="Open navigation"
                aria-controls="app-navigation"
                aria-expanded={open}
                ref={menu}
                onClick={() => setOpen(true)}
              >
                <LegacyIcon name="menu" />
              </button>
              <div className="crumb">
                <span>Business</span>
                <span>/</span>
                <strong>{page}</strong>
              </div>
            </div>
            <div className="row">
              <span className="sync">
                <i />
                {workspaces.isPending
                  ? "Loading…"
                  : workspaces.isError
                    ? "Sync unavailable"
                    : "Live"}
              </span>
              <button
                type="button"
                className="btn ghost square"
                aria-label="Toggle dark mode"
                aria-pressed={dark}
                onClick={() =>
                  writePreference("cetld.theme", dark ? "light" : "dark")
                }
              >
                <LegacyIcon name="moon" />
              </button>
              <button
                type="button"
                className="btn ghost square"
                aria-label="Refresh invoices"
                onClick={() => {
                  void queryClient.invalidateQueries();
                  router.refresh();
                }}
              >
                <LegacyIcon name="refresh" />
              </button>
              <span className="avatar" title={fullName} aria-label={fullName}>
                {initials}
              </span>
            </div>
          </header>
          <div className="content" ref={content}>
            <div className="page">{children}</div>
            <footer className="app-footer">
              Questions or issues?{" "}
              <a href="mailto:vedangsharma52@gmail.com">
                vedangsharma52@gmail.com
              </a>
              <span>·</span>
              <a href="tel:+919871367051">+91 98713 67051</a>
            </footer>
          </div>
        </main>
        <button
          className="assistant-fab"
          type="button"
          disabled
          aria-label="Cetld Assistant is unavailable in this preview"
          title="Assistant is unavailable in this preview"
          ref={launcher}
        >
          <LegacyIcon name="assistant" />
          <span>Assistant</span>
        </button>
      </div>
    </div>
  );
}
