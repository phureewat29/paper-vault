CREATE TABLE `access_agents` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`public_key` text NOT NULL,
	`key_id` text NOT NULL,
	`state` text NOT NULL,
	`registered_at` text NOT NULL,
	`revoked_at` text
);
--> statement-breakpoint
CREATE UNIQUE INDEX `access_agents_keyId_unique` ON `access_agents` (`key_id`);--> statement-breakpoint
CREATE TABLE `access_grants` (
	`agent_id` text NOT NULL,
	`principal_id` text NOT NULL,
	`capabilities` text NOT NULL,
	PRIMARY KEY(`agent_id`, `principal_id`)
);
--> statement-breakpoint
CREATE TABLE `access_nonces` (
	`key_id` text NOT NULL,
	`nonce` text NOT NULL,
	`expires_at` text NOT NULL,
	PRIMARY KEY(`key_id`, `nonce`)
);
--> statement-breakpoint
CREATE TABLE `audit_entries` (
	`entry_index` integer PRIMARY KEY NOT NULL,
	`previous_hash` text NOT NULL,
	`event` text NOT NULL,
	`recorded_at` text NOT NULL,
	`hash` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `custody_handwritten_signatures` (
	`id` text PRIMARY KEY NOT NULL,
	`principal_id` text NOT NULL,
	`label` text NOT NULL,
	`hash` text NOT NULL,
	`captured_at` text NOT NULL,
	`sealed` blob NOT NULL
);
--> statement-breakpoint
CREATE INDEX `custody_handwritten_signatures_principal` ON `custody_handwritten_signatures` (`principal_id`,`captured_at`);--> statement-breakpoint
CREATE TABLE `custody_principals` (
	`id` text PRIMARY KEY NOT NULL,
	`kind` text NOT NULL,
	`name` text NOT NULL,
	`created_at` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `custody_source_documents` (
	`id` text PRIMARY KEY NOT NULL,
	`principal_id` text NOT NULL,
	`kind` text NOT NULL,
	`label` text NOT NULL,
	`content_hash` text NOT NULL,
	`deposited_at` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX `custody_source_documents_principal` ON `custody_source_documents` (`principal_id`,`deposited_at`);--> statement-breakpoint
CREATE TABLE `custody_source_files` (
	`source_document_id` text NOT NULL,
	`position` integer NOT NULL,
	`side` text NOT NULL,
	`format` text NOT NULL,
	`content_hash` text NOT NULL,
	`size_bytes` integer NOT NULL,
	`sealed` blob NOT NULL,
	PRIMARY KEY(`source_document_id`, `position`)
);
--> statement-breakpoint
CREATE TABLE `issuance_issuances` (
	`id` text PRIMARY KEY NOT NULL,
	`principal_id` text NOT NULL,
	`agent_id` text NOT NULL,
	`source_document_id` text NOT NULL,
	`state` text NOT NULL,
	`issued_at` text NOT NULL,
	`statement` text NOT NULL,
	`proof` text,
	`revoked_at` text,
	`revoked_by` text,
	`reason` text
);
--> statement-breakpoint
CREATE INDEX `issuance_issuances_principal` ON `issuance_issuances` (`principal_id`,`issued_at`);