/**
 * Muse 自进化智能体前端 API 客户端与 SOUL 提示词构造器。
 * 统一经 `/api/assistant/proxy/muse` 与服务端 Muse 内核通信。
 */
import type { Memory } from '../agent/types';
import type { Skill } from '../agent/skills';

export interface MuseSoul {
  identity: string;
  principles: string[];
  focusAreas: string[];
  quietHours: string;
  briefingHour: number;
  riskPreference: string;
  learnedTraits: string[];
  version?: number;
  updatedAt?: number;
}

export interface MuseTrajectoryItem {
  id: string;
  conversationId: string;
  userPrompt: string;
  tools: string[];
  assistantExcerpt: string;
  feedback: -1 | 0 | 1;
  reflected: boolean;
  lesson: string;
  createdAt: number;
}

export interface MuseApprovalItem {
  id: string;
  tool: string;
  title: string;
  summary: string;
  args: Record<string, unknown>;
  status: 'pending' | 'approved' | 'rejected' | 'expired';
  expiresAt: number;
  createdAt: number;
  resolvedAt: number | null;
}

export interface MuseDashboardData {
  soul: MuseSoul;
  trajectories: MuseTrajectoryItem[];
  candidateSkills: Skill[];
  strategicMemories: Memory[];
  approvals: MuseApprovalItem[];
}

export function formatClientSoulPrompt(soul?: MuseSoul | null): string {
  if (!soul) return '';
  const lines: string[] = ['## Muse 动态身份内核 (SOUL)'];
  if (soul.identity?.trim()) {
    lines.push(soul.identity.trim());
  }
  if (Array.isArray(soul.principles) && soul.principles.length > 0) {
    lines.push('### 核心行事原则');
    for (const item of soul.principles) {
      if (item?.trim()) lines.push(`- ${item.trim()}`);
    }
  }
  if (Array.isArray(soul.focusAreas) && soul.focusAreas.length > 0) {
    lines.push(`- 重点关注领域：${soul.focusAreas.join('、')}`);
  }
  if (soul.riskPreference?.trim()) {
    lines.push(`- 决策与风险偏好：${soul.riskPreference.trim()}`);
  }
  if (soul.quietHours?.trim()) {
    const bh =
      typeof soul.briefingHour === 'number'
        ? `，每日早报时间 ${String(soul.briefingHour).padStart(2, '0')}:00`
        : '';
    lines.push(`- 作息边界：免打扰时段 ${soul.quietHours.trim()}${bh}`);
  }
  if (Array.isArray(soul.learnedTraits) && soul.learnedTraits.length > 0) {
    lines.push('### 已习得的站长习惯与偏好');
    for (const trait of soul.learnedTraits) {
      if (trait?.trim()) lines.push(`- ${trait.trim()}`);
    }
  }
  return lines.length > 1 ? lines.join('\n') : '';
}

export async function fetchMuseDashboard(): Promise<MuseDashboardData | null> {
  if (typeof fetch !== 'function') return null;
  try {
    const res = await fetch('/api/assistant/proxy/muse', {
      method: 'GET',
      credentials: 'same-origin',
      cache: 'no-store',
    });
    if (!res.ok) return null;
    const data = (await res.json()) as Partial<MuseDashboardData>;
    if (!data || !data.soul) return null;
    return {
      soul: data.soul,
      trajectories: Array.isArray(data.trajectories) ? data.trajectories : [],
      candidateSkills: Array.isArray(data.candidateSkills) ? data.candidateSkills : [],
      strategicMemories: Array.isArray(data.strategicMemories) ? data.strategicMemories : [],
      approvals: Array.isArray(data.approvals) ? data.approvals : [],
    };
  } catch {
    return null;
  }
}

export async function postMuseAction<T = Record<string, unknown>>(
  body: Record<string, unknown>,
): Promise<T> {
  const res = await fetch('/api/assistant/proxy/muse', {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const json = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) {
    const errObj =
      json.error && typeof json.error === 'object'
        ? (json.error as { message?: string })
        : null;
    throw new Error(errObj?.message || `Muse 请求失败 (HTTP ${res.status})`);
  }
  return json as T;
}

export async function reportMuseTrajectory(input: {
  id?: string;
  conversationId: string;
  userPrompt: string;
  tools: string[];
  assistantExcerpt: string;
}): Promise<void> {
  if (typeof fetch !== 'function') return;
  try {
    await postMuseAction({
      action: 'record_trajectory',
      ...input,
    });
  } catch {
    /* 异步轨迹上报静默降级，不打断站长对话 */
  }
}

export async function sendMuseFeedback(input: {
  id: string;
  conversationId?: string;
  feedback: -1 | 0 | 1;
}): Promise<boolean> {
  if (typeof fetch !== 'function') return false;
  try {
    await postMuseAction({
      action: 'feedback',
      id: input.id,
      conversationId: input.conversationId ?? '',
      feedback: input.feedback,
    });
    return true;
  } catch {
    return false;
  }
}
