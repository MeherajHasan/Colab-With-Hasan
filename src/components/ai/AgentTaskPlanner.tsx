'use client';

import { useEffect, useRef, useState } from 'react';
import {
  Sparkles,
  Loader2,
  ChevronDown,
  ChevronRight,
  Trash2,
  Plus,
  Link2,
  Unlink2,
  Check,
  Users,
  RefreshCw,
  AlertCircle,
  Terminal,
  ArrowLeft,
  CalendarDays,
  X,
  ShieldOff,
} from 'lucide-react';
import { LumiAvatar } from '@/components/ai/LumiAvatar';
import { CollaboratorBadge, VoiceDictationBar, VoiceMicButton } from '@/components/ui';
import { useVoiceDictation } from '@/hooks/useVoiceDictation';
import { mergeDictatedText } from '@/lib/ai/transcribe-utils';
import { createTaskBatch } from '@/app/actions/tasks';
import { todayInDhaka, dateInputClass } from '@/components/tasks/DueDateBadge';
import type { AiPlanResponse, AiPlannedTask, AiProviderName, Profile } from '@/lib/types';

interface AgentTaskPlannerProps {
  projectId: string;
  members: Profile[];
  aiEnabled?: boolean;
  onClose: () => void;
  onCreated: () => void;
}

interface EditableSubtask {
  _key: string;
  title: string;
  description: string;
}

interface EditablePlannedTask {
  _key: string;
  title: string;
  description: string;
  assigneeIds: string[];
  is_sequential: boolean;
  due_date: string;
  subtasks: EditableSubtask[];
}

const EXAMPLE_PROMPTS = [
  'Plan paper rebuttal across team',
  'Set up sequential experiment -> analysis -> writing pipeline',
  'Prepare camera-ready manuscript polish and figure verification',
  'Coordinate literature review and baseline benchmark experiments',
] as const;

const PROVIDER_LABELS: Record<AiProviderName, string> = {
  gemini: 'Gemini',
  groq: 'Groq',
  openrouter: 'OpenRouter',
  deterministic: 'Local Planner',
};

function toEditableTasks(tasks: AiPlannedTask[], validMemberIds: Set<string>, fallbackId?: string): EditablePlannedTask[] {
  return tasks.map((t) => {
    const cleanedAssignees = (t.assigneeIds || []).filter((id) => validMemberIds.has(id));
    const assigneeIds =
      cleanedAssignees.length > 0 ? cleanedAssignees : fallbackId ? [fallbackId] : [];
    const dueDate =
      t.due_date && /^\d{4}-\d{2}-\d{2}$/.test(t.due_date) ? t.due_date : '';

    return {
      _key: crypto.randomUUID(),
      title: t.title || '',
      description: t.description || '',
      assigneeIds,
      is_sequential: Boolean(t.is_sequential),
      due_date: dueDate,
      subtasks: (t.subtasks || []).map((st) => ({
        _key: crypto.randomUUID(),
        title: st.title || '',
        description: st.description || '',
      })),
    };
  });
}

export function AgentTaskPlanner({
  projectId,
  members,
  aiEnabled = true,
  onClose,
  onCreated,
}: AgentTaskPlannerProps) {
  const [goal, setGoal] = useState('');
  const [generating, setGenerating] = useState(false);
  const [committing, setCommitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [plan, setPlan] = useState<AiPlanResponse | null>(null);
  const [editableTasks, setEditableTasks] = useState<EditablePlannedTask[]>([]);
  const [showToolTrace, setShowToolTrace] = useState(false);

  const goalRef = useRef<HTMLTextAreaElement | null>(null);
  const goalValueRef = useRef(goal);
  const goalCursorRef = useRef<{ start: number; end: number } | null>(null);

  useEffect(() => {
    goalValueRef.current = goal;
  }, [goal]);

  const captureGoalCursor = () => {
    const el = goalRef.current;
    if (el) {
      goalCursorRef.current = {
        start: el.selectionStart,
        end: el.selectionEnd,
      };
    }
  };

  const voice = useVoiceDictation({
    projectId,
    disabled: !aiEnabled || generating || Boolean(plan),
    onTranscript: (dictated) => {
      const sel = goalCursorRef.current;
      goalCursorRef.current = null;
      const { nextValue, nextCursor } = mergeDictatedText(
        goalValueRef.current,
        dictated,
        sel?.start,
        sel?.end
      );
      setGoal(nextValue);
      requestAnimationFrame(() => {
        const el = goalRef.current;
        if (el) {
          el.focus();
          el.setSelectionRange(nextCursor, nextCursor);
        }
      });
    },
  });

  const activeMembers = members.filter((m) => m.is_active);
  const validMemberIds = new Set(activeMembers.map((m) => m.id));
  const fallbackMemberId = activeMembers[0]?.id;

  async function handleGenerate(overrideGoal?: string) {
    const trimmedGoal = (overrideGoal ?? goal).trim();
    if (!trimmedGoal || generating) return;

    setGenerating(true);
    setError(null);

    try {
      const res = await fetch('/api/ai/plan', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          projectId,
          goal: trimmedGoal,
        }),
      });

      const payload = (await res.json().catch(() => ({}))) as Partial<AiPlanResponse> & {
        error?: string;
      };

      if (!res.ok || payload.error || !Array.isArray(payload.tasks)) {
        setError(payload.error || 'Lumi could not generate a task plan right now. Please try again.');
        return;
      }

      const fullPlan = payload as AiPlanResponse;
      setPlan(fullPlan);
      setEditableTasks(toEditableTasks(fullPlan.tasks, validMemberIds, fallbackMemberId));
      setShowToolTrace(false);
    } catch {
      setError('Network error while contacting Lumi Planner. Please try again.');
    } finally {
      setGenerating(false);
    }
  }

  function updateTask(key: string, updater: (t: EditablePlannedTask) => EditablePlannedTask) {
    setEditableTasks((prev) => prev.map((t) => (t._key === key ? updater(t) : t)));
  }

  function removeTask(key: string) {
    setEditableTasks((prev) => prev.filter((t) => t._key !== key));
  }

  function addBlankTask() {
    setEditableTasks((prev) => [
      ...prev,
      {
        _key: crypto.randomUUID(),
        title: '',
        description: '',
        assigneeIds: fallbackMemberId ? [fallbackMemberId] : [],
        is_sequential: false,
        due_date: '',
        subtasks: [],
      },
    ]);
  }

  function toggleTaskAssignee(taskKey: string, memberId: string) {
    updateTask(taskKey, (t) => {
      const exists = t.assigneeIds.includes(memberId);
      return {
        ...t,
        assigneeIds: exists
          ? t.assigneeIds.filter((id) => id !== memberId)
          : [...t.assigneeIds, memberId],
      };
    });
  }

  async function handleApproveAndCreate() {
    if (committing) return;
    setError(null);

    if (editableTasks.length === 0) {
      setError('Add at least one task before approving the plan.');
      return;
    }

    const today = todayInDhaka();
    for (let i = 0; i < editableTasks.length; i++) {
      const t = editableTasks[i];
      if (!t.title.trim()) {
        setError(`Task #${i + 1} is missing a title.`);
        return;
      }
      if (t.assigneeIds.length === 0) {
        setError(`Select at least one collaborator for "${t.title.trim()}".`);
        return;
      }
      if (t.due_date && !/^\d{4}-\d{2}-\d{2}$/.test(t.due_date)) {
        setError(`Invalid due date on "${t.title.trim()}".`);
        return;
      }
      if (t.due_date && t.due_date < today) {
        setError(`Due date for "${t.title.trim()}" cannot be in the past.`);
        return;
      }
    }

    setCommitting(true);

    try {
      // Group consecutive tasks sharing identical assignee sets + is_sequential flag
      // so exact proposed ordering is preserved while minimizing batch calls.
      interface BatchGroup {
        taskKeys: string[];
        assigneeIds: string[];
        isSequential: boolean;
        tasks: {
          title: string;
          description?: string;
          dueDate?: string | null;
          subtasks?: { title: string; description?: string }[];
        }[];
      }

      const batches: BatchGroup[] = [];
      let prevSignature = '';

      for (const task of editableTasks) {
        const sortedIds = [...new Set(task.assigneeIds)].sort();
        const signature = `${task.is_sequential ? 'seq' : 'ind'}::${sortedIds.join(',')}`;

        const cleanedSubtasks = task.subtasks
          .map((st) => ({
            title: st.title.trim(),
            description: st.description.trim() || undefined,
          }))
          .filter((st) => st.title.length > 0);

        const taskPayload = {
          title: task.title.trim(),
          description: task.description.trim() || undefined,
          dueDate: task.due_date ? task.due_date : undefined,
          subtasks: cleanedSubtasks.length > 0 ? cleanedSubtasks : undefined,
        };

        if (batches.length > 0 && signature === prevSignature) {
          batches[batches.length - 1].taskKeys.push(task._key);
          batches[batches.length - 1].tasks.push(taskPayload);
        } else {
          batches.push({
            taskKeys: [task._key],
            assigneeIds: sortedIds,
            isSequential: task.is_sequential,
            tasks: [taskPayload],
          });
          prevSignature = signature;
        }
      }

      let createdCount = 0;

      for (const batch of batches) {
        const res = await createTaskBatch({
          projectId,
          assigneeIds: batch.assigneeIds,
          isSequential: batch.isSequential,
          tasks: batch.tasks,
        });

        if (res.error) {
          setError(
            createdCount > 0
              ? `Created ${createdCount} task${createdCount === 1 ? '' : 's'}, then hit an error on the remaining tasks: ${res.error}`
              : res.error
          );
          setCommitting(false);
          return;
        }

        createdCount += batch.tasks.length;
        const committedKeys = new Set(batch.taskKeys);
        setEditableTasks((prev) => prev.filter((t) => !committedKeys.has(t._key)));
      }

      onCreated();
    } catch {
      setError('Failed to create remaining planned tasks. Already-created tasks were removed from the list — you can safely retry.');
      setCommitting(false);
    }
  }

  // ---- Privacy-Paused State ----
  if (!aiEnabled) {
    return (
      <div className="flex flex-col flex-1 overflow-hidden">
        <div className="flex-1 flex flex-col items-center justify-center p-8 text-center">
          <div className="w-12 h-12 rounded-[2px] border border-hairline bg-paper flex items-center justify-center text-slate mb-4">
            <ShieldOff size={22} />
          </div>
          <h3 className="font-display text-base font-semibold text-ink mb-2">
            Lumi AI is paused for this project
          </h3>
          <p className="font-serif text-sm text-slate max-w-sm leading-relaxed">
            AI task planning is disabled while privacy mode is active for this manuscript. You can
            re-enable Lumi AI anytime from the <strong className="text-ink">Ask Lumi</strong>{' '}
            drawer, or switch to the <strong className="text-ink">Manual</strong> tab to create
            tasks directly.
          </p>
        </div>

        <div className="flex justify-end gap-3 p-6 pt-4 border-t border-hairline">
          <button type="button" className="btn btn-secondary" onClick={onClose}>
            Close
          </button>
        </div>
      </div>
    );
  }

  // ---- Loading State ----
  if (generating) {
    return (
      <div className="flex flex-col flex-1 overflow-hidden">
        <div className="flex-1 flex flex-col items-center justify-center p-8 text-center">
          <LumiAvatar size="lg" showPulse className="mb-4" />
          <div className="inline-flex items-center gap-2 font-display text-sm sm:text-base font-semibold text-ink">
            <Loader2 size={16} className="animate-spin text-signal" />
            <span>Lumi is drafting your research plan…</span>
          </div>
          <p className="font-serif text-sm text-slate max-w-md mt-2 leading-relaxed">
            Inspecting active team members, current task workloads, sequential pipelines, and
            project knowledge to propose an editable plan.
          </p>

          <div className="mt-6 w-full max-w-sm rounded-[2px] border border-hairline bg-paper p-3.5 text-left space-y-2">
            {[
              'Inspecting project members & workloads',
              'Reviewing existing tasks & sequential locks',
              'Querying grounded project knowledge',
              'Structuring multi-assignee tasks & subtasks',
            ].map((step, idx) => (
              <div
                key={step}
                className="flex items-center gap-2.5 font-display text-xs text-slate"
              >
                <span
                  className={`w-1.5 h-1.5 rounded-full bg-signal ${
                    idx % 2 === 0 ? 'animate-pulse' : 'opacity-70'
                  }`}
                />
                <span>{step}</span>
              </div>
            ))}
          </div>
        </div>

        <div className="flex justify-end gap-3 p-6 pt-4 border-t border-hairline">
          <button type="button" className="btn btn-secondary" onClick={onClose}>
            Cancel
          </button>
        </div>
      </div>
    );
  }

  // ---- Step 1: Goal Prompt ----
  if (!plan) {
    return (
      <div className="flex flex-col flex-1 overflow-hidden">
        <div className="flex-1 overflow-y-auto p-6 space-y-5">
          {/* Lumi intro banner */}
          <div className="flex items-start gap-3.5 rounded-[2px] border border-signal/35 bg-signal-dim/35 p-4">
            <LumiAvatar size="md" className="mt-0.5" />
            <div className="min-w-0">
              <h3 className="font-display text-sm font-semibold text-ink">
                Agentic Research Task Planner
              </h3>
              <p className="font-serif text-xs sm:text-sm text-slate mt-1 leading-relaxed">
                Describe a milestone or research workflow. Lumi inspects your team and workspace
                context, then proposes an <strong className="text-ink">editable preview</strong> —
                nothing is created until you approve.
              </p>
            </div>
          </div>

          {error && (
            <div className="flex items-start gap-2 rounded-[2px] bg-status-danger-bg border border-status-danger/35 px-4 py-3 text-xs sm:text-sm text-status-danger">
              <AlertCircle size={15} className="shrink-0 mt-0.5" />
              <span className="font-display">{error}</span>
            </div>
          )}

          {/* Goal textarea */}
          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <label
                htmlFor="lumi-plan-goal"
                className="block font-display text-xs font-medium text-slate"
              >
                Research goal or workflow milestone *
              </label>
              <VoiceMicButton
                size="xs"
                status={voice.status}
                isStarting={voice.isStarting}
                disabled={!aiEnabled || generating}
                onStart={() => void voice.startRecording()}
                onFinish={voice.finishRecording}
              />
            </div>
            <VoiceDictationBar
              status={voice.status}
              language={voice.language}
              onLanguageChange={voice.setLanguage}
              elapsedSeconds={voice.elapsedSeconds}
              liveDraft={voice.liveDraft}
              levels={voice.levels}
              error={voice.error}
              onFinish={voice.finishRecording}
              onCancel={voice.cancelRecording}
              onDismissError={voice.clearError}
              onAfterCancel={() => goalRef.current?.focus()}
            />
            <textarea
              ref={goalRef}
              id="lumi-plan-goal"
              rows={4}
              value={goal}
              onChange={(e) => {
                setGoal(e.target.value);
                captureGoalCursor();
              }}
              onSelect={captureGoalCursor}
              onKeyUp={captureGoalCursor}
              onMouseUp={captureGoalCursor}
              placeholder="e.g., Plan our ICML rebuttal experiments, assign ablation runs across the team, and schedule a sequential review before the deadline…"
              className="w-full text-sm"
            />
          </div>

          {/* Example prompt pills */}
          <div className="space-y-2">
            <span className="section-label !mb-0">Example prompts</span>
            <div className="flex flex-wrap gap-2">
              {EXAMPLE_PROMPTS.map((example) => (
                <button
                  key={example}
                  type="button"
                  onClick={() => setGoal(example)}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-[2px] border border-hairline bg-paper hover:border-signal/60 hover:bg-glow-surface font-display text-xs text-ink transition-colors cursor-pointer text-left"
                >
                  <Sparkles size={11} className="text-signal shrink-0" />
                  <span>{example}</span>
                </button>
              ))}
            </div>
          </div>
        </div>

        {/* Footer */}
        <div className="flex justify-end gap-3 p-6 pt-4 border-t border-hairline">
          <button type="button" className="btn btn-secondary" onClick={onClose}>
            Cancel
          </button>
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => void handleGenerate()}
            disabled={!goal.trim()}
          >
            <Sparkles size={15} />
            <span>Generate Plan</span>
          </button>
        </div>
      </div>
    );
  }

  // ---- Step 2: Human-in-the-Loop Editable Preview ----
  return (
    <div className="flex flex-col flex-1 overflow-hidden">
      <div className="flex-1 overflow-y-auto p-6 space-y-5">
        {error && (
          <div className="flex items-start gap-2 rounded-[2px] bg-status-danger-bg border border-status-danger/35 px-4 py-3 text-xs sm:text-sm text-status-danger">
            <AlertCircle size={15} className="shrink-0 mt-0.5" />
            <span className="font-display">{error}</span>
          </div>
        )}

        {/* Plan Overview + Rationale + Collapsible Tool Trace */}
        <div className="rounded-[2px] border border-hairline border-l-2 border-l-signal/70 bg-paper p-4 space-y-3">
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <div className="flex items-center gap-2">
              <LumiAvatar size="sm" />
              <span className="font-display text-sm font-semibold text-ink">
                Proposed Plan — Review &amp; Edit
              </span>
            </div>
            <div className="flex items-center gap-1.5">
              <span className="badge badge-venue text-[10px]">
                {PROVIDER_LABELS[plan.provider]}
              </span>
              {typeof plan.remainingQuota === 'number' && (
                <span className="badge badge-ongoing font-display tabular-nums text-[10px]">
                  {plan.remainingQuota} left
                </span>
              )}
            </div>
          </div>

          <p className="font-display text-sm font-medium text-ink leading-snug">
            {plan.summary}
          </p>

          {plan.rationale && (
            <p className="font-serif text-xs sm:text-sm text-slate leading-relaxed">
              {plan.rationale}
            </p>
          )}

          {/* Collapsible Agent Tool Trace */}
          {plan.toolSteps && plan.toolSteps.length > 0 && (
            <div className="pt-2 border-t border-hairline/80">
              <button
                type="button"
                onClick={() => setShowToolTrace((v) => !v)}
                className="inline-flex items-center gap-1.5 font-display text-xs font-medium text-signal hover:underline cursor-pointer"
              >
                {showToolTrace ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
                <Terminal size={12} />
                <span>Agent tool trace ({plan.toolSteps.length} steps)</span>
              </button>

              {showToolTrace && (
                <ol className="mt-2.5 space-y-1.5 rounded-[2px] border border-hairline bg-surface p-3">
                  {plan.toolSteps.map((step, idx) => (
                    <li
                      key={idx}
                      className="flex items-start gap-2 font-display text-xs text-slate"
                    >
                      <span className="font-display tabular-nums text-[11px] text-signal font-semibold shrink-0">
                        {idx + 1}.
                      </span>
                      <span className="leading-snug">{step}</span>
                    </li>
                  ))}
                </ol>
              )}
            </div>
          )}
        </div>

        {/* Editable Task Cards */}
        <div className="space-y-3">
          <div className="flex items-center justify-between gap-2">
            <span className="section-label !mb-0">
              Proposed tasks ({editableTasks.length})
            </span>
            <button
              type="button"
              onClick={() => {
                setPlan(null);
                setError(null);
              }}
              className="inline-flex items-center gap-1 font-display text-xs text-slate hover:text-ink transition-colors cursor-pointer"
            >
              <ArrowLeft size={12} />
              <span>Edit goal</span>
            </button>
          </div>

          {editableTasks.map((task, idx) => {
            const isShared = task.assigneeIds.length > 1;
            const noAssignees = task.assigneeIds.length === 0;

            return (
              <div
                key={task._key}
                className="rounded-[2px] border border-hairline bg-paper p-4 space-y-3"
              >
                {/* Row 1: Number + Title + Delete */}
                <div className="flex items-start gap-2.5">
                  <span className="shrink-0 w-6 h-6 rounded-[2px] border border-hairline bg-surface font-display tabular-nums text-slate text-xs flex items-center justify-center mt-1.5">
                    {idx + 1}
                  </span>
                  <input
                    type="text"
                    value={task.title}
                    onChange={(e) =>
                      updateTask(task._key, (t) => ({ ...t, title: e.target.value }))
                    }
                    placeholder={`Task ${idx + 1} title *`}
                    className="flex-1 text-sm font-medium !py-1.5"
                  />
                  <button
                    type="button"
                    onClick={() => removeTask(task._key)}
                    title="Remove proposed task"
                    className="btn btn-icon btn-ghost !min-h-[34px] !min-w-[34px] !p-1.5 text-slate hover:text-status-danger shrink-0"
                  >
                    <Trash2 size={14} />
                  </button>
                </div>

                {/* Row 2: Description */}
                <div className="pl-8 space-y-3">
                  <textarea
                    rows={2}
                    value={task.description}
                    onChange={(e) =>
                      updateTask(task._key, (t) => ({ ...t, description: e.target.value }))
                    }
                    placeholder="Description (optional)"
                    className="w-full text-xs sm:text-sm !py-1.5 resize-y"
                  />

                  {/* Row 3: Sequential toggle + Due Date */}
                  <div className="flex flex-wrap items-center gap-2.5">
                    <button
                      type="button"
                      onClick={() =>
                        updateTask(task._key, (t) => ({
                          ...t,
                          is_sequential: !t.is_sequential,
                        }))
                      }
                      className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-[2px] border font-display text-xs font-medium transition-colors cursor-pointer ${
                        task.is_sequential
                          ? 'border-signal/50 bg-signal-dim text-signal'
                          : 'border-hairline bg-surface text-slate hover:text-ink'
                      }`}
                    >
                      {task.is_sequential ? <Link2 size={12} /> : <Unlink2 size={12} />}
                      <span>{task.is_sequential ? 'Sequential' : 'Independent'}</span>
                    </button>

                    <div className="inline-flex items-center gap-1.5">
                      <CalendarDays size={13} className="text-slate shrink-0" />
                      <input
                        type="date"
                        min={todayInDhaka()}
                        value={task.due_date}
                        onChange={(e) =>
                          updateTask(task._key, (t) => ({ ...t, due_date: e.target.value }))
                        }
                        className={`${dateInputClass} !text-xs !py-1`}
                      />
                      {task.due_date && (
                        <button
                          type="button"
                          onClick={() =>
                            updateTask(task._key, (t) => ({ ...t, due_date: '' }))
                          }
                          title="Clear due date"
                          className="p-1 text-slate hover:text-ink cursor-pointer"
                        >
                          <X size={12} />
                        </button>
                      )}
                    </div>
                  </div>

                  {/* Row 4: Model B Multi-Assignees Chips */}
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between gap-2">
                      <span
                        className={`font-display text-[11px] font-medium ${
                          noAssignees ? 'text-status-danger' : 'text-slate'
                        }`}
                      >
                        Assignees {noAssignees ? '(select at least 1)' : ''}
                      </span>
                      {isShared && (
                        <span className="inline-flex items-center gap-1 font-display tabular-nums text-[10px] font-medium text-signal">
                          <Users size={10} />
                          Shared · {task.assigneeIds.length}
                        </span>
                      )}
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      {activeMembers.map((member) => {
                        const selected = task.assigneeIds.includes(member.id);
                        return (
                          <button
                            key={member.id}
                            type="button"
                            onClick={() => toggleTaskAssignee(task._key, member.id)}
                            className={`inline-flex items-center gap-1.5 px-2 py-1 rounded-[2px] border font-display text-xs transition-colors cursor-pointer ${
                              selected
                                ? 'border-signal/60 bg-signal-dim text-ink'
                                : 'border-hairline bg-surface text-slate hover:text-ink hover:border-signal/35'
                            }`}
                          >
                            <span
                              className={`w-3.5 h-3.5 rounded-[2px] border flex items-center justify-center shrink-0 ${
                                selected
                                  ? 'border-signal-solid bg-signal-solid text-white'
                                  : 'border-hairline bg-paper'
                              }`}
                            >
                              {selected && <Check size={9} />}
                            </span>
                            <CollaboratorBadge
                              name={member.display_name}
                              src={member.avatar_url}
                              size="sm"
                              className="!w-4 !h-4 !text-[9px]"
                            />
                            <span className="max-w-[130px] truncate">{member.display_name}</span>
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  {/* Row 5: Editable Subtasks */}
                  <div className="space-y-1.5 pt-1 border-t border-hairline/70">
                    <div className="flex items-center justify-between">
                      <span className="font-display text-[11px] font-medium text-slate">
                        Subtasks ({task.subtasks.length})
                      </span>
                      <button
                        type="button"
                        onClick={() =>
                          updateTask(task._key, (t) => ({
                            ...t,
                            subtasks: [
                              ...t.subtasks,
                              { _key: crypto.randomUUID(), title: '', description: '' },
                            ],
                          }))
                        }
                        className="inline-flex items-center gap-1 font-display text-[11px] text-signal hover:underline cursor-pointer"
                      >
                        <Plus size={11} />
                        <span>Add subtask</span>
                      </button>
                    </div>

                    {task.subtasks.length > 0 && (
                      <div className="space-y-2 pl-2 border-l-2 border-hairline">
                        {task.subtasks.map((st, sIdx) => (
                          <div key={st._key} className="space-y-1">
                            <div className="flex items-center gap-2">
                              <input
                                type="text"
                                value={st.title}
                                onChange={(e) =>
                                  updateTask(task._key, (t) => ({
                                    ...t,
                                    subtasks: t.subtasks.map((item) =>
                                      item._key === st._key
                                        ? { ...item, title: e.target.value }
                                        : item
                                    ),
                                  }))
                                }
                                placeholder={`Subtask ${sIdx + 1}`}
                                className="flex-1 text-xs !py-1.5"
                              />
                              <button
                                type="button"
                                onClick={() =>
                                  updateTask(task._key, (t) => ({
                                    ...t,
                                    subtasks: t.subtasks.filter((item) => item._key !== st._key),
                                  }))
                                }
                                title="Remove subtask"
                                className="p-1 text-slate hover:text-status-danger cursor-pointer shrink-0"
                              >
                                <Trash2 size={12} />
                              </button>
                            </div>
                            <input
                              type="text"
                              value={st.description}
                              onChange={(e) =>
                                updateTask(task._key, (t) => ({
                                  ...t,
                                  subtasks: t.subtasks.map((item) =>
                                    item._key === st._key
                                      ? { ...item, description: e.target.value }
                                      : item
                                  ),
                                }))
                              }
                              placeholder="Subtask note / description (optional)"
                              className="w-full text-[11px] font-serif text-slate !py-1 !px-2.5"
                            />
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              </div>
            );
          })}

          <button
            type="button"
            onClick={addBlankTask}
            className="btn btn-secondary btn-sm w-full"
          >
            <Plus size={13} />
            <span>Add another task to plan</span>
          </button>
        </div>
      </div>

      {/* Footer */}
      <div className="flex flex-wrap items-center justify-between gap-3 p-6 pt-4 border-t border-hairline">
        <button
          type="button"
          className="btn btn-secondary btn-sm"
          onClick={() => void handleGenerate()}
          disabled={committing || generating}
        >
          <RefreshCw size={13} />
          <span>Regenerate</span>
        </button>

        <div className="flex items-center gap-2.5">
          <button
            type="button"
            className="btn btn-secondary"
            onClick={onClose}
            disabled={committing}
          >
            Cancel
          </button>
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => void handleApproveAndCreate()}
            disabled={committing || editableTasks.length === 0}
          >
            {committing ? (
              <>
                <Loader2 size={15} className="animate-spin" />
                <span>
                  Creating {editableTasks.length} task{editableTasks.length === 1 ? '' : 's'}…
                </span>
              </>
            ) : (
              <>
                <Check size={15} />
                <span>
                  Approve &amp; Create {editableTasks.length} Task
                  {editableTasks.length === 1 ? '' : 's'}
                </span>
              </>
            )}
          </button>
        </div>
      </div>
    </div>
  );
}
