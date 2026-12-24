import type { ThreadSearchResponse, ThreadSearchResult } from "@hoox/protocol";
import {
  ATTACHMENT_FACT_MARKER,
  LEGACY_ATTACHMENT_FACT_MARKER,
} from "@hoox/protocol/attachment-facts";
import { FILE_REFERENCES_END_MARKER, FILE_REFERENCES_MARKER } from "@hoox/protocol/file-references";
import { foldSearchText, splitThreadSearchTerms } from "@hoox/protocol/thread-search-terms";
import { mapPersistenceError, PersistenceError } from "./errors.js";
import type { TeamCollaborationPort, TenantScope } from "./ports.js";
import { type Pool, withTenantTransaction } from "./postgres.js";

const searchBudgetMs = 3_000;

interface SearchRow {
  readonly id: string;
  readonly kind: "personal" | "team";
  readonly display_name: string | null;
  readonly title: string;
  readonly title_hit: boolean;
  readonly sort_time: string;
  readonly has_active_run: boolean;
  readonly run_id: string | null;
  readonly sequence: string | null;
  readonly receipt_id: string | null;
  readonly excerpt: string | null;
  readonly excerpt_position: number | null;
  readonly excerpt_length: number | null;
}

// 返回最后一个标记前的字符数。未找到标记时返回 NULL，供调用处直接保留输入正文。
function beforeLastMarker(text: string, marker: string): string {
  return `CASE WHEN strpos(${text} COLLATE "C",${marker})>0
    THEN length(${text}) - length(${marker}) - strpos(reverse(${text}) COLLATE "C",reverse(${marker})) + 1 END`;
}

// 排序先使用窄的 Thread 行，再按该顺序探测本人消息。命中足够时 LIMIT 可以停止探测。
// 语句文本只随词数变化；词本身一律走参数，用 strpos 做字面匹配。
function buildSearchSql(termCount: number): string {
  const terms = Array.from({ length: termCount }, (_, i) => ({
    value: `$${8 + i}::text`,
    title: `title_p${i + 1}`,
  }));
  const each = (part: (term: (typeof terms)[number]) => string, separator: string) =>
    terms.map(part).join(separator);
  const find = (text: string, value: string) =>
    `strpos(lower(${text} COLLATE "C"),lower(${value} COLLATE "C"))`;
  // 每个词都须出现在标题或这条消息里，且消息至少含一个词。
  const matches = (text: string) =>
    `${each((t) => `(t.${t.title}>0 OR ${find(text, t.value)}>0)`, " AND ")}
          AND (${each((t) => `${find(text, t.value)}>0`, " OR ")})`;
  return `
WITH space AS (
  SELECT t.id, t.kind, t.display_name
    FROM tenants t JOIN memberships m ON m.tenant_id=t.id AND m.user_id=$2 AND m.status='active'
   WHERE t.id=$1 AND ((t.kind='personal' AND t.owner_user_id=$2) OR
      (t.kind='team' AND t.team_dissolved_at IS NULL AND (SELECT teams FROM public_user_app_features)))
), ordered_threads AS MATERIALIZED (
  SELECT t.id,t.title,t.updated_at,hit.*,(${each((t) => `hit.${t.title}>0`, " AND ")}) AS title_hit
    FROM threads t JOIN space s ON s.id=t.tenant_id
    CROSS JOIN LATERAL (SELECT ${each((t) => `${find("t.title", t.value)} AS ${t.title}`, ",")}) hit
   WHERE t.tenant_id=$1 AND t.status='active' AND NOT t.is_playground AND NOT t.is_evaluation
   ORDER BY title_hit DESC,t.updated_at DESC,t.id COLLATE "C"
), ranked AS (
  SELECT t.*,m.run_id,m.sequence,m.receipt_id,m.source_body,m.body,m.position AS message_position,m.hit_length
    FROM ordered_threads t
    LEFT JOIN LATERAL (
      WITH messages AS (
        SELECT r.id AS run_id, NULL::bigint AS sequence, NULL::text AS receipt_id,
               i.created_at AS occurred_at,i.input_text AS source_body
          FROM runs r JOIN run_execution_inputs i ON i.tenant_id=r.tenant_id AND i.run_id=r.id
          LEFT JOIN run_skill_snapshots author ON author.tenant_id=r.tenant_id AND author.run_id=r.id
         WHERE r.tenant_id=$1 AND r.thread_id=t.id AND r.origin IN ('normal','api')
           AND (author.user_id=$2 OR (author.user_id IS NULL AND r.origin='normal' AND (SELECT kind FROM space)='personal'))
           AND NOT EXISTS (SELECT 1 FROM scheduled_task_occurrences o WHERE o.tenant_id=$1 AND o.run_id=r.id)
        UNION ALL
        SELECT r.id,i.applied_context_sequence,i.receipt_id,i.created_at,i.input_text
          FROM thread_input_receipts i
          JOIN LATERAL (
            SELECT id,origin FROM runs WHERE tenant_id=i.tenant_id AND thread_id=i.thread_id
              AND id=COALESCE(i.queued_run_id,i.target_run_id) LIMIT 1
          ) r ON true
          LEFT JOIN LATERAL (
            SELECT user_id FROM run_skill_snapshots WHERE tenant_id=i.tenant_id
              AND run_id=COALESCE(i.fallback_run_id,i.queued_run_id) LIMIT 1
          ) author ON true
         WHERE i.tenant_id=$1 AND i.thread_id=t.id AND i.state IN ('pending','consumed')
           AND r.origin IN ('normal','api')
           AND COALESCE(i.steer_author_user_id,author.user_id,
               (SELECT CASE WHEN kind='personal' AND r.origin='normal' THEN $2 END FROM space))=$2
           AND NOT EXISTS (SELECT 1 FROM scheduled_task_occurrences o WHERE o.tenant_id=$1 AND o.run_id=r.id)
      ), candidate_messages AS MATERIALIZED (
        SELECT * FROM messages WHERE ${matches("source_body")}
      ), without_attachments AS (
        SELECT *,COALESCE(left(source_body,GREATEST(${beforeLastMarker("source_body", "$4")},
                                               ${beforeLastMarker("source_body", "$5")})),source_body) AS text
          FROM candidate_messages
      ), message_positions AS (
        SELECT run_id,sequence,receipt_id,occurred_at,source_body,visible.body,
               first.position,first.hit_length
          FROM without_attachments m
          CROSS JOIN LATERAL (SELECT CASE WHEN right(m.text,length($7))=$7
            THEN COALESCE(left(m.text,${beforeLastMarker("m.text", "$6")}),m.text) ELSE m.text END AS body) visible
          -- 摘录以正文里最靠前的命中词为中心；同一位置取较长的词。
          LEFT JOIN LATERAL (
            SELECT found.position,found.hit_length
              FROM (VALUES ${each((t) => `(${find("visible.body", t.value)},length(${t.value}))`, ",")})
                AS found(position,hit_length)
             WHERE found.position>0 ORDER BY found.position,found.hit_length DESC LIMIT 1
          ) first ON true
         WHERE ${matches("visible.body")}
      )
      SELECT * FROM message_positions
       ORDER BY occurred_at DESC,sequence DESC NULLS LAST,run_id DESC,receipt_id DESC NULLS LAST LIMIT 1
    ) m ON true
   WHERE t.title_hit OR m.run_id IS NOT NULL
   ORDER BY t.title_hit DESC,t.updated_at DESC,t.id COLLATE "C"
   LIMIT $3
)
SELECT r.id,s.kind,s.display_name,r.title,r.title_hit,
       to_char(r.updated_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS sort_time,
       EXISTS (SELECT 1 FROM runs active WHERE active.tenant_id=$1 AND active.thread_id=r.id
         AND active.origin IN ('normal','api') AND active.status IN ('queued','running')) AS has_active_run,
       r.run_id,COALESCE(r.sequence,ctx.sequence) AS sequence,r.receipt_id,
       CASE WHEN r.message_position>46 THEN '…' ELSE '' END ||
         substr(r.body,GREATEST(1,r.message_position-45),
           LEAST(45,r.message_position-1)+r.hit_length+55) ||
         CASE WHEN length(r.body)>=r.message_position+r.hit_length+55 THEN '…' ELSE '' END AS excerpt,
       LEAST(45,r.message_position-1)+(r.message_position>46)::integer AS excerpt_position,
       r.hit_length AS excerpt_length
  FROM ranked r CROSS JOIN space s
  LEFT JOIN LATERAL (
    SELECT c.sequence FROM thread_context_entries c
     WHERE r.sequence IS NULL AND c.tenant_id=$1 AND c.thread_id=r.id AND c.run_id=r.run_id
       AND c.kind='user_message' AND c.entry_id=c.attempt_id||'/user-message'
       AND c.body_inline->>'text'=r.source_body
     ORDER BY c.sequence LIMIT 1
  ) ctx ON true
 ORDER BY r.title_hit DESC,r.updated_at DESC,r.id COLLATE "C"`;
}

interface Highlight {
  start: number;
  end: number;
}

function highlightAt(text: string, position: number, length: number): Highlight {
  const points = [...text];
  const start = points.slice(0, position).join("").length;
  return { start, end: start + points.slice(position, position + length).join("").length };
}

/** 各词在 [from, to) 内的首处位置，重叠或相接的区间合并。 */
function findHighlights(
  text: string,
  terms: readonly string[],
  from = 0,
  to = text.length,
): Highlight[] {
  const haystack = foldSearchText(text.slice(0, to));
  const found = terms
    .map((term) => {
      const start = haystack.indexOf(foldSearchText(term), from);
      return { start, end: start + term.length };
    })
    .filter((range) => range.start >= 0)
    .sort((a, b) => a.start - b.start);
  const merged: Highlight[] = [];
  for (const range of found) {
    const last = merged.at(-1);
    if (last !== undefined && range.start <= last.end) last.end = Math.max(last.end, range.end);
    else merged.push(range);
  }
  return merged;
}

function toResult(tenantId: string, row: SearchRow, terms: readonly string[]): ThreadSearchResult {
  if (row.kind === "team" && row.display_name === null) {
    throw new PersistenceError("UNEXPECTED", "搜索结果缺少团队名称");
  }
  const multiple = terms.length > 1;
  const titleHighlights = findHighlights(row.title, terms);
  const [titleHighlight] = titleHighlights;
  let message: ThreadSearchResult["message"];
  if (
    row.run_id !== null &&
    row.excerpt !== null &&
    row.excerpt_position !== null &&
    row.excerpt_length !== null
  ) {
    const excerpt = row.excerpt;
    const center = highlightAt(excerpt, row.excerpt_position, row.excerpt_length);
    // 从中心词起查找，避开前缀省略号；中心词之前没有别的命中。
    const highlights = multiple
      ? findHighlights(
          excerpt,
          terms,
          center.start,
          excerpt.endsWith("…") ? excerpt.length - 1 : excerpt.length,
        )
      : [];
    message = {
      excerpt,
      highlight: highlights[0] ?? center,
      ...(highlights.length === 0 ? {} : { highlights }),
      anchor: {
        runId: row.run_id,
        ...(row.sequence === null ? {} : { sequence: Number(row.sequence) }),
        ...(row.receipt_id === null ? {} : { receiptId: row.receipt_id }),
      },
    };
  }
  return {
    threadId: row.id,
    space:
      row.display_name === null
        ? { kind: "personal" }
        : { kind: "team", teamId: tenantId, displayName: row.display_name },
    title: row.title,
    ...(titleHighlight === undefined ? {} : { titleHighlight }),
    ...(multiple && titleHighlight !== undefined ? { titleHighlights } : {}),
    updatedAt: new Date(row.sort_time).toISOString(),
    hasActiveRun: row.has_active_run,
    ...(message === undefined ? {} : { message }),
  };
}

// 文本查询仅持有 Runtime 连接。团队目录只提供候选空间，每次读正文前都复核当前授权。
export class PgThreadSearchRepository {
  constructor(
    private readonly pool: Pool,
    private readonly teams?: Pick<TeamCollaborationPort, "listForUser">,
  ) {}

  async search(scope: TenantScope, q: string, limit: number): Promise<ThreadSearchResponse> {
    const deadline = performance.now() + searchBudgetMs;
    const terms = splitThreadSearchTerms(q);
    if (terms.length === 0) return { items: [], hasMore: false };
    const searchSql = buildSearchSql(terms.length);
    try {
      const teams = await this.teams?.listForUser({ scope });
      const matches: { tenantId: string; row: SearchRow }[] = [];
      const tenants = new Set([scope.tenantId, ...(teams ?? []).map((team) => team.id)]);
      for (const tenantId of tenants) {
        const remaining = Math.floor(deadline - performance.now());
        if (remaining < 1) throw new PersistenceError("UNAVAILABLE", "搜索对话超时");
        const found = await withTenantTransaction(
          this.pool,
          { tenantId, userId: scope.userId },
          async (client) => {
            await client.query("SELECT set_config('statement_timeout',$1,true)", [
              String(remaining),
            ]);
            return client.query<SearchRow>(searchSql, [
              tenantId,
              scope.userId,
              limit + 1,
              ATTACHMENT_FACT_MARKER,
              LEGACY_ATTACHMENT_FACT_MARKER,
              FILE_REFERENCES_MARKER,
              FILE_REFERENCES_END_MARKER,
              ...terms,
            ]);
          },
          { readOnly: true, deadlineMs: remaining },
        );
        for (const row of found.rows) matches.push({ tenantId, row });
      }
      matches.sort((a, b) => {
        const titleOrder = Number(b.row.title_hit) - Number(a.row.title_hit);
        if (titleOrder !== 0) return titleOrder;
        if (a.row.sort_time !== b.row.sort_time) return a.row.sort_time > b.row.sort_time ? -1 : 1;
        if (a.row.id !== b.row.id) return a.row.id < b.row.id ? -1 : 1;
        return a.tenantId === b.tenantId ? 0 : a.tenantId < b.tenantId ? -1 : 1;
      });
      return {
        items: matches.slice(0, limit).map(({ tenantId, row }) => toResult(tenantId, row, terms)),
        hasMore: matches.length > limit,
      };
    } catch (error) {
      throw mapPersistenceError(error, "搜索历史对话");
    }
  }
}
