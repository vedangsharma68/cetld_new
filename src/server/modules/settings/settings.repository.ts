import "server-only";
import { and, eq } from "drizzle-orm";
import { db } from "@/server/db/client";
import {
  workspaceMembers,
  workspaceSettings,
  workspaceAiSettings,
  workspaces,
} from "@/server/db/schema";
import type { UpdateBusinessSettingsInput } from "@/shared/schemas/settings.schema";
import { requireSettingsEditor } from "./settings.policy";

type SettingsTransaction = Parameters<Parameters<typeof db.transaction>[0]>[0];
const generalColumns = {
  businessName: workspaceSettings.businessName,
  defaultCurrency: workspaceSettings.defaultCurrency,
  defaultTimezone: workspaceSettings.defaultTimezone,
};
function findMembership(
  tx: SettingsTransaction,
  userId: string,
  workspaceId: string,
) {
  return tx
    .select({
      workspaceId: workspaceMembers.workspaceId,
      role: workspaceMembers.role,
    })
    .from(workspaceMembers)
    .where(
      and(
        eq(workspaceMembers.workspaceId, workspaceId),
        eq(workspaceMembers.userId, userId),
      ),
    )
    .for("share");
}
async function findAiSettings(tx: SettingsTransaction, workspaceId: string) {
  const [settings] = await tx
    .select({
      primaryModel: workspaceAiSettings.primaryModel,
      fallbackModel: workspaceAiSettings.fallbackModel,
    })
    .from(workspaceAiSettings)
    .where(eq(workspaceAiSettings.workspaceId, workspaceId));
  return settings ?? null;
}
export const settingsRepository = {
  async findForMember(userId: string, workspaceId: string) {
    return db.transaction(
      async (tx) => {
        const [member] = await findMembership(tx, userId, workspaceId);
        if (!member) return null;
        // Deliberately select only the approved low-sensitivity fields. Never select
        // owner phone, attestation, preference objects or provenance into this result.
        const [settings] = await tx
          .select(generalColumns)
          .from(workspaceSettings)
          .where(eq(workspaceSettings.workspaceId, workspaceId));
        return {
          member,
          settings: settings ?? null,
          aiSettings: await findAiSettings(tx, workspaceId),
        };
      },
      { isolationLevel: "repeatable read" },
    );
  },
  async updateForEditor(
    userId: string,
    { workspaceId, ...input }: UpdateBusinessSettingsInput,
  ) {
    return db.transaction(async (tx) => {
      const [member] = await findMembership(tx, userId, workspaceId);
      requireSettingsEditor(member ?? null, workspaceId);
      const updatedAt = new Date();
      await tx
        .update(workspaces)
        .set({ name: input.businessName, updatedAt })
        .where(eq(workspaces.id, workspaceId));
      const [settings] = await tx
        .insert(workspaceSettings)
        .values({ workspaceId, ...input, updatedAt })
        .onConflictDoUpdate({
          target: workspaceSettings.workspaceId,
          set: { ...input, updatedAt },
        })
        .returning(generalColumns);
      return { settings, aiSettings: await findAiSettings(tx, workspaceId) };
    });
  },
};
