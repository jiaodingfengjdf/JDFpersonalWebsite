/** 助手回答的各种内容块渲染：思考、联网工具调用、全站二次确认卡、正文。 */
import { useEffect, useMemo, useState } from 'react';
import type {
  AssistantBlock,
  Citation,
  ServerToolUseBlock,
  TextBlock,
  ThinkingBlock,
  ToolUseBlock,
  WebFetchToolResultBlock,
  WebFetchPage,
  WebSearchResultItem,
  WebSearchToolResultBlock,
} from '../../api/types';
import type { ToolExecutionData, ToolProposal } from '../../agent/types';
import Markdown, { citationMarker } from '../../ui/markdown';
import { hostOf, textWithCitationMarkers } from '../../lib/message';
import type { WritePreviewData } from '../../agent/tools';
import {
  confirmPendingDraft,
  discardPendingDraft,
  resolveToolProposal,
  toast,
} from '../../state/store';
import {
  BookIcon,
  BrainIcon,
  CheckIcon,
  ChevronDownIcon,
  GlobeIcon,
  LinkIcon,
  SearchIcon,
  ShieldIcon,
  SparkIcon,
  XIcon,
} from '../../ui/Icons';

const KIND_LABEL: Record<string, string> = {
  search: '联网搜索',
  deep_search: '深度思考搜索',
  read_link: '阅读链接',
  image_search: '图片搜索',
  deep_image_search: '图片搜索',
};

const FETCH_ERROR: Record<string, string> = {
  url_not_accessible: '无法读取该链接',
  url_not_allowed: '不允许读取该链接（或未通过内容安全审核）',
  unavailable: '网页读取失败或调用未完成',
};

/** 客户端工具 → 界面上的一句话标签 */
const CLIENT_TOOL_LABEL: Record<string, { label: string; summaryKey?: string }> = {
  remember: { label: '记住这条', summaryKey: 'text' },
  search_memory: { label: '查询记忆', summaryKey: 'query' },
  forget_memory: { label: '忘记一条记忆' },
  add_task: { label: '新建任务', summaryKey: 'title' },
  list_tasks: { label: '查看任务' },
  complete_task: { label: '完成任务' },
  update_task: { label: '更新任务' },
  add_note: { label: '保存笔记', summaryKey: 'title' },
  list_notes: { label: '查找笔记', summaryKey: 'query' },
  generate_image: { label: '生成图片', summaryKey: 'prompt' },
  web_search: { label: '联网搜索', summaryKey: 'query' },
  read_page: { label: '阅读网页', summaryKey: 'url' },
  get_time: { label: '查看时间' },
  site_query: { label: '查询站点数据', summaryKey: 'resource' },
  site_overview: { label: '全站仪表盘总览' },
  site_search: { label: '全站内容检索', summaryKey: 'query' },
  ledger_query: { label: '查询个人账本', summaryKey: 'month' },
  market_query: { label: '查询投研行情', summaryKey: 'symbol' },
  life_tracker_query: { label: '读取全站模块', summaryKey: 'domain' },
  ledger_add_transaction: { label: '记一笔账', summaryKey: 'note' },
  moment_publish: { label: '发布说说动态', summaryKey: 'content' },
  post_save_draft: { label: '保存博客草稿', summaryKey: 'title' },
  bookmark_add: { label: '新增收藏条目', summaryKey: 'title' },
  life_tracker_update: { label: '更新书影音游', summaryKey: 'title' },
  send_feishu_notification: { label: '发送飞书通知', summaryKey: 'title' },
  list_ledger_options: { label: '查看账本账户与分类' },
  prepare_ledger_transaction: { label: '准备记账', summaryKey: 'merchant' },
  confirm_ledger_transaction: { label: '确认记账' },
  prepare_chatter: { label: '准备碎碎念', summaryKey: 'content' },
  confirm_chatter: { label: '确认发碎碎念' },
  prepare_collection: { label: '准备收藏', summaryKey: 'title' },
  confirm_collection: { label: '确认加收藏' },
  prepare_post_draft: { label: '准备文章草稿', summaryKey: 'title' },
  confirm_post_draft: { label: '确认存草稿' },
  discard_draft: { label: '取消写入' },
};

function clientToolSummary(block: ToolUseBlock): string {
  if (block.name === 'ledger_add_transaction') {
    const amt = block.input.amount;
    const cat = typeof block.input.category === 'string' ? block.input.category.trim() : '';
    const note = typeof block.input.note === 'string' ? block.input.note.trim() : '';
    const prefix = typeof amt === 'number' || typeof amt === 'string' ? `¥${amt}` : '';
    return [prefix, cat, note].filter(Boolean).join(' · ').slice(0, 80);
  }
  if (block.name === 'site_search' && typeof block.input.postSlug === 'string' && block.input.postSlug.trim()) {
    return `正文：${block.input.postSlug.trim()}`.slice(0, 80);
  }
  const spec = CLIENT_TOOL_LABEL[block.name];
  const value = spec?.summaryKey ? block.input[spec.summaryKey] : undefined;
  if (typeof value === 'string' && value.trim()) return value.trim().slice(0, 80);
  const first = Object.values(block.input).find((v) => typeof v === 'string' && v.trim());
  return typeof first === 'string' ? first.slice(0, 80) : '';
}

function extractExecutionData(raw: unknown): ToolExecutionData | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  const prop = obj.proposal;
  let proposal: ToolProposal | undefined;
  if (prop && typeof prop === 'object' && !Array.isArray(prop)) {
    const p = prop as Record<string, unknown>;
    if (typeof p.proposalToken === 'string' && p.proposalToken) {
      proposal = {
        proposalToken: p.proposalToken,
        tool: typeof p.tool === 'string' ? p.tool : '',
        title: typeof p.title === 'string' ? p.title : '待确认写入操作',
        summary: typeof p.summary === 'string' ? p.summary : '',
        fields: Array.isArray(p.fields)
          ? p.fields
              .filter(
                (f): f is { label: string; value: string } =>
                  Boolean(f) &&
                  typeof f === 'object' &&
                  typeof (f as { label?: unknown }).label === 'string' &&
                  typeof (f as { value?: unknown }).value === 'string',
              )
          : [],
      };
    }
  }
  return {
    status:
      obj.status === 'confirmed' ||
      obj.status === 'cancelled' ||
      obj.status === 'pending_confirm' ||
      obj.status === 'error' ||
      obj.status === 'executed'
        ? obj.status
        : proposal
          ? 'pending_confirm'
          : undefined,
    proposal,
    confirmedMessage:
      typeof obj.confirmedMessage === 'string' ? obj.confirmedMessage : undefined,
    confirmedAt: typeof obj.confirmedAt === 'number' ? obj.confirmedAt : undefined,
    errorMessage: typeof obj.errorMessage === 'string' ? obj.errorMessage : undefined,
  };
}

const SEARCH_ERROR: Record<string, string> = {
  unavailable: '搜索服务暂时不可用',
  max_uses_exceeded: '搜索次数超出上限',
  too_many_requests: '搜索过于频繁',
  query_too_long: '搜索词过长',
  invalid_input: '搜索词无效',
};

function fmtTime(value?: string | null): string {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(
    date.getDate(),
  ).padStart(2, '0')}`;
}

/* ------------------------------------------------------------------ */
/* 思考                                                               */
/* ------------------------------------------------------------------ */

export function ThinkingView({
  block,
  streaming,
}: {
  block: ThinkingBlock;
  streaming: boolean;
}) {
  const [open, setOpen] = useState(streaming);
  const [seconds, setSeconds] = useState(0);

  useEffect(() => {
    const frame = requestAnimationFrame(() => setOpen(streaming));
    const started = Date.now();
    const timer = streaming ? setInterval(() => setSeconds(Math.round((Date.now() - started) / 1000)), 1000) : undefined;
    return () => {
      cancelAnimationFrame(frame);
      clearInterval(timer);
    };
  }, [streaming]);

  const text = block.thinking.trim();
  const empty = text.length === 0;

  return (
    <div className={`thinking ${open ? 'is-open' : ''} ${streaming ? 'is-streaming' : ''}`}>
      <button
        type="button"
        className="thinking-head"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
      >
        <span className="thinking-ico">
          <BrainIcon size={15} />
        </span>
        <span className="thinking-label">
          {streaming && empty ? '正在深度思考…' : streaming ? `深度思考中 ${seconds}s` : '已深度思考'}
        </span>
        {!streaming && !empty ? (
          <span className="thinking-meta">{text.length} 字</span>
        ) : null}
        {streaming ? <span className="thinking-dots" aria-hidden /> : null}
        <span className="thinking-toggle-hint">{open ? '收起' : '展开'}</span>
        <ChevronDownIcon size={16} className="thinking-chev" />
      </button>
      {open ? (
        <div className="thinking-body">
          {empty ? <span className="thinking-ghost">模型正在多步推理…</span> : text}
        </div>
      ) : null}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* 搜索结果                                                           */
/* ------------------------------------------------------------------ */

function SiteBadge({ name, icon }: { name?: string | null; icon?: string | null }) {
  const [broken, setBroken] = useState(false);
  if (icon && !broken) {
    return (
      // eslint-disable-next-line @next/next/no-img-element -- 任意外部搜索站点图标无法走 next/image 域名白名单
      <img
        className="site-badge"
        src={icon}
        alt=""
        loading="lazy"
        referrerPolicy="no-referrer"
        onError={() => setBroken(true)}
      />
    );
  }
  return <span className="site-badge site-badge-fallback">{(name ?? hostOf(icon ?? '')).slice(0, 1) || '·'}</span>;
}

function SearchResultList({ items }: { items: WebSearchResultItem[] }) {
  const images = items.filter((item) => item.image_url);
  if (images.length > 0) {
    return (
      <div className="image-grid">
        {images.map((item, i) => (
          <a
            key={`${item.url}-${i}`}
            className="image-cell"
            href={item.url}
            target="_blank"
            rel="noopener noreferrer"
          >
            {/* eslint-disable-next-line @next/next/no-img-element -- 外部搜索图片域名不固定 */}
            <img src={item.image_url ?? ''} alt={item.title ?? ''} loading="lazy" referrerPolicy="no-referrer" />
            {item.site_name ? <span className="image-site">{item.site_name}</span> : null}
          </a>
        ))}
      </div>
    );
  }

  return (
    <div className="results">
      {items.map((item, i) => (
        <a
          key={`${item.url}-${i}`}
          className="result"
          href={item.url}
          target="_blank"
          rel="noopener noreferrer"
        >
          <div className="result-top">
            <SiteBadge name={item.site_name} icon={item.site_icon} />
            <span className="result-site">{item.site_name ?? hostOf(item.url)}</span>
            {item.page_age ? <span className="result-age">{fmtTime(item.page_age)}</span> : null}
          </div>
          <div className="result-title">{item.title ?? item.url}</div>
          {item.snippet ? <div className="result-snippet">{item.snippet}</div> : null}
        </a>
      ))}
    </div>
  );
}

function errorText(list: WebSearchToolResultBlock['content']): string | null {
  const first = list[0];
  if (first && first.type === 'web_search_tool_result_error') {
    return SEARCH_ERROR[first.error_code] ?? `搜索失败（${first.error_code}）`;
  }
  return null;
}

/* ------------------------------------------------------------------ */
/* 工具调用卡片                                                        */
/* ------------------------------------------------------------------ */

export function ToolCallCard({
  call,
  searchResult,
  fetchResult,
}: {
  call: ServerToolUseBlock;
  searchResult?: WebSearchToolResultBlock;
  fetchResult?: WebFetchToolResultBlock;
}) {
  const kind = call.kind ?? (call.name === 'deepseek_read_url' ? 'read_link' : 'search');
  const [open, setOpen] = useState(true);
  const inp = call.input as { action?: string; queries?: string[]; url?: string; pattern?: string };
  const queries = inp.queries ?? [];
  const url = inp.url;
  const pattern = inp.pattern;
  const isSearch = inp.action === 'search';

  const page: WebFetchPage | null =
    fetchResult && fetchResult.content.type === 'web_fetch_result' ? fetchResult.content : null;
  const fetchError =
    fetchResult && fetchResult.content.type === 'web_fetch_tool_result_error'
      ? FETCH_ERROR[fetchResult.content.error_code] ?? `读取失败（${fetchResult.content.error_code}）`
      : null;
  const searchError = searchResult ? errorText(searchResult.content) : null;
  const results = searchResult
    ? (searchResult.content.filter((c) => c.type === 'web_search_result') as WebSearchResultItem[])
    : [];

  const Icon = isSearch ? (kind.startsWith('deep') ? BrainIcon : SearchIcon) : pattern ? SearchIcon : call.name === 'deepseek_read_url' ? LinkIcon : BookIcon;

  return (
    <div className={`tool-card tool-${kind}${open ? ' is-open' : ''}${searchError || fetchError ? ' is-error' : ''}`}>
      <button
        type="button"
        className="tool-head"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
      >
        <span className="tool-ico">
          <Icon size={15} />
        </span>
        <span className="tool-name">
          {pattern
            ? '页内查找'
            : isSearch
              ? KIND_LABEL[kind] ?? '联网搜索'
              : kind === 'read_link'
                ? '阅读网页'
                : '打开网页'}
        </span>
        <span className="tool-meta">
          {isSearch && queries.length > 0
            ? `${queries.length} 组关键词`
            : isSearch
              ? '图片搜索'
              : url
                ? hostOf(url)
                : ''}
        </span>
        {searchError || fetchError ? (
          <span className="tool-error">失败</span>
        ) : results.length > 0 ? (
          <span className="tool-ok">{results.length} 条结果</span>
        ) : page ? (
          <span className="tool-ok">已读取</span>
        ) : null}
        <ChevronDownIcon size={15} className="tool-chev" />
      </button>

      {open ? (
        <div className="tool-body">
          {queries.length > 0 ? (
            <div className="chips">
              {queries.map((q, i) => (
                <span key={`${q}-${i}`} className="chip chip-query">
                  {q}
                </span>
              ))}
            </div>
          ) : null}

          {pattern ? (
            <div className="chips">
              <span className="chip">查找：{pattern}</span>
              <span className="chip">{url ? hostOf(url) : ''}</span>
            </div>
          ) : null}

          {page ? (
            <a className="page-card" href={page.url} target="_blank" rel="noopener noreferrer">
              <BookIcon size={16} className="page-ico" />
              <span className="page-main">
                <span className="page-title">{page.content.title ?? page.url}</span>
                <span className="page-meta">
                  {hostOf(page.url)}
                  {page.published_at ? ` · ${fmtTime(page.published_at)}` : ''}
                </span>
              </span>
            </a>
          ) : null}

          {fetchError ? <div className="tool-note tool-note-error">{fetchError}</div> : null}
          {searchError ? <div className="tool-note tool-note-error">{searchError}</div> : null}

          {results.length > 0 ? <SearchResultList items={results} /> : null}
          {!searchError && results.length === 0 && isSearch && !fetchError ? (
            <div className="tool-note">没有找到相关结果</div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* 待确认写入卡片（账单可下拉修改预览卡 + 服务端签名确认卡）              */
/* ------------------------------------------------------------------ */

/**
 * prepare_* 工具返回的确认卡：展示待写入内容，下拉框可改账户/分类/状态，
 * 点「确认写入」才会真正写库；点「取消」则丢弃草稿、没有任何副作用。
 * 确认/取消都直接走 store，不经过模型。
 */
function WritePreviewCard({ preview }: { preview: WritePreviewData }) {
  const [overrides, setOverrides] = useState<Record<string, string>>({});
  const [status, setStatus] = useState<'idle' | 'confirming' | 'confirmed' | 'cancelled'>('idle');
  const [error, setError] = useState('');

  const valueOf = (key: string, fallback: string): string => overrides[key] ?? fallback;

  const onConfirm = async (): Promise<void> => {
    setStatus('confirming');
    setError('');
    const changed: Record<string, unknown> = {};
    for (const field of preview.fields) {
      const value = valueOf(field.key, field.value);
      if (value !== field.value) changed[field.key] = value;
    }
    const result = await confirmPendingDraft(preview.draftId, preview.confirmTool, changed);
    if (result.ok) {
      setStatus('confirmed');
    } else {
      setStatus('idle');
      setError(result.message);
    }
  };

  const onCancel = (): void => {
    discardPendingDraft(preview.draftId);
    setStatus('cancelled');
  };

  if (status === 'confirmed') {
    return <div className="write-preview-done">✓ 已确认写入，结果见下方新消息。</div>;
  }
  if (status === 'cancelled') {
    return <div className="write-preview-done">已取消，没有改动任何数据。</div>;
  }

  return (
    <div className="write-preview">
      <div className="write-preview-title">{preview.title} · 待确认</div>
      <div className="write-preview-rows">
        {preview.fields.map((field) => (
          <label key={field.key} className="write-preview-row">
            <span className="write-preview-label">{field.label}</span>
            {field.options ? (
              <select
                className="write-preview-select"
                value={valueOf(field.key, field.value)}
                disabled={status === 'confirming'}
                onChange={(event) =>
                  setOverrides((prev) => ({ ...prev, [field.key]: event.target.value }))
                }
              >
                {field.options.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </select>
            ) : (
              <span className="write-preview-value">{field.value}</span>
            )}
          </label>
        ))}
      </div>
      <p className="write-preview-hint">核对无误后点「确认写入」才会真正写库；改了下拉框再点确认，会按改后的值写入。</p>
      {error ? <div className="write-preview-error">{error}</div> : null}
      <div className="write-preview-actions">
        <button
          type="button"
          className="write-preview-confirm"
          disabled={status === 'confirming'}
          onClick={() => void onConfirm()}
        >
          {status === 'confirming' ? '写入中…' : '确认写入'}
        </button>
        <button
          type="button"
          className="write-preview-cancel"
          disabled={status === 'confirming'}
          onClick={onCancel}
        >
          取消
        </button>
      </div>
    </div>
  );
}

export function ClientToolCard({ block }: { block: ToolUseBlock }) {
  const execData = extractExecutionData(block.result?.data);
  const proposal = execData?.proposal;
  const [userOpen, setUserOpen] = useState<boolean | null>(null);
  const open = userOpen ?? Boolean(proposal);
  const [submitting, setSubmitting] = useState(false);
  const [localStatus, setLocalStatus] = useState<
    'pending_confirm' | 'confirmed' | 'cancelled' | 'error' | null
  >(null);
  const [localMessage, setLocalMessage] = useState<string>('');

  const label = CLIENT_TOOL_LABEL[block.name]?.label ?? block.name;
  const summary = proposal?.summary || clientToolSummary(block);
  const result = block.result;
  const failed = Boolean(result?.is_error);
  const preview = (result?.data as { writePreview?: WritePreviewData } | undefined)
    ?.writePreview;

  const effectiveStatus = localStatus ?? execData?.status ?? 'pending_confirm';
  const confirmedText = localMessage || execData?.confirmedMessage || '';
  const errorMessage = localMessage || execData?.errorMessage || '';

  const handleConfirm = async () => {
    if (!proposal || submitting || effectiveStatus === 'confirmed') return;
    setSubmitting(true);
    try {
      const response = await fetch('/api/assistant/proxy/tools', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          mode: 'confirm',
          proposalToken: proposal.proposalToken,
        }),
      });
      let payload: Record<string, unknown> | null = null;
      try {
        payload = (await response.json()) as Record<string, unknown>;
      } catch {
        payload = null;
      }

      if (!response.ok || payload?.ok === false) {
        const errText =
          (typeof payload?.content === 'string' && payload.content) ||
          (payload?.error as { message?: string } | undefined)?.message ||
          `确认失败（HTTP ${response.status}）`;
        setLocalStatus('error');
        setLocalMessage(errText);
        resolveToolProposal(block.id, { status: 'error', errorMessage: errText });
        toast(errText, 'error');
        return;
      }

      const msg =
        typeof payload?.content === 'string' && payload.content
          ? payload.content
          : `已成功执行：${proposal.title}`;
      setLocalStatus('confirmed');
      setLocalMessage(msg);
      resolveToolProposal(block.id, { status: 'confirmed', confirmedMessage: msg });
      toast('已确认写入全站数据库', 'success');
    } catch (err) {
      const msg = err instanceof Error ? err.message : '网络异常，请稍后重试';
      setLocalStatus('error');
      setLocalMessage(msg);
      toast(msg, 'error');
    } finally {
      setSubmitting(false);
    }
  };

  const handleCancel = () => {
    if (submitting || effectiveStatus === 'confirmed') return;
    setLocalStatus('cancelled');
    setLocalMessage('已取消本次写入操作，未对数据库产生任何改动。');
    resolveToolProposal(block.id, { status: 'cancelled' });
  };

  if (proposal) {
    const isConfirmed = effectiveStatus === 'confirmed';
    const isCancelled = effectiveStatus === 'cancelled';
    const isError = effectiveStatus === 'error';

    return (
      <div
        className={`tool-card tool-client tool-proposal-card${open ? ' is-open' : ''}${
          isConfirmed ? ' is-confirmed' : ''
        }${isCancelled ? ' is-cancelled' : ''}${isError ? ' is-error' : ''}`}
      >
        <button
          type="button"
          className="tool-head"
          onClick={() => setUserOpen(!open)}
          aria-expanded={open}
        >
          <span className={`tool-ico ${isConfirmed ? 'tool-ico-confirmed' : 'tool-ico-proposal'}`}>
            {isConfirmed ? <CheckIcon size={15} /> : <ShieldIcon size={15} />}
          </span>
          <span className="tool-name">{proposal.title || label}</span>
          <span className="tool-meta">{proposal.summary || summary}</span>
          {isConfirmed ? (
            <span className="tool-ok">已确认写入</span>
          ) : isCancelled ? (
            <span className="tool-pending">已取消</span>
          ) : isError ? (
            <span className="tool-error">未完成</span>
          ) : (
            <span className="tool-badge-warn">待确认写入</span>
          )}
          <ChevronDownIcon size={15} className="tool-chev" />
        </button>

        {open ? (
          <div className="tool-body proposal-body">
            <div className="proposal-sub">
              请核对以下写入参数，点击「确认执行」后才会真正写入全站数据库。
            </div>

            {proposal.fields.length > 0 ? (
              <div className="proposal-fields">
                {proposal.fields.map((field, idx) => (
                  <div key={`${field.label}-${idx}`} className="proposal-field-row">
                    <span className="proposal-field-label">{field.label}</span>
                    <span className="proposal-field-value">{field.value}</span>
                  </div>
                ))}
              </div>
            ) : null}

            {isConfirmed ? (
              <div className="proposal-banner proposal-banner-ok">
                <CheckIcon size={14} />
                <span>{confirmedText || '已成功写入全站数据库'}</span>
              </div>
            ) : isCancelled ? (
              <div className="proposal-banner proposal-banner-muted">
                <XIcon size={14} />
                <span>已取消本次写入操作，未对数据库产生任何改动。</span>
              </div>
            ) : (
              <>
                {isError && errorMessage ? (
                  <div className="proposal-banner proposal-banner-err">{errorMessage}</div>
                ) : null}
                <div className="proposal-actions">
                  <button
                    type="button"
                    className="proposal-btn proposal-btn-cancel"
                    onClick={handleCancel}
                    disabled={submitting}
                  >
                    取消
                  </button>
                  <button
                    type="button"
                    className="proposal-btn proposal-btn-confirm"
                    onClick={() => void handleConfirm()}
                    disabled={submitting}
                  >
                    <CheckIcon size={14} />
                    <span>{submitting ? '正在写入…' : '确认执行'}</span>
                  </button>
                </div>
              </>
            )}
          </div>
        ) : null}
      </div>
    );
  }

  return (
    <div className={`tool-card tool-client${open ? ' is-open' : ''}${failed ? ' is-error' : ''}`}>
      <button
        type="button"
        className="tool-head"
        onClick={() => setUserOpen(!open)}
        aria-expanded={open}
      >
        <span className="tool-ico tool-ico-client">
          <SparkIcon size={15} />
        </span>
        <span className="tool-name">{label}</span>
        <span className="tool-meta">{summary}</span>
        {failed ? (
          <span className="tool-error">失败</span>
        ) : result ? (
          <span className="tool-ok">已完成</span>
        ) : (
          <span className="tool-pending">执行中</span>
        )}
        <ChevronDownIcon size={15} className="tool-chev" />
      </button>
      {preview ? (
        <div className="tool-body">
          <WritePreviewCard preview={preview} />
        </div>
      ) : null}
      {open ? (
        <div className="tool-body">
          <pre className="tool-result">{result?.content ?? '执行中…'}</pre>
        </div>
      ) : null}
    </div>
  );
}

export function AssistantBlocks({
  blocks,
  citations,
  streaming,
}: {
  blocks: AssistantBlock[];
  citations: Citation[];
  streaming: boolean;
}) {
  // 把「调用 → 结果」配对，结果块不再单独渲染
  const consumed = useMemo(() => {
    const set = new Set<number>();
    blocks.forEach((block, i) => {
      if (block.type !== 'server_tool_use') return;
      blocks.forEach((other, j) => {
        if (j === i) return;
        if (
          (other.type === 'web_search_tool_result' || other.type === 'web_fetch_tool_result') &&
          other.tool_use_id === block.id
        ) {
          set.add(j);
        }
      });
    });
    return set;
  }, [blocks]);

  const resultByCall = useMemo(() => {
    const map = new Map<string, { search?: WebSearchToolResultBlock; fetch?: WebFetchToolResultBlock }>();
    for (const block of blocks) {
      if (block.type === 'web_search_tool_result') {
        map.set(block.tool_use_id, { ...map.get(block.tool_use_id), search: block });
      } else if (block.type === 'web_fetch_tool_result') {
        map.set(block.tool_use_id, { ...map.get(block.tool_use_id), fetch: block });
      }
    }
    return map;
  }, [blocks]);

  return (
    <div className="blocks">
      {blocks.map((block, index) => {
        if (consumed.has(index)) return null;

        if (block.type === 'thinking') {
          return <ThinkingView key={`t-${index}`} block={block} streaming={streaming} />;
        }

        if (block.type === 'server_tool_use') {
          const pair = resultByCall.get(block.id);
          return (
            <ToolCallCard
              key={`c-${block.id || index}`}
              call={block}
              searchResult={pair?.search}
              fetchResult={pair?.fetch}
            />
          );
        }

        if (block.type === 'tool_use') {
          return <ClientToolCard key={`tu-${block.id || index}`} block={block} />;
        }

        if (block.type === 'web_search_tool_result' || block.type === 'web_fetch_tool_result') {
          // 没有对应调用的孤儿结果块：当作独立卡片展示
          return (
            <div key={`r-${index}`} className="tool-card">
              <div className="tool-head static">
                <span className="tool-ico">
                  <GlobeIcon size={15} />
                </span>
                <span className="tool-name">
                  {block.type === 'web_search_tool_result' ? '搜索结果' : '网页内容'}
                </span>
              </div>
              {block.type === 'web_search_tool_result' ? (
                <div className="tool-body">
                  <SearchResultList
                    items={block.content.filter((c) => c.type === 'web_search_result') as WebSearchResultItem[]}
                  />
                </div>
              ) : null}
            </div>
          );
        }

        const textBlock = block as TextBlock;
        const marked = textWithCitationMarkers(textBlock.text, textBlock.citations, citations, citationMarker);
        return (
          <Markdown
            key={`x-${index}`}
            text={marked}
            citations={citations}
            streaming={streaming && index === blocks.length - 1}
          />
        );
      })}
    </div>
  );
}
