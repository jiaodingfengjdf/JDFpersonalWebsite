import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { AgentNote, Memory } from '../../agent/types';
import {
  fetchMuseDashboard,
  postMuseAction,
  type MuseDashboardData,
  type MuseSoul,
} from '../../api/muse';
import {
  ActivityIcon,
  BookIcon,
  BrainIcon,
  CheckIcon,
  CopyIcon,
  DnaIcon,
  PlusIcon,
  RefreshIcon,
  SearchIcon,
  SparkIcon,
  ThumbDownIcon,
  ThumbUpIcon,
  TrashIcon,
  XIcon,
} from '../../ui/Icons';
import { formatRelativeTime } from '../../lib/format';
import { refreshCloudState, setMuseSoul, toast, useApp } from '../../state/store';
import './agent.scoped.css';

export interface AgentPanelProps {
  open: boolean;
  onClose(): void;
  memories: Memory[];
  notes: AgentNote[];
  onAddMemory(text: string, tags?: string[]): void;
  onDeleteMemory(id: string): void;
  onAddNote(input: { title?: string; text: string }): void;
  onDeleteNote(id: string): void;
}

type TabKey = 'memories' | 'notes' | 'muse';

const MEMORY_TAG_PRESETS = ['偏好', '工作', '项目', '习惯'];

function splitListText(raw: string): string[] {
  return raw
    .split(/[\n,，、;；]+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

export default function AgentPanel(props: AgentPanelProps): React.ReactElement | null {
  const { open, onClose, onAddMemory, onDeleteMemory, onAddNote, onDeleteNote } = props;
  const store = useApp();
  const isAdmin = store.isAdmin;
  const memories = store.memories.length > 0 ? store.memories : props.memories;
  const notes = store.notes.length > 0 ? store.notes : props.notes;
  const [rawTab, setTab] = useState<TabKey>('memories');
  const tab: TabKey = !isAdmin && rawTab === 'muse' ? 'memories' : rawTab;
  const [search, setSearch] = useState('');
  const [memoryDraft, setMemoryDraft] = useState('');
  const [selectedTag, setSelectedTag] = useState<string>('');
  const [noteTitle, setNoteTitle] = useState('');
  const [noteText, setNoteText] = useState('');
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const panelRef = useRef<HTMLElement | null>(null);

  // Muse 自进化面板状态（仅站长可见）
  const [museLoading, setMuseLoading] = useState(false);
  const [museData, setMuseData] = useState<MuseDashboardData | null>(null);
  const [reflectBusy, setReflectBusy] = useState(false);
  const [heartbeatBusy, setHeartbeatBusy] = useState(false);
  const [soulSaving, setSoulSaving] = useState(false);
  const [skillBusyId, setSkillBusyId] = useState<string | null>(null);

  // SOUL 表单草稿
  const [soulIdentity, setSoulIdentity] = useState('');
  const [soulQuietHours, setSoulQuietHours] = useState('23:00-07:30');
  const [soulBriefingHour, setSoulBriefingHour] = useState(8);
  const [soulFocusText, setSoulFocusText] = useState('');
  const [soulRiskPreference, setSoulRiskPreference] = useState('');
  const [soulPrinciplesText, setSoulPrinciplesText] = useState('');
  const [soulLearnedTraits, setSoulLearnedTraits] = useState<string[]>([]);

  const hydrateSoulDraft = useCallback((soul: MuseSoul) => {
    setSoulIdentity(soul.identity ?? '');
    setSoulQuietHours(soul.quietHours ?? '23:00-07:30');
    setSoulBriefingHour(
      typeof soul.briefingHour === 'number' && Number.isFinite(soul.briefingHour)
        ? soul.briefingHour
        : 8,
    );
    setSoulFocusText((soul.focusAreas ?? []).join('、'));
    setSoulRiskPreference(soul.riskPreference ?? '');
    setSoulPrinciplesText((soul.principles ?? []).join('\n'));
    setSoulLearnedTraits(Array.isArray(soul.learnedTraits) ? soul.learnedTraits : []);
  }, []);

  const loadMuse = useCallback(
    async (updateDraft = true) => {
      if (!isAdmin) return;
      setMuseLoading(true);
      try {
        const res = await fetchMuseDashboard();
        if (res) {
          setMuseData(res);
          setMuseSoul(res.soul);
          if (updateDraft) hydrateSoulDraft(res.soul);
        }
      } finally {
        setMuseLoading(false);
      }
    },
    [hydrateSoulDraft, isAdmin],
  );

  useEffect(() => {
    if (!open || !isAdmin) return;
    let cancelled = false;
    fetchMuseDashboard()
      .then((res) => {
        if (cancelled || !res) return;
        setMuseData(res);
        setMuseSoul(res.soul);
        hydrateSoulDraft(res.soul);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [open, isAdmin, hydrateSoulDraft]);

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  const filteredMemories = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return memories;
    return memories.filter(
      (m) =>
        m.text.toLowerCase().includes(q) ||
        (m.tags ?? []).some((tag) => tag.toLowerCase().includes(q)),
    );
  }, [memories, search]);

  const filteredNotes = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return notes;
    return notes.filter(
      (n) =>
        (n.title ?? '').toLowerCase().includes(q) || n.text.toLowerCase().includes(q),
    );
  }, [notes, search]);

  const copyItem = (id: string, content: string) => {
    void navigator.clipboard?.writeText(content).then(
      () => {
        setCopiedId(id);
        setTimeout(() => setCopiedId((prev) => (prev === id ? null : prev)), 1400);
      },
      () => {
        toast('复制失败', 'error');
      },
    );
  };

  const handleSaveSoul = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!isAdmin || soulSaving) return;
    setSoulSaving(true);
    try {
      const res = await postMuseAction<{ ok: boolean; soul: MuseSoul }>({
        action: 'update_soul',
        soul: {
          identity: soulIdentity.trim(),
          quietHours: soulQuietHours.trim(),
          briefingHour: Number(soulBriefingHour),
          focusAreas: splitListText(soulFocusText),
          riskPreference: soulRiskPreference.trim(),
          principles: soulPrinciplesText
            .split('\n')
            .map((line) => line.trim())
            .filter(Boolean),
          learnedTraits: soulLearnedTraits,
        },
      });
      if (res.soul) {
        setMuseSoul(res.soul);
        hydrateSoulDraft(res.soul);
        setMuseData((prev) => (prev ? { ...prev, soul: res.soul } : prev));
      }
      toast('Muse SOUL 人格内核已保存', 'success');
    } catch (err) {
      toast(err instanceof Error ? err.message : '保存失败', 'error');
    } finally {
      setSoulSaving(false);
    }
  };

  const handleReflectNow = async () => {
    if (!isAdmin || reflectBusy) return;
    setReflectBusy(true);
    try {
      const res = await postMuseAction<{
        ok: boolean;
        processed: number;
        lessonsAdded: number;
        candidateSkillsAdded: number;
        soulUpdated: boolean;
      }>({ action: 'reflect_now' });
      if (res.processed === 0) {
        toast('暂无待反思的新对话轨迹（零 Token 消耗）', 'info');
      } else {
        toast(
          `反思完成：复盘 ${res.processed} 条轨迹 · 提炼 ${res.lessonsAdded} 条经验 · 新增 ${res.candidateSkillsAdded} 个候选技能`,
          'success',
        );
      }
      await Promise.all([loadMuse(true), refreshCloudState()]);
    } catch (err) {
      toast(err instanceof Error ? err.message : '执行反思失败', 'error');
    } finally {
      setReflectBusy(false);
    }
  };

  const handleHeartbeatNow = async () => {
    if (!isAdmin || heartbeatBusy) return;
    setHeartbeatBusy(true);
    try {
      const res = await postMuseAction<{
        ok: boolean;
        title?: string;
        notified?: boolean;
      }>({ action: 'heartbeat_now' });
      toast(
        res.notified
          ? `巡检简报已生成并推送至飞书/通知渠道`
          : `巡检简报已生成（未检测到已启用的外发通知渠道）`,
        res.notified ? 'success' : 'info',
      );
      await loadMuse(false);
    } catch (err) {
      toast(err instanceof Error ? err.message : '生成巡检简报失败', 'error');
    } finally {
      setHeartbeatBusy(false);
    }
  };

  const handleCandidateSkillDecision = async (
    skillId: string,
    decision: 'approve_skill' | 'reject_skill',
  ) => {
    if (!isAdmin || skillBusyId) return;
    setSkillBusyId(skillId);
    try {
      await postMuseAction({ action: decision, id: skillId });
      toast(
        decision === 'approve_skill' ? '候选技能已转正启用' : '已淘汰该候选技能',
        'success',
      );
      await Promise.all([loadMuse(false), refreshCloudState()]);
    } catch (err) {
      toast(err instanceof Error ? err.message : '操作失败', 'error');
    } finally {
      setSkillBusyId(null);
    }
  };

  const handleResolveApproval = async (id: string, decision: 'approved' | 'rejected') => {
    if (!isAdmin) return;
    try {
      await postMuseAction({ action: 'resolve_approval', id, decision });
      toast(decision === 'approved' ? '已批准操作' : '已驳回操作', 'success');
      await loadMuse(false);
    } catch (err) {
      toast(err instanceof Error ? err.message : '审批操作失败', 'error');
    }
  };

  if (!open) return null;

  const candidateCount = museData?.candidateSkills.length ?? 0;
  const pendingApprovals = (museData?.approvals ?? []).filter((a) => a.status === 'pending');

  return (
    <div className="agent-root" role="presentation">
      <div className="agent-backdrop" onClick={onClose} />
      <section className="agent-sheet" ref={panelRef} role="dialog" aria-label="个人 Agent">
        <header className="agent-head">
          <div className="agent-head-main">
            <span className="agent-title-mark">
              <BrainIcon size={16} />
            </span>
            <div className="agent-title">
              <span>个人 Agent</span>
              <span className="agent-sub">
                长期记忆 {memories.length} · 随手笔记 {notes.length}
                {isAdmin && museData ? ` · SOUL v${museData.soul.version ?? 1}` : ''}
              </span>
            </div>
          </div>
          <button type="button" className="agent-icon-btn" onClick={onClose} aria-label="关闭">
            <XIcon size={16} />
          </button>
        </header>

        <div className="agent-tabs" role="tablist">
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'memories'}
            className={`agent-tab${tab === 'memories' ? ' is-on' : ''}`}
            onClick={() => setTab('memories')}
          >
            <BrainIcon size={14} />
            <span>记忆</span>
            <span className="agent-tab-count">{memories.length}</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'notes'}
            className={`agent-tab${tab === 'notes' ? ' is-on' : ''}`}
            onClick={() => setTab('notes')}
          >
            <BookIcon size={14} />
            <span>笔记</span>
            <span className="agent-tab-count">{notes.length}</span>
          </button>
          {isAdmin ? (
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'muse'}
              className={`agent-tab${tab === 'muse' ? ' is-on' : ''}`}
              onClick={() => setTab('muse')}
            >
              <DnaIcon size={14} />
              <span>Muse 进化</span>
              {candidateCount > 0 ? (
                <span className="agent-tab-count">{candidateCount}</span>
              ) : null}
            </button>
          ) : null}
        </div>

        <div className="agent-body">
          {tab !== 'muse' ? (
            <div className="agent-search">
              <SearchIcon size={14} />
              <input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder={tab === 'memories' ? '筛选记忆或标签…' : '搜索笔记标题或正文…'}
                aria-label={tab === 'memories' ? '筛选记忆' : '搜索笔记'}
              />
              {search ? (
                <button
                  type="button"
                  className="agent-search-clear"
                  onClick={() => setSearch('')}
                  aria-label="清空搜索"
                >
                  <XIcon size={13} />
                </button>
              ) : null}
            </div>
          ) : null}

          {tab === 'memories' ? (
            <>
              <form
                noValidate
                className="agent-add-card"
                onSubmit={(event) => {
                  event.preventDefault();
                  const text = memoryDraft.trim();
                  if (!text) return;
                  onAddMemory(text, selectedTag ? [selectedTag] : []);
                  setMemoryDraft('');
                  setSelectedTag('');
                }}
              >
                <div className="agent-add">
                  <input
                    className="agent-input"
                    value={memoryDraft}
                    onChange={(event) => setMemoryDraft(event.target.value)}
                    placeholder="记一条关于我的事实，例如：回复先给结论"
                    aria-label="新增记忆"
                  />
                  <button type="submit" className="agent-btn" disabled={!memoryDraft.trim()}>
                    <PlusIcon size={15} /> 记住
                  </button>
                </div>
                <div className="agent-tag-picks" role="group" aria-label="快捷标签">
                  {MEMORY_TAG_PRESETS.map((tag) => {
                    const active = selectedTag === tag;
                    return (
                      <button
                        key={tag}
                        type="button"
                        className={`agent-tag-pick${active ? ' is-on' : ''}`}
                        aria-pressed={active}
                        onClick={() => setSelectedTag(active ? '' : tag)}
                      >
                        #{tag}
                      </button>
                    );
                  })}
                </div>
              </form>

              {filteredMemories.length === 0 ? (
                <div className="agent-empty-box">
                  <BrainIcon size={22} />
                  <p className="agent-empty">
                    {search.trim()
                      ? '没有匹配的记忆条目'
                      : '还没有长期记忆。对话中说「记住：…」或直接上方添加。'}
                  </p>
                </div>
              ) : (
                <ul className="agent-list">
                  {filteredMemories.map((memory) => (
                    <li key={memory.id} className="agent-task">
                      <span className="agent-task-main">
                        <span className="agent-task-title">{memory.text}</span>
                        <span className="agent-task-meta">
                          {memory.tags && memory.tags.length > 0
                            ? memory.tags.map((tag) => (
                                <span key={tag} className="agent-repeat">
                                  #{tag}
                                </span>
                              ))
                            : null}
                          {memory.updatedAt ? (
                            <span className="agent-item-time">
                              {formatRelativeTime(memory.updatedAt, 'zh')}
                            </span>
                          ) : null}
                        </span>
                      </span>
                      <div className="agent-item-actions">
                        <button
                          type="button"
                          className="agent-copy"
                          aria-label="复制记忆"
                          onClick={() => copyItem(memory.id, memory.text)}
                        >
                          {copiedId === memory.id ? <CheckIcon size={14} /> : <CopyIcon size={14} />}
                        </button>
                        <button
                          type="button"
                          className="agent-del"
                          aria-label="删除记忆"
                          onClick={() => onDeleteMemory(memory.id)}
                        >
                          <TrashIcon size={15} />
                        </button>
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </>
          ) : tab === 'notes' ? (
            <>
              <form
                noValidate
                className="agent-add agent-add-note"
                onSubmit={(event) => {
                  event.preventDefault();
                  const text = noteText.trim();
                  if (!text) return;
                  onAddNote(noteTitle.trim() ? { title: noteTitle.trim(), text } : { text });
                  setNoteTitle('');
                  setNoteText('');
                }}
              >
                <input
                  className="agent-input"
                  value={noteTitle}
                  onChange={(event) => setNoteTitle(event.target.value)}
                  placeholder="笔记标题（可选）"
                  aria-label="笔记标题"
                />
                <textarea
                  className="agent-input agent-textarea resize-none"
                  rows={3}
                  value={noteText}
                  onChange={(event) => setNoteText(event.target.value)}
                  placeholder="随手记下灵感、参考资料或待整理要点…"
                  aria-label="笔记正文"
                />
                <button type="submit" className="agent-btn" disabled={!noteText.trim()}>
                  <PlusIcon size={15} /> 保存笔记
                </button>
              </form>

              {filteredNotes.length === 0 ? (
                <div className="agent-empty-box">
                  <BookIcon size={22} />
                  <p className="agent-empty">
                    {search.trim() ? '没有匹配的笔记' : '还没有随手笔记，随时记录你的灵感片段。'}
                  </p>
                </div>
              ) : (
                <ul className="agent-list">
                  {filteredNotes.map((note) => (
                    <li key={note.id} className="agent-task">
                      <span className="agent-task-main">
                        <span className="agent-task-title">{note.title || '未命名笔记'}</span>
                        <span className="agent-task-note">{note.text}</span>
                        {note.updatedAt ? (
                          <span className="agent-item-time">
                            {formatRelativeTime(note.updatedAt, 'zh')}
                          </span>
                        ) : null}
                      </span>
                      <div className="agent-item-actions">
                        <button
                          type="button"
                          className="agent-copy"
                          aria-label="复制笔记"
                          onClick={() =>
                            copyItem(
                              note.id,
                              note.title ? `${note.title}\n${note.text}` : note.text,
                            )
                          }
                        >
                          {copiedId === note.id ? <CheckIcon size={14} /> : <CopyIcon size={14} />}
                        </button>
                        <button
                          type="button"
                          className="agent-del"
                          aria-label="删除笔记"
                          onClick={() => onDeleteNote(note.id)}
                        >
                          <TrashIcon size={15} />
                        </button>
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </>
          ) : (
            <div className="muse-panel">
              {/* 顶部实操按钮栏 */}
              <div className="muse-action-bar">
                <button
                  type="button"
                  className="agent-btn muse-action-btn"
                  disabled={reflectBusy || museLoading}
                  onClick={() => void handleReflectNow()}
                >
                  <SparkIcon size={15} />
                  <span>{reflectBusy ? '正在复盘进化…' : '立即反思进化'}</span>
                </button>
                <button
                  type="button"
                  className="agent-btn ghost muse-action-btn"
                  disabled={heartbeatBusy || museLoading}
                  onClick={() => void handleHeartbeatNow()}
                >
                  <ActivityIcon size={15} />
                  <span>
                    {heartbeatBusy ? '正在合成推送…' : '立即生成巡检简报推飞书'}
                  </span>
                </button>
                <button
                  type="button"
                  className="agent-icon-btn"
                  title="刷新 Muse 状态"
                  aria-label="刷新 Muse 状态"
                  disabled={museLoading}
                  onClick={() => void loadMuse(true)}
                >
                  <RefreshIcon size={15} />
                </button>
              </div>

              {/* SOUL 动态身份内核 */}
              <form className="muse-card" onSubmit={(e) => void handleSaveSoul(e)}>
                <div className="muse-card-head">
                  <div className="muse-card-title">
                    <BrainIcon size={15} />
                    <span>SOUL 动态人格内核</span>
                    {museData?.soul.version ? (
                      <span className="muse-pill">v{museData.soul.version}</span>
                    ) : null}
                  </div>
                  <button
                    type="submit"
                    className="muse-mini-btn primary"
                    disabled={soulSaving || museLoading}
                  >
                    {soulSaving ? '保存中…' : '保存 SOUL'}
                  </button>
                </div>

                <label className="muse-field">
                  <span className="muse-label">核心身份定位</span>
                  <textarea
                    className="agent-textarea muse-textarea-sm"
                    rows={2}
                    value={soulIdentity}
                    onChange={(e) => setSoulIdentity(e.target.value)}
                    placeholder="定义 Muse 作为私人秘书与投研搭档的核心定位…"
                  />
                </label>

                <div className="muse-grid-2">
                  <label className="muse-field">
                    <span className="muse-label">免打扰时段（东八区）</span>
                    <input
                      className="agent-input muse-input-sm"
                      value={soulQuietHours}
                      onChange={(e) => setSoulQuietHours(e.target.value)}
                      placeholder="23:00-07:30"
                    />
                  </label>
                  <label className="muse-field">
                    <span className="muse-label">每日早报时间（整点）</span>
                    <input
                      type="number"
                      min={0}
                      max={23}
                      className="agent-input muse-input-sm"
                      value={soulBriefingHour}
                      onChange={(e) => setSoulBriefingHour(Number(e.target.value))}
                    />
                  </label>
                </div>

                <label className="muse-field">
                  <span className="muse-label">重点关注领域（顿号或逗号分隔）</span>
                  <input
                    className="agent-input muse-input-sm"
                    value={soulFocusText}
                    onChange={(e) => setSoulFocusText(e.target.value)}
                    placeholder="全站运维、月度预算纪律、持仓复盘、关键待办"
                  />
                </label>

                <label className="muse-field">
                  <span className="muse-label">风险与决策偏好</span>
                  <input
                    className="agent-input muse-input-sm"
                    value={soulRiskPreference}
                    onChange={(e) => setSoulRiskPreference(e.target.value)}
                    placeholder="稳健偏进取，严控预算超支与回撤"
                  />
                </label>

                <label className="muse-field">
                  <span className="muse-label">核心行事原则（每行一条）</span>
                  <textarea
                    className="agent-textarea muse-textarea-sm"
                    rows={2}
                    value={soulPrinciplesText}
                    onChange={(e) => setSoulPrinciplesText(e.target.value)}
                  />
                </label>

                <div className="muse-field">
                  <span className="muse-label">
                    AI 自动习得习惯 (`learnedTraits` · {soulLearnedTraits.length}/15)
                  </span>
                  {soulLearnedTraits.length === 0 ? (
                    <div className="muse-muted-hint">
                      尚未沉淀自动特征。对话与凌晨反思后会自动在此提炼你的稳定偏好。
                    </div>
                  ) : (
                    <div className="muse-traits">
                      {soulLearnedTraits.map((trait) => (
                        <span key={trait} className="muse-trait-chip">
                          <span>{trait}</span>
                          <button
                            type="button"
                            aria-label={`移除特征：${trait}`}
                            onClick={() =>
                              setSoulLearnedTraits((prev) => prev.filter((t) => t !== trait))
                            }
                          >
                            <XIcon size={11} />
                          </button>
                        </span>
                      ))}
                    </div>
                  )}
                </div>
              </form>

              {/* 待审批外链操作（若有） */}
              {pendingApprovals.length > 0 ? (
                <div className="muse-card">
                  <div className="muse-card-head">
                    <div className="muse-card-title">
                      <span>Sentinel 待审批操作</span>
                      <span className="muse-pill warn">{pendingApprovals.length}</span>
                    </div>
                  </div>
                  <ul className="agent-list">
                    {pendingApprovals.map((appr) => (
                      <li key={appr.id} className="muse-skill-item">
                        <div className="muse-skill-main">
                          <div className="muse-skill-name">{appr.title}</div>
                          <div className="muse-skill-sub">{appr.summary}</div>
                        </div>
                        <div className="muse-skill-actions">
                          <button
                            type="button"
                            className="muse-mini-btn primary"
                            onClick={() => void handleResolveApproval(appr.id, 'approved')}
                          >
                            批准
                          </button>
                          <button
                            type="button"
                            className="muse-mini-btn danger"
                            onClick={() => void handleResolveApproval(appr.id, 'rejected')}
                          >
                            驳回
                          </button>
                        </div>
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}

              {/* 待审批候选技能 (Candidate Skills) */}
              <div className="muse-card">
                <div className="muse-card-head">
                  <div className="muse-card-title">
                    <DnaIcon size={15} />
                    <span>待审批候选技能 (🧬 Candidate Skills)</span>
                    <span className="muse-pill">{candidateCount}</span>
                  </div>
                </div>
                {candidateCount === 0 ? (
                  <p className="muse-muted-hint">
                    暂无待审批候选技能。Muse 在反思高频多步工具链时会自动合成声明式技能草稿，经你审批后才会启用。
                  </p>
                ) : (
                  <ul className="agent-list">
                    {museData?.candidateSkills.map((skill) => (
                      <li key={skill.id} className="muse-skill-item">
                        <div className="muse-skill-main">
                          <div className="muse-skill-name">
                            <span>{skill.emoji || '🧬'}</span>
                            <span>{skill.name}</span>
                          </div>
                          {skill.when ? (
                            <div className="muse-skill-sub">触发时机：{skill.when}</div>
                          ) : null}
                          {skill.steps ? (
                            <div className="muse-skill-steps">{skill.steps}</div>
                          ) : null}
                        </div>
                        <div className="muse-skill-actions">
                          <button
                            type="button"
                            className="muse-mini-btn primary"
                            disabled={skillBusyId === skill.id}
                            onClick={() =>
                              void handleCandidateSkillDecision(skill.id, 'approve_skill')
                            }
                          >
                            启用转正
                          </button>
                          <button
                            type="button"
                            className="muse-mini-btn danger"
                            disabled={skillBusyId === skill.id}
                            onClick={() =>
                              void handleCandidateSkillDecision(skill.id, 'reject_skill')
                            }
                          >
                            淘汰
                          </button>
                        </div>
                      </li>
                    ))}
                  </ul>
                )}
              </div>

              {/* 反思策略经验 (Strategic Lessons) */}
              <div className="muse-card">
                <div className="muse-card-head">
                  <div className="muse-card-title">
                    <SparkIcon size={15} />
                    <span>反思策略经验 (Strategic Lessons)</span>
                    <span className="muse-pill">
                      {museData?.strategicMemories.length ?? 0}
                    </span>
                  </div>
                </div>
                {!museData || museData.strategicMemories.length === 0 ? (
                  <p className="muse-muted-hint">
                    暂无策略经验条目。对助手回答点「需改进」或执行「立即反思进化」后，归因经验将自动沉淀于此。
                  </p>
                ) : (
                  <ul className="agent-list">
                    {museData.strategicMemories.map((lesson) => (
                      <li key={lesson.id} className="agent-task">
                        <span className="agent-task-main">
                          <span className="agent-task-title">{lesson.text}</span>
                          <span className="agent-task-meta">
                            {(lesson.tags ?? []).map((t) => (
                              <span key={t} className="agent-repeat">
                                #{t}
                              </span>
                            ))}
                            {lesson.updatedAt ? (
                              <span className="agent-item-time">
                                {formatRelativeTime(lesson.updatedAt, 'zh')}
                              </span>
                            ) : null}
                          </span>
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>

              {/* 最近对话轨迹 (Recent Trajectories) */}
              <div className="muse-card">
                <div className="muse-card-head">
                  <div className="muse-card-title">
                    <ActivityIcon size={15} />
                    <span>最近执行轨迹</span>
                    <span className="muse-pill">{museData?.trajectories.length ?? 0}</span>
                  </div>
                </div>
                {!museData || museData.trajectories.length === 0 ? (
                  <p className="muse-muted-hint">暂无记录轨迹，完成一轮对话后将自动采集。</p>
                ) : (
                  <ul className="agent-list">
                    {museData.trajectories.slice(0, 10).map((traj) => (
                      <li key={traj.id} className="muse-traj-item">
                        <div className="muse-traj-top">
                          <span className="muse-traj-prompt">{traj.userPrompt}</span>
                          <span className="muse-traj-badges">
                            {traj.feedback === 1 ? (
                              <span className="muse-feedback-tag up" title="有帮助">
                                <ThumbUpIcon size={11} /> 有帮助
                              </span>
                            ) : traj.feedback === -1 ? (
                              <span className="muse-feedback-tag down" title="需改进">
                                <ThumbDownIcon size={11} /> 需改进
                              </span>
                            ) : null}
                            <span
                              className={`muse-pill ${traj.reflected ? 'done' : 'pending'}`}
                            >
                              {traj.reflected ? '已反思' : '待反思'}
                            </span>
                          </span>
                        </div>
                        {traj.tools.length > 0 ? (
                          <div className="muse-traj-tools">
                            {traj.tools.map((tool) => (
                              <span key={tool} className="muse-tool-chip">
                                {tool}
                              </span>
                            ))}
                          </div>
                        ) : null}
                        {traj.lesson ? (
                          <div className="muse-traj-lesson">经验：{traj.lesson}</div>
                        ) : null}
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </div>
          )}

          <p className="agent-hintline">
            <CheckIcon size={12} />{' '}
            {tab === 'muse'
              ? 'Muse 内核支持 L1 零 Token 省流巡检与凌晨自动反思，候选技能需经站长审批后方可生效。'
              : '记忆与笔记支持跨端云同步，对话时自动注入个人上下文。'}
          </p>
        </div>
      </section>
    </div>
  );
}
