type PrivacySnapshot = {
  terms: string[];
  localTerms: string[];
  values: string[];
  identifiers: string[];
  files: never[];
};
export function prepareWhatsAppDispatch(input: {
  supabase: {
    rpc: (
      name: string,
      args: { p_workspace_id: string; p_phone: string },
    ) => Promise<{ data: PrivacySnapshot | null }>;
  };
  workspaceId: string;
  phone: string;
}): Promise<
  (
    payload: Record<string, unknown>,
    options: { audience: "owner" | "customer" },
  ) => void
>;
