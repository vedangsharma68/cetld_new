CREATE TABLE "clerk_identity_sync" (
	"clerk_user_id" text PRIMARY KEY NOT NULL,
	"updated_at_ms" bigint NOT NULL,
	"deleted" boolean DEFAULT false NOT NULL
);
--> statement-breakpoint
ALTER TABLE "clerk_identity_sync" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "clerk_webhook_receipts" (
	"id" text PRIMARY KEY NOT NULL,
	"received_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "clerk_webhook_receipts" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "users" DROP CONSTRAINT "users_role_check";--> statement-breakpoint
ALTER TABLE "users" ALTER COLUMN "role" SET DEFAULT 'viewer';--> statement-breakpoint
ALTER TABLE "signup_invites_v2" ADD COLUMN "workspace_id" uuid;--> statement-breakpoint
ALTER TABLE "signup_invites_v2" ADD COLUMN "consumed_by" uuid;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "clerk_user_id" text;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "clerk_banned" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "clerk_ban_pending" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "signup_invites_v2" ADD CONSTRAINT "signup_invites_v2_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "signup_invites_v2" ADD CONSTRAINT "signup_invites_v2_consumed_by_users_id_fk" FOREIGN KEY ("consumed_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
-- Clerk owns all credentials. Keep historical application identities and
-- signup metadata while removing the retired credential fields.
ALTER TABLE "email_signup_verifications" DROP COLUMN "password_hash";--> statement-breakpoint
ALTER TABLE "users" DROP COLUMN "password_hash";--> statement-breakpoint
ALTER TABLE "users" DROP COLUMN "session_version";--> statement-breakpoint
ALTER TABLE "users" ADD CONSTRAINT "users_clerk_user_id_unique" UNIQUE("clerk_user_id");--> statement-breakpoint
ALTER TABLE "users" ADD CONSTRAINT "users_role_check" CHECK ("users"."role" in ('admin','member','viewer'));
