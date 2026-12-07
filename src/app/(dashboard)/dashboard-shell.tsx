"use client";

import { SignOutButton, UserButton } from "@clerk/nextjs";
import { useQueryClient } from "@tanstack/react-query";
import {
  FileText,
  LayoutGrid,
  LogOut,
  Menu,
  MessageSquare,
  RefreshCw,
  Settings,
  Users,
} from "lucide-react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useRef } from "react";
import { LegacyBrand } from "@/client/components/legacy-brand";
import "./dashboard-shell.css";

const navigation = [
  { label: "Overview", href: "/app", Icon: LayoutGrid },
  { label: "Customers", href: "/customers", Icon: Users },
  { label: "Invoices", href: "/invoices", Icon: FileText },
  { label: "Conversations", href: "/conversations", Icon: MessageSquare },
  { label: "Settings", href: "/settings", Icon: Settings },
];

export function DashboardShell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const current = navigation.find(
    ({ href }) => pathname === href || pathname.startsWith(href + "/"),
  );
  const drawer = useRef<HTMLDialogElement>(null);
  const queryClient = useQueryClient();
  const router = useRouter();
  useEffect(() => {
    const mobileLayout = window.matchMedia("(max-width: 800px)");
    const dismissOnDesktop = () => {
      if (!mobileLayout.matches) drawer.current?.close();
    };
    mobileLayout.addEventListener("change", dismissOnDesktop);
    return () => mobileLayout.removeEventListener("change", dismissOnDesktop);
  }, []);

  const menu = (
    <>
      <LegacyBrand />
      <div className="cetld-nav-label">Business</div>
      <nav className="cetld-navigation" aria-label="Main navigation">
        {navigation.map(({ label, href, Icon }) => (
          <Link
            href={href}
            key={href}
            aria-current={current?.href === href ? "page" : undefined}
            prefetch={false}
          >
            <Icon size={18} aria-hidden="true" />
            {label}
          </Link>
        ))}
      </nav>
      <div className="cetld-sidebar-actions">
        <SignOutButton redirectUrl="/">
          <button type="button" onClick={() => queryClient.clear()}>
            <LogOut size={18} aria-hidden="true" />
            Sign out
          </button>
        </SignOutButton>
      </div>
    </>
  );

  return (
    <div className="cetld-shell">
      <aside className="cetld-sidebar cetld-sidebar-desktop">{menu}</aside>
      <dialog
        id="cetld-mobile-navigation"
        aria-label="Business navigation"
        className="cetld-sidebar cetld-sidebar-mobile"
        ref={drawer}
        onClick={(event) => {
          const target = event.target;
          if (
            target === event.currentTarget ||
            (target instanceof Element && target.closest("a"))
          ) {
            event.currentTarget.close();
          }
        }}
      >
        {menu}
        <button
          className="cetld-drawer-close"
          type="button"
          onClick={() => drawer.current?.close()}
        >
          Close navigation
        </button>
      </dialog>
      <main className="cetld-main">
        <header className="cetld-topbar">
          <div className="cetld-topbar-group">
            <button
              type="button"
              className="cetld-mobile-menu"
              aria-label="Open navigation"
              aria-controls="cetld-mobile-navigation"
              onClick={() => drawer.current?.showModal()}
            >
              <Menu size={19} aria-hidden="true" />
            </button>
            <span>Business</span>
            <span aria-hidden="true">/</span>
            <strong>{current?.label}</strong>
          </div>
          <div className="cetld-topbar-group">
            <button
              type="button"
              aria-label="Refresh"
              onClick={() => {
                void queryClient.invalidateQueries();
                router.refresh();
              }}
            >
              <RefreshCw size={17} aria-hidden="true" />
            </button>
            <UserButton />
          </div>
        </header>
        <div className="cetld-content">{children}</div>
      </main>
    </div>
  );
}
