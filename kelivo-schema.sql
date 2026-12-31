CREATE TABLE "asset_gc_rows" ("asset_id" TEXT NOT NULL REFERENCES asset_rows (id) ON DELETE CASCADE, "not_before" INTEGER NOT NULL, "attempts" INTEGER NOT NULL DEFAULT 0 CHECK("attempts" >= 0), "generation" INTEGER NOT NULL DEFAULT 0 CHECK("generation" >= 0), PRIMARY KEY ("asset_id"));
CREATE TABLE "asset_reference_dirty_rows" ("revision_id" TEXT NOT NULL REFERENCES message_rows (id) ON DELETE CASCADE, PRIMARY KEY ("revision_id"));
CREATE TABLE "asset_rows" ("id" TEXT NOT NULL, "content_hash" TEXT NOT NULL UNIQUE, "path" TEXT NOT NULL, "byte_size" INTEGER NOT NULL CHECK("byte_size" >= 0), "width" INTEGER NULL CHECK("width" > 0), "height" INTEGER NULL CHECK("height" > 0), "thumbnail_path" TEXT NULL, "created_at" INTEGER NOT NULL, "last_referenced_at" INTEGER NOT NULL, "extras_json" TEXT NOT NULL DEFAULT '{}', PRIMARY KEY ("id"));
CREATE TABLE "assistant_memory_rows" ("id" TEXT NOT NULL, "sort_order" INTEGER NOT NULL CHECK("sort_order" >= 0), "assistant_id" TEXT NOT NULL, "payload" TEXT NOT NULL, "updated_at" INTEGER NOT NULL, PRIMARY KEY ("id"));
CREATE TABLE "assistant_rows" ("id" TEXT NOT NULL, "sort_order" INTEGER NOT NULL CHECK("sort_order" >= 0), "payload" TEXT NOT NULL, "updated_at" INTEGER NOT NULL, PRIMARY KEY ("id"));
CREATE TABLE "assistant_tag_rows" ("id" TEXT NOT NULL, "sort_order" INTEGER NOT NULL CHECK("sort_order" >= 0), "payload" TEXT NOT NULL, "updated_at" INTEGER NOT NULL, PRIMARY KEY ("id"));
CREATE TABLE "chat_storage_meta_rows" ("key" TEXT NOT NULL, "value" TEXT NOT NULL, PRIMARY KEY ("key"));
CREATE TABLE context_operation_state(
  conversation_id TEXT PRIMARY KEY REFERENCES conversation_rows(id) ON DELETE CASCADE,
  revision TEXT NOT NULL,
  metadata TEXT NOT NULL
) WITHOUT ROWID
;
CREATE TABLE "conversation_mcp_server_rows" ("conversation_id" TEXT NOT NULL REFERENCES conversation_rows (id) ON DELETE CASCADE, "server_id" TEXT NOT NULL, "ordinal" INTEGER NOT NULL CHECK("ordinal" >= 0), PRIMARY KEY ("conversation_id", "server_id"), UNIQUE ("conversation_id", "ordinal"));
CREATE TABLE "conversation_rows" ("id" TEXT NOT NULL, "title" TEXT NOT NULL, "created_at" INTEGER NOT NULL, "updated_at" INTEGER NOT NULL, "is_pinned" INTEGER NOT NULL DEFAULT 0 CHECK ("is_pinned" IN (0, 1)), "assistant_id" TEXT NULL, "truncate_index" INTEGER NOT NULL DEFAULT -1 CHECK("truncate_index" >= -1), "version_selections_json" TEXT NOT NULL DEFAULT '{}', "summary" TEXT NULL, "last_summarized_message_count" INTEGER NOT NULL DEFAULT 0 CHECK("last_summarized_message_count" >= 0), "chat_suggestions_json" TEXT NOT NULL DEFAULT '[]', "injected_memory_hash" TEXT NULL, "last_memory_extracted_order" INTEGER NOT NULL DEFAULT -1 CHECK("last_memory_extracted_order" >= -1), "chat_model_provider" TEXT NULL, "chat_model_id" TEXT NULL, "extras_json" TEXT NOT NULL DEFAULT '{}', PRIMARY KEY ("id"));
CREATE TABLE "extension_entity_rows" ("kind" TEXT NOT NULL CHECK("kind" IS NOT ''), "id" TEXT NOT NULL, "sort_order" INTEGER NOT NULL CHECK("sort_order" >= 0), "owner_id" TEXT NULL, "payload" TEXT NOT NULL, "updated_at" INTEGER NOT NULL, PRIMARY KEY ("kind", "id"));
CREATE TABLE "gc_audit_rows" ("id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT, "kind" TEXT NOT NULL, "entity_id" TEXT NOT NULL, "completed_at" INTEGER NOT NULL);
CREATE VIRTUAL TABLE "gen_ui_surface_search" USING fts5(search_text);
CREATE TABLE "gen_ui_surface_state_rows" ("revision_id" TEXT NOT NULL REFERENCES message_rows(id)ON DELETE CASCADE, "surface_key" TEXT NOT NULL CHECK (surface_key IS NOT ''), "source_hash" TEXT NOT NULL CHECK (source_hash IS NOT ''), "state_version" INTEGER NOT NULL DEFAULT 1 CHECK (typeof(state_version) = 'integer' AND state_version > 0), "state_json" TEXT NOT NULL DEFAULT '{"inputs":{},"view":{}}' CHECK (length(CAST(state_json AS BLOB)) <= 32768 AND CASE WHEN json_valid(state_json) THEN json_type(state_json) IS 'object' AND json_type(state_json, '$.inputs') IS 'object' AND json_type(state_json, '$.view') IS 'object' ELSE 0 END), "search_text" TEXT NOT NULL DEFAULT '' CHECK (length(CAST(search_text AS BLOB)) <= 16384), "updated_at" INTEGER NOT NULL, PRIMARY KEY(revision_id, surface_key));
CREATE TABLE "generation_batch_rows" ("id" TEXT NOT NULL, "topic_id" TEXT NULL REFERENCES generation_topic_rows(id)ON DELETE CASCADE, "provider_id" TEXT NOT NULL, "model_id" TEXT NOT NULL, "mode" TEXT NOT NULL, "prompt" TEXT NOT NULL, "negative_prompt" TEXT NULL, "params_json" TEXT NOT NULL, "references_json" TEXT NOT NULL, "status" TEXT NOT NULL, "error_json" TEXT NULL, "source" TEXT NOT NULL, "parent_item_id" TEXT NULL, "conversation_id" TEXT NULL, "message_id" TEXT NULL, "created_at" INTEGER NOT NULL, "started_at" INTEGER NULL, "finished_at" INTEGER NULL, PRIMARY KEY(id));
CREATE TABLE "generation_item_rows" ("id" TEXT NOT NULL, "batch_id" TEXT NOT NULL REFERENCES generation_batch_rows(id)ON DELETE CASCADE, "ordinal" INTEGER NOT NULL, "mode" TEXT NOT NULL, "path" TEXT NOT NULL, "thumbnail_path" TEXT NULL, "width" INTEGER NULL, "height" INTEGER NULL, "duration_ms" INTEGER NULL, "mime" TEXT NOT NULL, "byte_size" INTEGER NOT NULL, "revised_prompt" TEXT NULL, "favorite" INTEGER NOT NULL DEFAULT 0 CHECK (favorite IN (0, 1)), "status" TEXT NOT NULL, "created_at" INTEGER NOT NULL, PRIMARY KEY(id));
CREATE TABLE "generation_run_rows" ("id" TEXT NOT NULL, "conversation_id" TEXT NOT NULL REFERENCES conversation_rows (id) ON DELETE CASCADE, "target_revision_id" TEXT NOT NULL, "state" TEXT NOT NULL CHECK("state" IN ('preparing', 'requesting', 'streaming', 'waiting_tool', 'completed', 'failed', 'cancelled', 'interrupted')), "state_revision" INTEGER NOT NULL DEFAULT 0 CHECK("state_revision" >= 0), "checkpoint_seq" INTEGER NOT NULL DEFAULT 0 CHECK("checkpoint_seq" >= 0), "error_code" TEXT NULL, "created_at" INTEGER NOT NULL, "updated_at" INTEGER NOT NULL, "terminal_at" INTEGER NULL, PRIMARY KEY ("id"), FOREIGN KEY (target_revision_id) REFERENCES message_rows (id) DEFERRABLE INITIALLY DEFERRED, CHECK (updated_at >= created_at), CHECK (terminal_at IS NULL OR terminal_at >= created_at), CHECK ((state IN ('preparing', 'requesting', 'streaming', 'waiting_tool') AND terminal_at IS NULL) OR (state IN ('completed', 'failed', 'cancelled', 'interrupted') AND terminal_at IS NOT NULL)), CHECK (error_code IS NULL OR (length(error_code) BETWEEN 1 AND 128 AND state IN ('failed', 'cancelled', 'interrupted'))));
CREATE TABLE "generation_topic_rows" ("id" TEXT NOT NULL, "title" TEXT NOT NULL, "title_source" TEXT NOT NULL, "created_at" INTEGER NOT NULL, "updated_at" INTEGER NOT NULL, PRIMARY KEY(id));
CREATE TABLE "instruction_injection_rows" ("id" TEXT NOT NULL, "sort_order" INTEGER NOT NULL CHECK("sort_order" >= 0), "payload" TEXT NOT NULL, "updated_at" INTEGER NOT NULL, PRIMARY KEY ("id"));
CREATE TABLE "mcp_server_rows" ("id" TEXT NOT NULL, "sort_order" INTEGER NOT NULL CHECK("sort_order" >= 0), "payload" TEXT NOT NULL, "updated_at" INTEGER NOT NULL, PRIMARY KEY ("id"));
CREATE TABLE "memory_entry_rows" ("id" TEXT NOT NULL, "sort_order" INTEGER NOT NULL CHECK("sort_order" >= 0), "scope" TEXT NOT NULL CHECK("scope" IN ('global', 'assistant')), "assistant_id" TEXT NULL, "type" TEXT NOT NULL CHECK("type" IN ('identity', 'workflow', 'voice', 'instruction')), "status" TEXT NOT NULL CHECK("status" IN ('active', 'archived')), "content" TEXT NOT NULL, "content_normalized" TEXT NOT NULL, "entry_created_at" INTEGER NOT NULL, "entry_updated_at" INTEGER NOT NULL, "payload" TEXT NOT NULL, "updated_at" INTEGER NOT NULL, PRIMARY KEY ("id"), CHECK ((scope = 'global' AND assistant_id IS NULL) OR (scope = 'assistant' AND assistant_id IS NOT NULL)), CHECK (entry_updated_at >= entry_created_at));
CREATE TABLE "message_asset_rows" ("conversation_id" TEXT NOT NULL, "revision_id" TEXT NOT NULL REFERENCES message_rows (id) ON DELETE CASCADE, "asset_id" TEXT NOT NULL REFERENCES asset_rows (id) ON DELETE CASCADE, "kind" TEXT NOT NULL CHECK("kind" IS NOT ''), PRIMARY KEY ("revision_id", "asset_id", "kind"));
CREATE TABLE "message_part_rows" ("part_id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT, "conversation_id" TEXT NOT NULL, "revision_id" TEXT NOT NULL, "ordinal" INTEGER NOT NULL CHECK("ordinal" >= 0), "kind" TEXT NOT NULL CHECK("kind" IS NOT ''), "payload" TEXT NOT NULL, "created_at" INTEGER NOT NULL, "updated_at" INTEGER NOT NULL, UNIQUE ("revision_id", "ordinal"), FOREIGN KEY (revision_id) REFERENCES message_rows (id) ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED, CHECK (updated_at >= created_at));
CREATE TABLE "message_prompt_rows" ("revision_id" TEXT NOT NULL, "conversation_id" TEXT NOT NULL, "payload" TEXT NOT NULL, "carries_memory_snapshot" INTEGER NOT NULL DEFAULT 0 CHECK ("carries_memory_snapshot" IN (0, 1)), "created_at" INTEGER NOT NULL, PRIMARY KEY ("revision_id"), FOREIGN KEY (revision_id) REFERENCES message_rows (id) ON DELETE CASCADE);
CREATE TABLE "message_rows" ("id" TEXT NOT NULL, "conversation_id" TEXT NOT NULL REFERENCES conversation_rows (id) ON DELETE CASCADE, "role" TEXT NOT NULL CHECK("role" IS NOT ''), "timestamp" INTEGER NOT NULL, "model_id" TEXT NULL, "provider_id" TEXT NULL, "total_tokens" INTEGER NULL CHECK("total_tokens" >= 0), "is_streaming" INTEGER NOT NULL DEFAULT 0 CHECK ("is_streaming" IN (0, 1)), "reasoning_start_at" INTEGER NULL, "reasoning_finished_at" INTEGER NULL, "translation" TEXT NULL, "reasoning_segments_json" TEXT NULL, "group_id" TEXT NULL, "version" INTEGER NOT NULL DEFAULT 0 CHECK("version" >= 0), "prompt_tokens" INTEGER NULL CHECK("prompt_tokens" >= 0), "completion_tokens" INTEGER NULL CHECK("completion_tokens" >= 0), "cached_tokens" INTEGER NULL CHECK("cached_tokens" >= 0), "duration_ms" INTEGER NULL CHECK("duration_ms" >= 0), "message_order" INTEGER NOT NULL CHECK("message_order" >= 0), "updated_at" INTEGER NULL, "sender_id" TEXT NULL, "extras_json" TEXT NOT NULL DEFAULT '{}', PRIMARY KEY ("id"), UNIQUE ("conversation_id", "message_order"), UNIQUE ("conversation_id", "group_id", "version"));
CREATE TABLE "preference_rows" ("key" TEXT NOT NULL, "value" TEXT NOT NULL, "updated_at" INTEGER NOT NULL, PRIMARY KEY ("key"));
CREATE TABLE "provider_artifact_rows" ("conversation_id" TEXT NOT NULL, "revision_id" TEXT NOT NULL, "kind" TEXT NOT NULL CHECK("kind" IS NOT ''), "payload" TEXT NOT NULL, "created_at" INTEGER NOT NULL, "updated_at" INTEGER NOT NULL, PRIMARY KEY ("revision_id", "kind"), FOREIGN KEY (revision_id) REFERENCES message_rows (id) ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED, CHECK (updated_at >= created_at));
CREATE TABLE "provider_group_rows" ("id" TEXT NOT NULL, "sort_order" INTEGER NOT NULL CHECK("sort_order" >= 0), "payload" TEXT NOT NULL, "updated_at" INTEGER NOT NULL, PRIMARY KEY ("id"));
CREATE TABLE "provider_rows" ("provider_key" TEXT NOT NULL, "sort_order" INTEGER NOT NULL CHECK("sort_order" >= 0), "payload" TEXT NOT NULL, "updated_at" INTEGER NOT NULL, PRIMARY KEY ("provider_key"));
CREATE TABLE "quick_phrase_rows" ("id" TEXT NOT NULL, "sort_order" INTEGER NOT NULL CHECK("sort_order" >= 0), "payload" TEXT NOT NULL, "updated_at" INTEGER NOT NULL, PRIMARY KEY ("id"));
CREATE TABLE "search_service_rows" ("id" TEXT NOT NULL, "sort_order" INTEGER NOT NULL CHECK("sort_order" >= 0), "payload" TEXT NOT NULL, "updated_at" INTEGER NOT NULL, PRIMARY KEY ("id"));
CREATE TABLE "tombstone_rows" ("scope" TEXT NOT NULL CHECK("scope" IS NOT ''), "entity_id" TEXT NOT NULL CHECK("entity_id" IS NOT ''), "deleted_at" INTEGER NOT NULL, "payload" TEXT NOT NULL DEFAULT '{}', PRIMARY KEY ("scope", "entity_id"));
CREATE TABLE "tts_service_rows" ("id" TEXT NOT NULL, "sort_order" INTEGER NOT NULL CHECK("sort_order" >= 0), "payload" TEXT NOT NULL, "updated_at" INTEGER NOT NULL, PRIMARY KEY ("id"));
CREATE TABLE "usage_day_rows" ("local_day" INTEGER NOT NULL, "provider_id" TEXT NOT NULL, "model_id" TEXT NOT NULL, "purpose" TEXT NOT NULL, "assistant_id" TEXT NOT NULL, "currency" TEXT NOT NULL, "requests" INTEGER NOT NULL DEFAULT 0, "estimated_requests" INTEGER NOT NULL DEFAULT 0, "input_tokens" INTEGER NOT NULL DEFAULT 0, "output_tokens" INTEGER NOT NULL DEFAULT 0, "cache_read_tokens" INTEGER NOT NULL DEFAULT 0, "cache_write_tokens" INTEGER NOT NULL DEFAULT 0, "reasoning_tokens" INTEGER NOT NULL DEFAULT 0, "cost_micros" INTEGER NOT NULL DEFAULT 0, "speed_tokens" INTEGER NOT NULL DEFAULT 0, "speed_ms" INTEGER NOT NULL DEFAULT 0, "image_count" INTEGER NOT NULL DEFAULT 0, "video_count" INTEGER NOT NULL DEFAULT 0, "video_seconds" REAL NOT NULL DEFAULT 0.0, PRIMARY KEY(local_day, provider_id, model_id, purpose, assistant_id, currency));
CREATE TABLE "usage_event_rows" ("id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT, "timestamp" INTEGER NOT NULL, "local_day" INTEGER NOT NULL, "purpose" TEXT NOT NULL, "provider_id" TEXT NOT NULL, "model_id" TEXT NOT NULL, "assistant_id" TEXT NOT NULL DEFAULT '', "conversation_id" TEXT NULL, "message_id" TEXT NULL, "input_tokens" INTEGER NOT NULL DEFAULT 0, "output_tokens" INTEGER NOT NULL DEFAULT 0, "cache_read_tokens" INTEGER NOT NULL DEFAULT 0, "cache_write_tokens" INTEGER NOT NULL DEFAULT 0, "reasoning_tokens" INTEGER NOT NULL DEFAULT 0, "estimated" INTEGER NOT NULL DEFAULT 0 CHECK (estimated IN (0, 1)), "status" TEXT NOT NULL DEFAULT 'ok', "duration_ms" INTEGER NULL, "ttft_ms" INTEGER NULL, "cost_micros" INTEGER NULL, "currency" TEXT NULL, "source" TEXT NOT NULL DEFAULT 'live', "media_request_id" TEXT NULL, "media_usage_json" TEXT NULL);
CREATE TABLE "user_profile_field_rows" ("id" TEXT NOT NULL, "sort_order" INTEGER NOT NULL CHECK("sort_order" >= 0), "payload" TEXT NOT NULL, "updated_at" INTEGER NOT NULL, PRIMARY KEY ("id"));
CREATE TABLE "world_book_rows" ("id" TEXT NOT NULL, "sort_order" INTEGER NOT NULL CHECK("sort_order" >= 0), "payload" TEXT NOT NULL, "updated_at" INTEGER NOT NULL, PRIMARY KEY ("id"));
CREATE INDEX idx_assistant_memories_assistant ON assistant_memory_rows (assistant_id, id);
CREATE INDEX idx_conversations_assistant ON conversation_rows (assistant_id);
CREATE INDEX idx_conversations_updated_at ON conversation_rows (updated_at DESC, id ASC);
CREATE INDEX idx_extension_entities_kind_order ON extension_entity_rows (kind, sort_order);
CREATE INDEX idx_generation_batches_created ON generation_batch_rows (created_at);
CREATE INDEX idx_generation_batches_status ON generation_batch_rows (status);
CREATE INDEX idx_generation_batches_topic_created ON generation_batch_rows (topic_id, created_at);
CREATE UNIQUE INDEX idx_generation_items_batch_ordinal ON generation_item_rows (batch_id, ordinal);
CREATE INDEX idx_generation_items_favorite ON generation_item_rows (favorite);
CREATE INDEX idx_generation_items_mode_created ON generation_item_rows (mode, created_at);
CREATE UNIQUE INDEX idx_generation_runs_active_target ON generation_run_rows (conversation_id, target_revision_id) WHERE state IN ('preparing', 'requesting', 'streaming', 'waiting_tool');
CREATE INDEX idx_generation_runs_state_updated ON generation_run_rows (state, updated_at, id);
CREATE INDEX idx_generation_topics_updated ON generation_topic_rows (updated_at);
CREATE INDEX idx_memory_entries_dedupe ON memory_entry_rows (scope, assistant_id, type, content_normalized);
CREATE INDEX idx_memory_entries_recent ON memory_entry_rows (status, type, entry_updated_at, id);
CREATE INDEX idx_memory_entries_visible ON memory_entry_rows (status, type, scope, assistant_id);
CREATE INDEX idx_message_assets_asset ON message_asset_rows (asset_id, revision_id);
CREATE INDEX idx_message_parts_revision_ordinal ON message_part_rows (conversation_id, revision_id, ordinal);
CREATE INDEX idx_message_prompts_conversation_snapshot ON message_prompt_rows (conversation_id, carries_memory_snapshot);
CREATE INDEX idx_message_rows_streaming ON message_rows (id) WHERE is_streaming = 1;
CREATE INDEX idx_messages_conversation_order ON message_rows (conversation_id, message_order, id);
CREATE INDEX idx_messages_conversation_timestamp ON message_rows (conversation_id, timestamp, id);
CREATE INDEX idx_messages_group ON message_rows (conversation_id, group_id, version, id);
CREATE INDEX idx_messages_timestamp ON message_rows (timestamp);
CREATE INDEX idx_provider_artifacts_revision_kind ON provider_artifact_rows (conversation_id, revision_id, kind);
CREATE INDEX idx_timeline_generation_target ON generation_run_rows (target_revision_id);
CREATE INDEX idx_usage_events_day ON usage_event_rows (local_day);
CREATE UNIQUE INDEX idx_usage_media_request ON usage_event_rows (media_request_id);
CREATE TRIGGER context_operation_delete
AFTER DELETE ON extension_entity_rows WHEN OLD.kind='conversationContext'
BEGIN
  UPDATE context_operation_state SET revision=lower(hex(randomblob(16))),
    metadata=COALESCE((SELECT json_group_array(json_object(
  'id',json_extract(j.value,'$.id'),
  'kind',json_extract(j.value,'$.kind'),
  'anchor',json_extract(j.value,'$.anchor'),
  'appliedAfter',json_extract(j.value,'$.appliedAfter'),
  'groups',json_extract(j.value,'$.groups'),
  'dependencies',json_extract(j.value,'$.dependencies'),
  'createdAt',json_extract(j.value,'$.createdAt'),
  'revoked',json(CASE WHEN json_extract(j.value,'$.revoked') THEN 'true' ELSE 'false' END)
)) FROM extension_entity_rows e, json_each(e.payload) j
WHERE e.kind='conversationContext' AND e.id=context_operation_state.conversation_id), '[]')

  WHERE conversation_id IN (OLD.id);
END;
CREATE TRIGGER context_operation_insert
AFTER INSERT ON extension_entity_rows WHEN NEW.kind='conversationContext'
BEGIN
  UPDATE context_operation_state SET revision=lower(hex(randomblob(16))),
    metadata=COALESCE((SELECT json_group_array(json_object(
  'id',json_extract(j.value,'$.id'),
  'kind',json_extract(j.value,'$.kind'),
  'anchor',json_extract(j.value,'$.anchor'),
  'appliedAfter',json_extract(j.value,'$.appliedAfter'),
  'groups',json_extract(j.value,'$.groups'),
  'dependencies',json_extract(j.value,'$.dependencies'),
  'createdAt',json_extract(j.value,'$.createdAt'),
  'revoked',json(CASE WHEN json_extract(j.value,'$.revoked') THEN 'true' ELSE 'false' END)
)) FROM extension_entity_rows e, json_each(e.payload) j
WHERE e.kind='conversationContext' AND e.id=context_operation_state.conversation_id), '[]')

  WHERE conversation_id IN (NEW.id);
END;
CREATE TRIGGER context_operation_update
AFTER UPDATE ON extension_entity_rows WHEN (OLD.kind='conversationContext' OR NEW.kind='conversationContext') AND (OLD.payload IS NOT NEW.payload OR OLD.id IS NOT NEW.id OR OLD.kind IS NOT NEW.kind)
BEGIN
  UPDATE context_operation_state SET revision=lower(hex(randomblob(16))),
    metadata=COALESCE((SELECT json_group_array(json_object(
  'id',json_extract(j.value,'$.id'),
  'kind',json_extract(j.value,'$.kind'),
  'anchor',json_extract(j.value,'$.anchor'),
  'appliedAfter',json_extract(j.value,'$.appliedAfter'),
  'groups',json_extract(j.value,'$.groups'),
  'dependencies',json_extract(j.value,'$.dependencies'),
  'createdAt',json_extract(j.value,'$.createdAt'),
  'revoked',json(CASE WHEN json_extract(j.value,'$.revoked') THEN 'true' ELSE 'false' END)
)) FROM extension_entity_rows e, json_each(e.payload) j
WHERE e.kind='conversationContext' AND e.id=context_operation_state.conversation_id), '[]')

  WHERE conversation_id IN (OLD.id,NEW.id);
END;
CREATE TRIGGER gen_ui_state_search_delete AFTER DELETE ON gen_ui_surface_state_rows BEGIN DELETE FROM gen_ui_surface_search WHERE "rowid" = old."rowid";END;
CREATE TRIGGER gen_ui_state_search_insert AFTER INSERT ON gen_ui_surface_state_rows BEGIN INSERT INTO gen_ui_surface_search ("rowid", search_text) VALUES (new."rowid", new.search_text);END;
CREATE TRIGGER gen_ui_state_search_update AFTER UPDATE OF search_text ON gen_ui_surface_state_rows WHEN old.search_text != new.search_text BEGIN DELETE FROM gen_ui_surface_search WHERE "rowid" = old."rowid";INSERT INTO gen_ui_surface_search ("rowid", search_text) VALUES (new."rowid", new.search_text);END;
