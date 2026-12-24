CREATE TABLE `access_agent_keys` (
	`key_id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`public_key` text NOT NULL,
	`state` text NOT NULL,
	`registered_at` text NOT NULL,
	`revoked_at` text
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
	`label` text NOT NULL,
	`hash` text NOT NULL,
	`captured_at` text NOT NULL,
	`sealed` blob NOT NULL
);
--> statement-breakpoint
CREATE INDEX `custody_handwritten_signatures_captured` ON `custody_handwritten_signatures` (`captured_at`);--> statement-breakpoint
CREATE TABLE `custody_source_documents` (
	`id` text PRIMARY KEY NOT NULL,
	`kind` text NOT NULL,
	`label` text NOT NULL,
	`content_hash` text NOT NULL,
	`deposited_at` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX `custody_source_documents_deposited` ON `custody_source_documents` (`deposited_at`);--> statement-breakpoint
CREATE TABLE `custody_source_files` (
	`source_document_id` text NOT NULL,
	`position` integer NOT NULL,
	`side` text NOT NULL,
	`format` text NOT NULL,
	`content_hash` text NOT NULL,
	`size_bytes` integer NOT NULL,
	`rectified_from` text,
	`sealed` blob NOT NULL,
	PRIMARY KEY(`source_document_id`, `position`)
);
--> statement-breakpoint
CREATE TABLE `issuance_issuances` (
	`id` text PRIMARY KEY NOT NULL,
	`source_document_id` text NOT NULL,
	`state` text NOT NULL,
	`issued_at` text NOT NULL,
	`statement` text NOT NULL,
	`attestation` text,
	`revoked_at` text,
	`revoked_by` text,
	`reason` text
);
--> statement-breakpoint
CREATE INDEX `issuance_issuances_issued` ON `issuance_issuances` (`issued_at`);