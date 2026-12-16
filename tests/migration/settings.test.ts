import { it, expect, vi } from "vitest";
vi.mock("@/server/modules/settings/settings.repository", () => ({
  settingsRepository: {},
}));
import { createSettingsService } from "../../src/server/modules/settings/settings.service";
import { requireSettingsEditor } from "../../src/server/modules/settings/settings.policy";
it.each(["owner", "admin", "member"] as const)(
  "projects only general settings for %s",
  async (role) => {
    const row = {
      member: { workspaceId: "w", role },
      settings: {
        businessName: "Exact",
        defaultCurrency: "INR",
        defaultTimezone: "Asia/Kolkata",
        whatsappOwnerPhone: "private",
        ownerBotPreferences: { private: true },
      },
      aiSettings: {
        primaryModel: "exact-free",
        fallbackModel: null,
        offlineInvoiceProvenance: true,
      },
    };
    const view = await createSettingsService({
      findForMember: vi.fn().mockResolvedValue(row),
      updateForEditor: vi.fn(),
    }).read("u", "w");
    expect(view).toEqual({
      workspaceId: "w",
      canEdit: role !== "member",
      settings: {
        businessName: "Exact",
        defaultCurrency: "INR",
        defaultTimezone: "Asia/Kolkata",
      },
      aiSettings: { primaryModel: "exact-free", fallbackModel: null },
    });
    expect(JSON.stringify(view)).not.toMatch(
      /private|Provenance|Phone|Preferences/,
    );
  },
);
it("preserves missing settings rather than creating defaults on read", async () =>
  expect(
    await createSettingsService({
      findForMember: vi.fn().mockResolvedValue({
        member: { workspaceId: "w", role: "member" },
        settings: null,
        aiSettings: null,
      }),
      updateForEditor: vi.fn(),
    }).read("u", "w"),
  ).toMatchObject({ settings: null, aiSettings: null }));
it("hides foreign business and rejects inconsistent repository scope", async () => {
  await expect(
    createSettingsService({
      findForMember: vi.fn().mockResolvedValue(null),
      updateForEditor: vi.fn(),
    }).read("u", "foreign"),
  ).rejects.toMatchObject({ statusCode: 404 });
  await expect(
    createSettingsService({
      findForMember: vi
        .fn()
        .mockResolvedValue({ member: { workspaceId: "other", role: "owner" } }),
      updateForEditor: vi.fn(),
    }).read("u", "w"),
  ).rejects.toMatchObject({ statusCode: 404 });
});
it("allows settings edits only for an owner or admin of the target workspace", () => {
  expect(() =>
    requireSettingsEditor({ workspaceId: "w", role: "owner" }, "w"),
  ).not.toThrow();
  expect(() =>
    requireSettingsEditor({ workspaceId: "w", role: "admin" }, "w"),
  ).not.toThrow();
  expect(() =>
    requireSettingsEditor({ workspaceId: "w", role: "member" }, "w"),
  ).toThrow(expect.objectContaining({ statusCode: 403 }));
  expect(() =>
    requireSettingsEditor({ workspaceId: "other", role: "owner" }, "w"),
  ).toThrow(expect.objectContaining({ statusCode: 404 }));
});
