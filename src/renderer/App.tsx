import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Project, ProjectCard, Strength, Turn, Beat, Block } from '../shared/types.js';
import type { ReferenceMeta } from './api.js';
import type { SettingSpec } from '../shared/settings.js';
import type { TurnEvent } from '../shared/events.js';
import { api, setActiveProject, streamGenerate, type MemoryPayload, type PipelinePayload, type ScenePayload, type SettingsPayload, type SnapshotMeta, type TreeChapter } from './api.js';
import { BubbleCard, Composer, InjectedProse, LeftRail, PageFooter, RightPanel, SelectionGrab, StreamingCard, TopBar } from './ui.js';
import { HomePage } from './home.js';
import { PromptDialog, type PromptSpec } from './dialogs.js';
import { SettingsDialog } from './settings.js';
import { splitKeys, type LoreEntry } from '../shared/lore.js';
import { LorePanel, LoreDialog, draftOf, emptyDraft, draftFromSelection, type LoreDraft } from './lore.js';
import { HealthDialog } from './memory.js';
import { ChapterPlanDialog, PlanBar } from './chapter-plan.js';
import { ModDialog, ModsPanel, SaveModDialog, draftOfMod, draftToInput, emptyModDraft, type ModDraft } from './mods.js';
import { SnapshotDialog, TrashDialog, RestoredProse, useStorage } from './archive.js';
import type { ScenePlanItem } from '../core/plan/scenes.js';
import type { HealthIssue } from '../core/health/check.js';
import type { DiffSummary } from '../core/archive/snapshot.js';
import type { ModPackage } from '../shared/mods.js';
import type { ModsPayload, ModView, RewriteProposal } from './api.js';
import { accentOf } from '../shared/accent.js';
import { RewriteDialog, ReviewDialog, SelectionToolbar } from './rewrite.js';
import { ExportDialog, type ExportRequest } from './export.js';
import { AgentDialog, AgentQueue, type AgentStartOptions } from './agent.js';
import { CastDialog, CastResult, type CastMember } from './cast.js';
import { BatchDialog, BatchProposals } from './batch.js';
import { StyleDialog } from './style.js';
import { StCardDialog, type StCardSubmit } from './stcard.js';
import { parseStCardFile, type StCard } from '../core/import/stcard.js';
import type { AgentJobView, CastCandidate, StylePayload } from './api.js';
import type { ReviewIssue } from '../core/rewrite/review.js';
import type { RewriteAction } from '../core/rewrite/actions.js';

interface Boot {
  projects: ProjectCard[];
  hasKey: boolean;
  settingsSpec: SettingSpec[];
  dataDir: string;
}

interface StreamState {
  turnId: string;
  text: string;
  chars: number;
  target: number;
  seg: number;
  total: number;
  demo: boolean;
}

export function App() {
  const [boot, setBoot] = useState<Boot | null>(null);
  /** 书架 与 写作台 是两个页面：书架是客户端的第一屏，写作台是打开一本书之后 */
  const [route, setRoute] = useState<'shelf' | 'work'>('shelf');
  const [projectId, setProjectId] = useState<string | null>(null);

  // 回到书架就不再有"当前这本书"：清掉，免得书架上的操作带着上一本书的令牌
  useEffect(() => {
    if (route === 'shelf') setActiveProject('');
  }, [route]);
  const [tree, setTree] = useState<{ project: Project; chapters: TreeChapter[] } | null>(null);
  const [sceneId, setSceneId] = useState<string | null>(null);
  const [scene, setScene] = useState<ScenePayload | null>(null);
  const [settings, setSettings] = useState<SettingsPayload | null>(null);
  const [settingsScope, setSettingsScope] = useState<'app' | 'project'>('app');
  /** 设置面板：书架和写作台都能开，是同一个（不再藏在右栏那个小标签里） */
  const [settingsOpen, setSettingsOpen] = useState(false);

  const [view, setView] = useState<'bubble' | 'prose'>('bubble');
  const [page, setPage] = useState(1);
  const [tab, setTab] = useState<'beats' | 'pipeline' | 'lore' | 'memory' | 'mods'>('beats');
  const [pipeline, setPipeline] = useState<PipelinePayload | null>(null);
  /** 设定库：跟着作品走，和 settings 一起在打开作品时加载 */
  const [lore, setLore] = useState<LoreEntry[]>([]);
  const [loreDraft, setLoreDraft] = useState<LoreDraft | null>(null);
  const [loreErr, setLoreErr] = useState('');
  const [loreBusy, setLoreBusy] = useState(false);
  /** 导入资料：大纲/前文，跟着作品走，进 pipeline 的参考资料段 */
  const [references, setReferences] = useState<ReferenceMeta[]>([]);
  const [refDoc, setRefDoc] = useState<{ name: string; text: string } | null>(null);
  const refFileRef = useRef<HTMLInputElement>(null);
  /** 输入框旁的模型下拉：当前激活提供商的模型列表 */
  const [currentModel, setCurrentModel] = useState('');
  const [modelChoices, setModelChoices] = useState<string[]>([]);
  /** 拆场：目标章（草案生成时定下，apply 时用） */
  const [planTarget, setPlanTarget] = useState<string | null>(null);

  /** 拆场：对话框里的草案 + 已经建好的逐场队列 */
  const [planOpen, setPlanOpen] = useState(false);
  const [planBusy, setPlanBusy] = useState(false);
  const [planErr, setPlanErr] = useState('');
  const [planDraft, setPlanDraft] = useState<{ items: ScenePlanItem[]; note: string; by: 'model' | 'fallback' } | null>(
    null,
  );
  const [planRun, setPlanRun] = useState<{
    chapterId: string;
    items: { sceneId: string; turnId: string; title: string | null; done: boolean }[];
    idx: number;
  } | null>(null);

  /** 记忆与体检 */
  const [memory, setMemory] = useState<MemoryPayload | null>(null);
  const [issues, setIssues] = useState<HealthIssue[]>([]);
  const [healthOpen, setHealthOpen] = useState(false);
  const [healthBusy, setHealthBusy] = useState(false);

  /** 划词工具条（null = 不显示） */
  const [grab, setGrab] = useState<{
    x: number;
    y: number;
    text: string;
    blockId: string | null;
    start: number | null;
    end: number | null;
    injected: boolean;
  } | null>(null);

  /** 划词改写：提案 + 审稿 */
  const [proposal, setProposal] = useState<RewriteProposal | null>(null);
  const [rewriteBusy, setRewriteBusy] = useState(false);
  const [reviewOpen, setReviewOpen] = useState(false);
  const [reviewBusy, setReviewBusy] = useState(false);
  const [review, setReview] = useState<{ issues: ReviewIssue[]; by: 'model' | 'local'; note: string }>({
    issues: [],
    by: 'local',
    note: '',
  });

  /** MOD 栈（M4） */
  const [modsPayload, setModsPayload] = useState<ModsPayload | null>(null);
  const [modDraft, setModDraft] = useState<ModDraft | null>(null);
  const [modBusy, setModBusy] = useState(false);
  const [modErr, setModErr] = useState('');
  const [saveModOpen, setSaveModOpen] = useState(false);
  const [saveModErr, setSaveModErr] = useState('');

  /** 存档：快照列表 + 正在看的那份对比 */
  const [snapOpen, setSnapOpen] = useState(false);
  const [snapshots, setSnapshots] = useState<SnapshotMeta[]>([]);
  const [snapBusy, setSnapBusy] = useState(false);
  const [snapDiff, setSnapDiff] = useState<{ id: string; data: DiffSummary } | null>(null);

  /** 回收站：只放书架里删掉的书 */
  const [trashOpen, setTrashOpen] = useState(false);
  const [trashList, setTrashList] = useState<(ProjectCard & { deletedAt: number })[]>([]);
  const [trashBusy, setTrashBusy] = useState(false);
  /** 彻底删除一本上锁的书：先问口令 */
  const [purgeAsk, setPurgeAsk] = useState<{ id: string; title: string } | null>(null);
  const [purgeErr, setPurgeErr] = useState('');

  /** 批量改写：整章逐段出提案 */
  const [batchOpen, setBatchOpen] = useState(false);
  const [batchBusy, setBatchBusy] = useState(false);
  const [batchErr, setBatchErr] = useState('');
  const [batchList, setBatchList] = useState<{ proposals: RewriteProposal[]; skipped: number } | null>(null);

  /** 多角色同台：发起弹窗与候选对比 */
  const [castOpen, setCastOpen] = useState(false);
  const [castBusy, setCastBusy] = useState(false);
  const [castErr, setCastErr] = useState('');
  const [castResult, setCastResult] = useState<CastCandidate[] | null>(null);

  /** 学文风：统计结果 + 存成 MOD */
  const [styleOpen, setStyleOpen] = useState(false);
  const [styleData, setStyleData] = useState<StylePayload | null>(null);
  const [styleLoading, setStyleLoading] = useState(false);
  const [styleBusy, setStyleBusy] = useState(false);
  const [styleErr, setStyleErr] = useState('');

  /** 角色卡导入：解析出来的卡片 + 面板上那句"认不出" */
  const [stCard, setStCard] = useState<StCard | null>(null);
  const [stCardFile, setStCardFile] = useState('');
  const [stCardBusy, setStCardBusy] = useState(false);
  const [stCardErr, setStCardErr] = useState('');
  const [cardErr, setCardErr] = useState('');

  /** 编排：任务队列与发起弹窗 */
  const [agentJobs, setAgentJobs] = useState<AgentJobView[]>([]);
  const [agentOpen, setAgentOpen] = useState(false);
  const [queueOpen, setQueueOpen] = useState(false);
  const [agentBusy, setAgentBusy] = useState(false);
  const [agentErr, setAgentErr] = useState('');
  const [agentJobId, setAgentJobId] = useState<string | null>(null);
  const [agentBusyId, setAgentBusyId] = useState<string | null>(null);
  const [agentDiffs, setAgentDiffs] = useState<Record<string, DiffSummary>>({});

  /** 导出弹窗：书架右键和顶栏共用，所以记的是"哪本书"而不是"当前作品" */
  const [exportFor, setExportFor] = useState<{ id: string; title: string } | null>(null);
  const [exportBusy, setExportBusy] = useState(false);
  /** 磁盘占用：只有回收站开着时才去问一次，这个数字变得慢 */
  const storage = useStorage(trashOpen, api.storage);

  const [mode, setMode] = useState<'brief' | 'prose'>('brief');
  const [strength, setStrength] = useState<Strength>('balanced');
  const [segments, setSegments] = useState<1 | 2 | 3>(1);
  const [targetWords, setTargetWords] = useState(5000);

  const [pendingTurnId, setPendingTurnId] = useState<string | null>(null);
  const [stream, setStream] = useState<StreamState | null>(null);
  const [busy, setBusy] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const ctrlRef = useRef<AbortController | null>(null);

  /**
   * 所有需要用户输入的地方都走这个状态，不走 window.prompt。
   * Electron 里 window.prompt 不是"弹不出来"，是**直接返回 null 且不报错**，
   * 表现就是"点按钮毫无反应"。
   */
  const [dialog, setDialog] = useState<
    | null
    | { kind: 'new'; spec: PromptSpec }
    | { kind: 'chapter'; spec: PromptSpec }
    | { kind: 'edit'; spec: PromptSpec; blockId: string }
    | { kind: 'splice'; spec: PromptSpec; blockId: string; start: number; end: number }
  >(null);
  /** 从首页示例卡进来时，把示例概要预填进输入框 */
  const [seed, setSeed] = useState('');

  /**
   * 资料注入正文的对话框：选一份资料 → 选落点（最前 / 最后 / 某一块之后）。
   * 用独立状态而不是通用 dialog，因为这里要同时挑场景位置和预览全文。
   */
  const [injectState, setInjectState] = useState<{
    docId: string;
    name: string;
    preview: string;
    pos: string;
    busy: boolean;
  } | null>(null);

  /** 撞到锁的那本书：非空就弹口令框（书架与写作台共用这一处） */
  const [unlockId, setUnlockId] = useState<string | null>(null);
  const [unlockErr, setUnlockErr] = useState('');
  const [unlockBusy, setUnlockBusy] = useState(false);

  const notify = useCallback((msg: string) => {
    setToast(msg);
    setTimeout(() => setToast((t) => (t === msg ? null : t)), 3200);
  }, []);

  /* ------------------------------ 设定库 ------------------------------ */

  const loreMatchText = useMemo(() => {
    const prose = (scene?.blocks ?? []).filter((b) => b.kind === 'prose' && !b.retracted);
    const tail = prose.length ? prose[prose.length - 1].text.slice(-600) : '';
    // 最近一次轮次的原话也算检索面：概要里点名的人，正文还没写到就该带进来
    const turns = scene?.turns ?? [];
    const lastInput = turns.length ? turns[turns.length - 1].input : '';
    return [tail, lastInput].filter(Boolean).join('\n');
  }, [scene]);

  /* ------------------------------ 写一章 ------------------------------ */

  const openPlan = () => {
    setPlanErr('');
    setPlanDraft(null);
    setPlanOpen(true);
  };

  /** 目标章：当前树里的最后一章；一章都没有就先建一章 */
  const planChapter = async (input: { brief: string; count: number; wordsPerScene: number }) => {
    if (!projectId) return;
    setPlanBusy(true);
    setPlanErr('');
    try {
      let chapterId = tree?.chapters[tree.chapters.length - 1]?.id ?? null;
      if (!chapterId) {
        const made = await api.addChapter(projectId);
        setTree(await api.tree(projectId));
        chapterId = made.chapter.id;
      }
      const r = await api.planChapter(chapterId, input);
      setPlanDraft({ items: r.items, note: r.note ?? '', by: r.by });
      // 记住要写进哪一章：apply 时直接用，免得用户中途切了树
      setPlanRun(null);
      setPlanTarget(chapterId);
    } catch (e) {
      setPlanErr((e as Error).message);
    } finally {
      setPlanBusy(false);
    }
  };

  const applyPlan = async (items: ScenePlanItem[], targetWords: number) => {
    const chapterId = planTarget ?? tree?.chapters[tree.chapters.length - 1]?.id;
    if (!projectId || !chapterId) return;
    setPlanBusy(true);
    try {
      const r = await api.applyPlan(chapterId, { items, targetWords });
      setTree(await api.tree(projectId));
      setPlanOpen(false);
      setPlanDraft(null);
      setPlanRun({
        chapterId,
        items: r.scenes.map((x) => ({ sceneId: x.sceneId, turnId: x.turnId, title: x.title, done: false })),
        idx: 0,
      });
      await loadScene(r.scenes[0].sceneId);
      notify(`建了 ${r.scenes.length} 场，逐场写：点「生成这一场」`);
    } catch (e) {
      setPlanErr((e as Error).message);
    } finally {
      setPlanBusy(false);
    }
  };

  const jumpPlan = async (i: number) => {
    const r = planRun;
    if (!r || !r.items[i]) return;
    setPlanRun({ ...r, idx: i });
    await loadScene(r.items[i].sceneId);
  };

  /** 逐场的「生成这一场」：直接跑那一场建好的轮次，不再走输入框 */
  const runPlanned = () => {
    const r = planRun;
    const item = r?.items[r.idx];
    if (!item) return;
    void run(item.turnId);
  };

  const saveLore = async () => {
    if (!projectId || !loreDraft) return;
    setLoreBusy(true);
    setLoreErr('');
    try {
      const payload = {
        kind: loreDraft.kind,
        title: loreDraft.title.trim(),
        keys: splitKeys(loreDraft.keys),
        trigger: loreDraft.trigger,
        body: loreDraft.body,
        priority: loreDraft.priority,
        enabled: loreDraft.enabled,
      };
      if (loreDraft.id) await api.updateLore(loreDraft.id, payload);
      else await api.createLore(projectId, payload);
      await loadLore(projectId);
      notify(loreDraft.id ? '条目已保存' : `已建条目「${payload.title}」`);
      setLoreDraft(null);
    } catch (e) {
      setLoreErr((e as Error).message);
    } finally {
      setLoreBusy(false);
    }
  };

  const removeLore = async () => {
    if (!projectId || !loreDraft?.id) return;
    setLoreBusy(true);
    try {
      await api.deleteLore(loreDraft.id);
      await loadLore(projectId);
      notify('条目已删除');
      setLoreDraft(null);
    } catch (e) {
      setLoreErr((e as Error).message);
    } finally {
      setLoreBusy(false);
    }
  };

  /** 就地停用：比"点进去改、再保存"少两步，而停用是写作时最常做的动作 */
  const toggleLore = async (e: LoreEntry) => {
    if (!projectId) return;
    try {
      await api.updateLore(e.id, { enabled: !e.enabled });
      await loadLore(projectId);
    } catch (err) {
      notify((err as Error).message);
    }
  };

  /* ------------------------------- 加载 ------------------------------- */

  const loadBoot = useCallback(async () => {
    const b = await api.bootstrap();
    setBoot(b);
    return b;
  }, []);

  // 传空等于「只要全局设置」：书架页还没有打开任何一本书，但也要能配模型
  const loadSettings = useCallback(async (pid?: string) => {
    const s = await api.settings(pid);
    setSettings(s);
    const tw = s.values['generate.targetWords'];
    if (typeof tw === 'number') setTargetWords(tw);
    return s;
  }, []);

  const loadLore = useCallback(async (pid: string) => {
    const r = await api.lore(pid);
    setLore(r.entries);
    return r.entries;
  }, []);

  const loadReferences = useCallback(async (pid: string) => {
    const r = await api.references(pid);
    setReferences(r.docs);
    return r.docs;
  }, []);

  /** 加载当前作品生效的模型与候选列表，供输入框旁的下拉用 */
  const loadModels = useCallback(async (pid?: string) => {
    try {
      const p = await api.providers(pid);
      const active = p.providers.find((x) => x.active) ?? null;
      setCurrentModel(p.model);
      const list = [...new Set([p.model, ...(active?.models ?? [])].filter(Boolean))];
      setModelChoices(list);
    } catch {
      /* 拉不到就先不显示下拉，不该挡住写作 */
    }
  }, []);

  const loadMemory = useCallback(async (pid: string, sceneId?: string | null) => {
    const m = await api.memory(pid, sceneId);
    setMemory(m);
    return m;
  }, []);

  const loadHealth = useCallback(async (pid: string, sceneId?: string | null) => {
    const h = await api.health(pid, sceneId);
    setIssues(h.issues);
    return h.issues;
  }, []);

  const loadMods = useCallback(async (pid: string, sceneId?: string | null) => {
    const r = await api.mods(pid, sceneId);
    setModsPayload(r);
    return r;
  }, []);

  /**
   * 换场 = 换章号，记忆与体检都要重算。
   * 挂在 sceneId 上而不是散在各个调用点：切场有五六条路径（左栏、页码、新建章、锁解之后），
   * 逐条记得刷新是记不住的。
   */
  useEffect(() => {
    if (!projectId || !sceneId) return;
    void loadMemory(projectId, sceneId).catch(() => undefined);
    void loadHealth(projectId, sceneId).catch(() => undefined);
    // MOD 的作用域跟着场走：换一场，"谁生效"就可能变
    void loadMods(projectId, sceneId).catch(() => undefined);
  }, [projectId, sceneId, loadMemory, loadHealth, loadMods]);

  const loadScene = useCallback(async (sid: string) => {
    const p = await api.scene(sid);
    setScene(p);
    setSceneId(sid);
    return p;
  }, []);

  const openProject = useCallback(
    async (pid: string) => {
      // 服务端默认上锁：之后所有碰内容的请求都要带令牌，而多数 api 方法只知道
      // sceneId / blockId。所以先把"当前是哪本书"记下，req() 会自动带上
      setActiveProject(pid);
      try {
        const t = await api.tree(pid);
        setTree(t);
        setProjectId(pid);
        setRoute('work');
        setPendingTurnId(null);
        setPage(1);
        // 只记「打开过」，不动 updatedAt——否则光翻一下书就把「最近编辑」的顺序搅乱了
        void api.markOpened(pid).catch(() => undefined);
        await loadSettings(pid);
        void loadLore(pid).catch(() => undefined);
        void loadReferences(pid).catch(() => undefined);
        void loadModels(pid);
        const first = t.chapters.flatMap((c) => c.scenes)[0];
        if (first) {
          await loadScene(first.id);
          void loadMemory(pid, first.id).catch(() => undefined);
          void loadHealth(pid, first.id).catch(() => undefined);
        }
        else {
          const made = await api.addChapter(pid);
          await loadScene(made.scene.id);
          setTree(await api.tree(pid));
          void loadMemory(pid, made.scene.id).catch(() => undefined);
        }
      } catch (e) {
        // 书架那边已经拦过一次锁，这里是兜底：令牌过期，或者在写作台左栏里直接切到一本锁着的书。
        // 光提示「上着锁」会把人卡在这儿——所以直接给输口令的地方。
        const msg = (e as Error).message;
        if (msg.includes('上着锁')) {
          setUnlockErr('');
          setUnlockId(pid);
          return;
        }
        notify(msg);
      }
    },
    [loadScene, loadSettings, notify],
  );

  /** 写作台里撞到锁：输对了就地打开，不用先退回书架 */
  const doUnlock = async (password: string) => {
    if (!unlockId) return;
    setUnlockBusy(true);
    setUnlockErr('');
    try {
      await api.openLock(unlockId, password);
      const id = unlockId;
      setUnlockId(null);
      await refreshBoot();
      await openProject(id);
    } catch (e) {
      setUnlockErr((e as Error).message);
    } finally {
      setUnlockBusy(false);
    }
  };

  useEffect(() => {
    // 不自动打开第一本：书架才是第一屏，直接跳进正文会让「我有哪些书」永远看不见
    void (async () => {
      await loadBoot();
      await loadSettings();
    })().catch((e) => notify(`加载失败：${(e as Error).message}`));
  }, [loadBoot, loadSettings, notify]);

  useEffect(() => {
    if (!projectId) return;
    (async () => {
      const p = await api.pipeline(projectId, sceneId ?? '', pendingTurnId ?? undefined).catch(() => null);
      setPipeline(p);
    })();
  }, [projectId, sceneId, pendingTurnId, scene?.blocks.length]);

  /** 书架上的封面 / 收藏 / 删除都由子组件直接调接口，改完回来刷一次列表 */
  const refreshBoot = useCallback(async () => {
    try {
      await loadBoot();
    } catch (e) {
      notify(`刷新书架失败：${(e as Error).message}`);
    }
  }, [loadBoot, notify]);

  /* ------------------------------- MOD 栈 ------------------------------- */

  const refreshMods = async () => {
    if (!projectId) return;
    await loadMods(projectId, sceneId).catch(() => undefined);
    // MOD 改了之后，这一轮的管线预览也要跟上（MOD 段进了 prompt）
    if (projectId) {
      void api
        .pipeline(projectId, sceneId ?? '', pendingTurnId ?? undefined)
        .then(setPipeline)
        .catch(() => undefined);
    }
  };

  const saveMod = async () => {
    if (!projectId || !modDraft) return;
    setModBusy(true);
    setModErr('');
    try {
      const input = draftToInput(modDraft);
      if (modDraft.id) await api.updateMod(modDraft.id, input);
      else await api.createMod(projectId, input);
      await refreshMods();
      notify(modDraft.id ? '模块已保存' : `已建模块「${input.name}」`);
      setModDraft(null);
    } catch (e) {
      setModErr((e as Error).message);
    } finally {
      setModBusy(false);
    }
  };

  const removeMod = async () => {
    if (!modDraft?.id) return;
    setModBusy(true);
    try {
      await api.deleteMod(modDraft.id);
      await refreshMods();
      notify('模块已删除');
      setModDraft(null);
    } catch (e) {
      setModErr((e as Error).message);
    } finally {
      setModBusy(false);
    }
  };

  const toggleMod = async (m: ModView) => {
    setModBusy(true);
    try {
      await api.updateMod(m.id, { enabled: !m.enabled });
      await refreshMods();
    } catch (e) {
      notify((e as Error).message);
    } finally {
      setModBusy(false);
    }
  };

  const moveMod = async (m: ModView, dir: 'up' | 'down') => {
    setModBusy(true);
    try {
      await api.moveMod(m.id, dir);
      await refreshMods();
    } catch (e) {
      notify((e as Error).message);
    } finally {
      setModBusy(false);
    }
  };

  /** 冲突二选一：留下一个，其余停用（不删——删了还得重配参数） */
  const keepOnlyMod = async (keepId: string, dropIds: string[]) => {
    setModBusy(true);
    try {
      for (const id of dropIds) await api.updateMod(id, { enabled: false });
      await refreshMods();
      notify('已只留一个，其余停用');
    } catch (e) {
      notify((e as Error).message);
    } finally {
      setModBusy(false);
    }
  };

  /**
   * 落盘一份文件。
   *
   * 三处导出（MOD、整本、作品包）原来各写一遍这六行，
   * 改一处忘两处是必然的。抽出来之后只有这一个地方。
   */
  const saveBlob = (blob: Blob, name: string) => {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    // 立刻 revoke 会让下载在部分壳子里失败，给它留点时间
    setTimeout(() => URL.revokeObjectURL(url), 5000);
  };

  const exportMod = async (m: ModView) => {
    try {
      const { package: pkg, name } = await api.exportMod(m.id);
      saveBlob(new Blob([JSON.stringify(pkg, null, 2)], { type: 'application/json' }), name);
      notify(`已导出 ${name}`);
    } catch (e) {
      notify(`导出失败：${(e as Error).message}`);
    }
  };

  const importMod = async (pkg: ModPackage) => {
    if (!projectId) return;
    setModBusy(true);
    try {
      const r = await api.importMod(projectId, pkg);
      await refreshMods();
      notify(`已导入「${r.mod.name}」`);
    } catch (e) {
      notify(`导入失败：${(e as Error).message}`);
    } finally {
      setModBusy(false);
    }
  };

  const saveModFromConfig = async (v: { name: string; desc: string; includeLore: boolean }) => {
    if (!projectId) return;
    setModBusy(true);
    setSaveModErr('');
    try {
      const r = await api.saveModFromConfig(projectId, v);
      await refreshMods();
      setSaveModOpen(false);
      notify(`已把当前配置存成 MOD「${r.mod.name}」`);
    } catch (e) {
      setSaveModErr((e as Error).message);
    } finally {
      setModBusy(false);
    }
  };

  /* ---------------------------- 批量改写（M6） ---------------------------- */

  const runBatch = async (action: RewriteAction) => {
    if (!currentChapterId) return;
    setBatchBusy(true);
    setBatchErr('');
    try {
      const r = await api.batchRewrite(currentChapterId, { action });
      setBatchOpen(false);
      setBatchList({ proposals: r.proposals, skipped: r.skipped });
    } catch (e) {
      setBatchErr((e as Error).message);
    } finally {
      setBatchBusy(false);
    }
  };

  const acceptBatch = async (list: RewriteProposal[]) => {
    if (!list.length) return;
    setBatchBusy(true);
    let ok = 0;
    try {
      for (const p of list) {
        await api.applyRewrite(p.blockId, { before: p.before, after: p.after });
        ok += 1;
      }
      setBatchList(null);
      if (sceneId) await loadScene(sceneId);
      await refreshBoot();
      notify(`已接受 ${ok} 段，改之前的样子在「版本」里`);
    } catch (e) {
      // 落库失败要停下：接着做只会把后面几段也撞在同一个问题上
      setBatchList((cur) => (cur ? { ...cur, proposals: cur.proposals.filter((p) => !list.slice(0, ok).includes(p)) } : cur));
      notify(`接受到第 ${ok + 1} 段时失败：${(e as Error).message}`);
    } finally {
      setBatchBusy(false);
    }
  };

  /* --------------------------- 多角色同台（M6） --------------------------- */

  const runCast = async (o: { brief: string; targetWords: number; cast: CastMember[] }) => {
    if (!projectId || !sceneId) return;
    setCastBusy(true);
    setCastErr('');
    try {
      const r = await api.castScene(projectId, sceneId, o);
      setCastOpen(false);
      setCastResult(r.candidates);
    } catch (e) {
      setCastErr((e as Error).message);
    } finally {
      setCastBusy(false);
    }
  };

  const pickCast = async (keep: string | null) => {
    if (!projectId || !sceneId || !castResult) return;
    setCastBusy(true);
    try {
      await api.pickCast(projectId, sceneId, { blockIds: castResult.map((c) => c.blockId).filter(Boolean), keep });
      setCastResult(null);
      await loadScene(sceneId);
      await refreshBoot();
      notify(keep ? '已留下这一版，其余的在「版本」里' : '都没要：候选还在「版本」里');
    } catch (e) {
      notify(`挑不了：${(e as Error).message}`);
    } finally {
      setCastBusy(false);
    }
  };

  /* --------------------- 风格学习 / 角色卡（M6） --------------------- */

  const openStyle = () => {
    if (!projectId) return;
    setStyleOpen(true);
    setStyleData(null);
    setStyleErr('');
    setStyleLoading(true);
    void api
      .style(projectId)
      .then(setStyleData)
      .catch((e) => setStyleErr((e as Error).message))
      .finally(() => setStyleLoading(false));
  };

  const saveStyleMod = async (v: { name: string; desc: string; prompt: string }) => {
    if (!projectId) return;
    setStyleBusy(true);
    try {
      // 声明「文风」：和别的也管文风的 MOD 撞上时，面板上会亮黄条让人二选一
      await api.createMod(projectId, {
        name: v.name,
        desc: v.desc,
        prompt: v.prompt,
        claims: ['style'],
        params: [],
        presets: {},
        lore: [],
        scope: {},
        enabled: true,
      });
      await refreshMods();
      setStyleOpen(false);
      notify(`已把文风存成 MOD「${v.name}」`);
    } catch (e) {
      setStyleErr((e as Error).message);
    } finally {
      setStyleBusy(false);
    }
  };

  /**
   * 角色卡：文件字节在界面读，解析全在 core 里做。
   * 这样"导入"和"导出"一样是能在单测里跑的东西，不依赖 Electron 的对话框。
   */
  const importCard = async (file: File) => {
    setCardErr('');
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      const card = parseStCardFile(bytes, file.name);
      if (!card) {
        setCardErr('认不出这张角色卡：既不是 PNG 角色卡，也不是 v1/v2/v3 的 JSON');
        return;
      }
      setStCardErr('');
      setStCardFile(file.name);
      setStCard(card);
    } catch (e) {
      setCardErr(`读不了这个文件：${(e as Error).message}`);
    }
  };

  const saveCard = async (v: StCardSubmit) => {
    if (!projectId) return;
    setStCardBusy(true);
    setStCardErr('');
    try {
      await api.createLore(projectId, {
        kind: 'character',
        title: v.title,
        keys: v.keys,
        trigger: v.trigger,
        body: v.body,
        priority: 0,
        enabled: true,
      });
      await loadLore(projectId);
      if (v.alsoMod && v.modName && v.modPrompt.trim()) {
        await api.createMod(projectId, {
          name: v.modName,
          desc: `从角色卡「${v.title}」导入`,
          prompt: v.modPrompt,
          claims: [],
          params: [],
          presets: {},
          lore: [],
          scope: {},
          enabled: true,
        });
        await refreshMods();
      }
      setStCard(null);
      notify(v.alsoMod ? `已导入「${v.title}」并存成 MOD` : `已导入「${v.title}」`);
    } catch (e) {
      setStCardErr((e as Error).message);
    } finally {
      setStCardBusy(false);
    }
  };

  /* ------------------------------ 编排（M5） ------------------------------ */

  const loadJobs = useCallback(async () => {
    if (!projectId) return;
    const r = await api.agentJobs(projectId);
    setAgentJobs(r.jobs);
  }, [projectId]);

  /**
   * 队列开着、或者有任务在跑的时候轮询。
   *
   * 不上 SSE：任务状态在服务端内存里，轮询一秒一次足够，
   * 而且掉线之后下一次轮询自己就接上了——SSE 断了还得写重连。
   */
  useEffect(() => {
    const active = agentJobs.some((j) => j.status === 'running' || j.status === 'queued');
    if (!projectId || (!queueOpen && !active)) return;
    void loadJobs().catch(() => undefined);
    const t = setInterval(() => void loadJobs().catch(() => undefined), 1000);
    return () => clearInterval(t);
  }, [projectId, queueOpen, agentJobs, loadJobs]);

  const startAgent = async (o: AgentStartOptions) => {
    if (!projectId) return;
    const chapterId = currentChapterId ?? tree?.chapters[tree.chapters.length - 1]?.id ?? null;
    if (!chapterId) {
      setAgentErr('这本书还没有章，先加一章');
      return;
    }
    setAgentBusy(true);
    setAgentErr('');
    try {
      const r = await api.createAgentJob(projectId, { chapterId, ...o });
      setAgentJobId(r.job.id);
      setAgentOpen(false);
      setQueueOpen(true);
      await loadJobs();
      notify('已排队：写完之前你可以继续做别的');
    } catch (e) {
      setAgentErr((e as Error).message);
    } finally {
      setAgentBusy(false);
    }
  };

  /** 终审、取消、续跑之后都要把树和当前场刷新一遍：正文已经变了 */
  const afterAgent = async () => {
    if (!projectId) return;
    await loadJobs();
    setTree(await api.tree(projectId));
    if (sceneId) await loadScene(sceneId).catch(() => undefined);
    await refreshBoot();
  };

  const agentAct = async (id: string, fn: (pid: string, jid: string) => Promise<unknown>, ok: string) => {
    if (!projectId) return;
    setAgentBusyId(id);
    try {
      await fn(projectId, id);
      await afterAgent();
      notify(ok);
    } catch (e) {
      notify((e as Error).message);
    } finally {
      setAgentBusyId(null);
    }
  };

  const toggleAgentDiff = async (id: string) => {
    if (!projectId) return;
    if (agentDiffs[id]) {
      setAgentDiffs((d) => {
        const next = { ...d };
        delete next[id];
        return next;
      });
      return;
    }
    try {
      const r = await api.agentJobDiff(projectId, id);
      setAgentDiffs((d) => ({ ...d, [id]: r.diff }));
    } catch (e) {
      notify(`看不了改动：${(e as Error).message}`);
    }
  };

  /* ---------------------------- 改写与审稿 ---------------------------- */

  /** 当前场所在的章：审稿按章走 */
  const currentChapterId = useMemo(
    () => tree?.chapters.find((c) => c.scenes.some((s) => s.id === sceneId))?.id ?? null,
    [tree, sceneId],
  );

  const runRewrite = async (action: RewriteAction, input?: { blockId: string; text: string; hint?: string }) => {
    if (!projectId) return;
    const blockId = input?.blockId ?? grab?.blockId ?? '';
    const text = input?.text ?? grab?.text ?? '';
    if (!blockId || !text) {
      notify('先在正文里选中要改的那几句');
      return;
    }
    setRewriteBusy(true);
    setGrab(null);
    window.getSelection()?.removeAllRanges();
    try {
      const r = await api.rewrite({ projectId, blockId, action, text, hint: input?.hint });
      setProposal(r.proposal);
    } catch (e) {
      notify(`改写失败：${(e as Error).message}`);
    } finally {
      setRewriteBusy(false);
    }
  };

  const acceptProposal = async () => {
    if (!proposal) return;
    setRewriteBusy(true);
    try {
      await api.applyRewrite(proposal.blockId, { before: proposal.before, after: proposal.after });
      if (sceneId) await loadScene(sceneId);
      await refreshBoot();
      setProposal(null);
      notify('已接受这一版，改之前的样子在「版本」里');
    } catch (e) {
      notify(`落不了库：${(e as Error).message}`);
    } finally {
      setRewriteBusy(false);
    }
  };

  const openReview = () => {
    if (!currentChapterId) {
      notify('先打开这一章的任意一场');
      return;
    }
    setReviewOpen(true);
    setReviewBusy(true);
    void api
      .reviewChapter(currentChapterId)
      .then((r) => setReview({ issues: r.issues, by: r.by, note: r.note }))
      .catch((e) => {
        notify(`审稿失败：${(e as Error).message}`);
        setReviewOpen(false);
      })
      .finally(() => setReviewBusy(false));
  };

  /** 审稿意见 → 改写提案：把引用当原句、意见当要求，走同一条提案链路 */
  const fixIssue = (issue: ReviewIssue) => {
    if (!issue.blockId || !issue.quote) {
      notify('这条定位不到具体段落，只能自己找');
      return;
    }
    setReviewOpen(false);
    void runRewrite('custom', { blockId: issue.blockId, text: issue.quote, hint: issue.instruction });
  };

  /* ------------------------------- 存档 ------------------------------- */

  const openSnapshots = async () => {
    if (!projectId) return;
    setSnapOpen(true);
    setSnapDiff(null);
    setSnapBusy(true);
    try {
      const r = await api.snapshots(projectId);
      setSnapshots(r.snapshots);
    } catch (e) {
      notify(`读存档失败：${(e as Error).message}`);
    } finally {
      setSnapBusy(false);
    }
  };

  const newSnapshot = async () => {
    if (!projectId) return;
    setSnapBusy(true);
    try {
      const r = await api.createSnapshot(projectId);
      const list = await api.snapshots(projectId);
      setSnapshots(list.snapshots);
      notify(`已存「${r.snapshot.label}」`);
    } catch (e) {
      notify(`存不下：${(e as Error).message}`);
    } finally {
      setSnapBusy(false);
    }
  };

  /** 对比是「这一份 vs 现在」，不是两份快照互比：作者想知道的永远是「回到它要丢什么」 */
  const diffSnapshot = async (id: string) => {
    setSnapBusy(true);
    try {
      const r = await api.snapshotDiff(id);
      setSnapDiff({ id, data: r.diff });
    } catch (e) {
      notify(`比不了：${(e as Error).message}`);
    } finally {
      setSnapBusy(false);
    }
  };

  const restoreSnapshot = async (id: string) => {
    if (!projectId) return;
    setSnapBusy(true);
    try {
      const r = await api.restoreSnapshot(id);
      // 恢复是「按位置」重建的，块 id 和场 id 都可能换了，所以整棵树重读
      const t = await api.tree(projectId);
      setTree(t);
      const flat = t.chapters.flatMap((c) => c.scenes);
      const keep = flat.find((s) => s.id === sceneId) ?? flat[0];
      if (keep) await loadScene(keep.id);
      void loadMemory(projectId, keep?.id ?? null).catch(() => undefined);
      void loadHealth(projectId, keep?.id ?? null).catch(() => undefined);
      await refreshBoot();
      const list = await api.snapshots(projectId);
      setSnapshots(list.snapshots);
      setSnapDiff(null);
      setSnapOpen(false);
      notify(`已回到那份：恢复 ${r.restored} 块，删掉 ${r.removed} 块，补建 ${r.created} 块。刚才的样子也存了一份。`);
    } catch (e) {
      notify(`恢复失败：${(e as Error).message}`);
    } finally {
      setSnapBusy(false);
    }
  };

  const delSnapshot = async (id: string) => {
    if (!projectId) return;
    setSnapBusy(true);
    try {
      await api.deleteSnapshot(id);
      const list = await api.snapshots(projectId);
      setSnapshots(list.snapshots);
      if (snapDiff?.id === id) setSnapDiff(null);
    } catch (e) {
      notify((e as Error).message);
    } finally {
      setSnapBusy(false);
    }
  };

  const openTrash = async () => {
    setTrashOpen(true);
    setTrashBusy(true);
    try {
      const r = await api.trash();
      setTrashList(r.projects);
    } catch (e) {
      notify(`读回收站失败：${(e as Error).message}`);
    } finally {
      setTrashBusy(false);
    }
  };

  const restoreTrash = async (id: string) => {
    setTrashBusy(true);
    try {
      const r = await api.restoreTrash(id);
      const list = await api.trash();
      setTrashList(list.projects);
      await refreshBoot();
      notify(`《${r.project.title}》回到书架了`);
    } catch (e) {
      notify(`捞不回来：${(e as Error).message}`);
    } finally {
      setTrashBusy(false);
    }
  };

  const purgeTrash = async (id: string, title: string, password?: string) => {
    setTrashBusy(true);
    try {
      await api.purgeTrash(id, password);
      const list = await api.trash();
      setTrashList(list.projects);
      setPurgeAsk(null);
      setPurgeErr('');
      notify(`《${title}》已彻底删除`);
    } catch (e) {
      // 开着口令框就留在框里报错，别把「口令不对」变成一闪而过的提示
      if (purgeAsk) setPurgeErr((e as Error).message);
      else notify(`删不掉：${(e as Error).message}`);
    } finally {
      setTrashBusy(false);
    }
  };

  /**
   * 点「彻底删」：上锁的书先问口令。
   *
   * 锁不会因为书进了回收站就消失，而彻底删除是唯一不可逆的一步；
   * 只在界面上问口令不算数，服务端那条路由自己也验一遍。
   */
  const askPurge = (id: string, title: string, locked: boolean) => {
    setPurgeErr('');
    if (locked) {
      setPurgeAsk({ id, title });
      return;
    }
    void purgeTrash(id, title);
  };

  /* ------------------------------- 生成 ------------------------------- */

  const run = useCallback(
    async (turnId: string) => {
      if (!projectId) return;
      setBusy(true);
      setPendingTurnId(null);
      setStream({ turnId, text: '', chars: 0, target: targetWords, seg: 0, total: 1, demo: !boot?.hasKey });
      const ctrl = new AbortController();
      ctrlRef.current = ctrl;

      try {
        await streamGenerate(
          turnId,
          projectId,
          (e: TurnEvent) => {
            if (e.t === 'plan') {
              setStream((s) => s && { ...s, total: e.calls, target: e.targetWords });
            } else if (e.t === 'delta') {
              setStream((s) => (s ? { ...s, text: s.text + e.text, chars: s.chars + Array.from(e.text).length } : s));
            } else if (e.t === 'seg-start') {
              setStream((s) => (s ? { ...s, seg: e.i } : s));
            } else if (e.t === 'done') {
              setStream((s) => (s ? { ...s, text: s.text, target: Math.max(s.target, e.chars) } : s));
              if (e.warnings.length) notify(e.warnings[0]);
              if (e.demo) notify('当前是演示文本：还没有配置 API Key');
            } else if (e.t === 'error') {
              notify(`生成失败：${e.message}`);
            }
          },
          ctrl.signal,
        );
      } catch (e) {
        if ((e as Error).name !== 'AbortError') notify(`生成中断：${(e as Error).message}`);
      } finally {
        ctrlRef.current = null;
        setBusy(false);
        setStream(null);
        if (sceneId) await loadScene(sceneId);
        if (projectId) await api.tree(projectId).then(setTree).catch(() => undefined);
        // 书架上的章数 / 字数 / 排序都是实时算出来的，写完得让它们跟上
        await refreshBoot();
      }
    },
    [projectId, sceneId, targetWords, boot?.hasKey, loadScene, notify, refreshBoot],
  );

  const submitBrief = useCallback(
    async (text: string) => {
      if (!sceneId || !projectId) return;
      setBusy(true);
      try {
        const r = await api.createTurn(sceneId, { projectId, brief: text, mode, strength, segments, targetWords });
        setPendingTurnId(r.turn.id);
        await loadScene(sceneId);
        setTab('beats');
        if (r.issues.length) notify(r.issues[0]);
        else notify(`解析出 ${r.beats.length} 条要点，确认后开始写`);
      } catch (e) {
        notify(`创建轮次失败：${(e as Error).message}`);
      } finally {
        setBusy(false);
      }
    },
    [sceneId, projectId, mode, strength, segments, targetWords, loadScene, notify],
  );

  /* ------------------------------- 操作 ------------------------------- */

  const pageSize = useMemo(() => {
    const raw = Number(settings?.values['page.bubblesPerPage'] ?? 20);
    return raw === 50 || raw === 100 ? raw : 20;
  }, [settings]);

  const items = useMemo(() => {
    if (!scene) return [];
    return scene.turns
      .map((t) => ({
        turn: t as Turn & { beats: Beat[] },
        prose: scene.blocks.filter((b) => b.turnId === t.id && b.kind === 'prose' && !b.retracted),
        brief: scene.blocks.find((b) => b.id === t.briefBlockId)?.text ?? t.input,
      }))
      .filter((x) => x.prose.length > 0 || !x.turn.accepted);
  }, [scene]);

  /**
   * 正文流：轮次气泡与「资料注入块」按各自在场景里的 idx 混排。
   * 注入块 role='note'，不属于任何一轮；把它并进同一条流，落点选"最前/某块之后"
   * 才能在界面上真的显示出那个位置，而不是全被钉在末尾。
   * turn 项的位置取它第一块 prose 的 idx（空轮排到最后，跟旧行为一致）。
   */
  type FeedTurn = { kind: 'turn'; idx: number; turn: Turn & { beats: Beat[] }; prose: Block[]; brief: string };
  type FeedInject = { kind: 'inject'; idx: number; block: Block };
  const feed = useMemo<(FeedTurn | FeedInject)[]>(() => {
    const turns: FeedTurn[] = items.map((it) => ({
      kind: 'turn',
      idx: it.prose[0]?.idx ?? Number.MAX_SAFE_INTEGER,
      ...it,
    }));
    const injects: FeedInject[] = (scene?.blocks ?? [])
      .filter((b) => b.kind === 'prose' && b.role === 'note' && !b.retracted)
      .map((b) => ({ kind: 'inject', idx: b.idx, block: b }));
    return [...turns, ...injects].sort((a, b) => a.idx - b.idx);
  }, [items, scene]);

  const pageItems = useMemo(() => feed.slice((page - 1) * pageSize, page * pageSize), [feed, page, pageSize]);

  /**
   * 不属于任何一轮的正文块：只有「恢复快照」会造出这种东西。
   * 气泡按轮次取正文，漏掉它等于正文回来了却看不见，所以单独成一张卡，钉在最后一页末尾。
   */
  const orphanProse = useMemo(() => {
    if (!scene) return [];
    const ids = new Set(scene.turns.map((t) => t.id));
    // 注入块（role='note'）已经并进 feed 按落点显示了，不再这儿重复钉一份
    return scene.blocks.filter(
      (b) => b.kind === 'prose' && b.role !== 'note' && !b.retracted && !ids.has(b.turnId ?? ''),
    );
  }, [scene]);

  const lastPage = Math.max(1, Math.ceil(feed.length / pageSize));

  /** MOD 作用域的下拉项：章与场都从当前树里取 */
  const scopeChapters = useMemo(
    () =>
      (tree?.chapters ?? []).map((c, i) => ({
        id: c.id,
        title: c.title || `第 ${i + 1} 章`,
        scenes: c.scenes.map((s, k) => ({ id: s.id, title: s.title || `场 ${k + 1}` })),
      })),
    [tree],
  );

  const sceneChars = useMemo(
    () => (scene?.blocks ?? []).filter((b) => b.kind === 'prose' && !b.retracted).reduce((n, b) => n + Array.from(b.text).length, 0),
    [scene],
  );

  const activeTurn = useMemo(() => {
    if (!scene) return null;
    const id = pendingTurnId ?? scene.turns[scene.turns.length - 1]?.id;
    return scene.turns.find((t) => t.id === id) ?? null;
  }, [scene, pendingTurnId]);

  const accept = async (turnId: string) => {
    await api.accept(turnId);
    if (sceneId) await loadScene(sceneId);
    await refreshBoot();
    // 逐场模式下把这一场标成完成：队列条是"我写到第几场了"的唯一依据
    setPlanRun((r) =>
      r ? { ...r, items: r.items.map((x) => (x.turnId === turnId ? { ...x, done: true } : x)) } : r,
    );
  };

  const discard = async (turnId: string) => {
    await api.discard(turnId);
    if (sceneId) await loadScene(sceneId);
    await refreshBoot();
  };

  const editProse = async (blockId: string) => {
    const b = scene?.blocks.find((x) => x.id === blockId);
    if (!b) return;
    setDialog({
      kind: 'edit',
      blockId,
      spec: {
        title: '改这一段',
        label: '直接改文字，不经过模型',
        value: b.text,
        multiline: true,
        required: true,
        confirmText: '保存',
      },
    });
  };

  const saveEdited = async (blockId: string, text: string) => {
    setDialog(null);
    await api.editBlock(blockId, text);
    if (sceneId) await loadScene(sceneId);
    notify('已改');
  };

  const saveBeats = async (beats: { id: string; text: string; must?: boolean }[]) => {
    if (!activeTurn) return;
    await api.saveBeats(activeTurn.id, beats);
    if (sceneId) await loadScene(sceneId);
    notify('要点已保存，重跑会用它');
  };

  const createProject = async (title: string, brief = '') => {
    const name = title.trim();
    if (!name) return;
    setDialog(null);
    try {
      const r = await api.createProject(name);
      await loadBoot();
      await openProject(r.project.id);
      if (brief) setSeed(brief);
      notify(`《${name}》建好了，写下这一场要发生什么`);
    } catch (e) {
      notify(`新建失败：${(e as Error).message}`);
    }
  };

  const askNewProject = () => {
    setDialog({
      kind: 'new',
      spec: { title: '新建作品', label: '书名', value: '无题', required: true, confirmText: '建书' },
    });
  };

  const addChapter = async (title?: string) => {
    if (!projectId) return;
    setDialog(null);
    try {
      const r = await api.addChapter(projectId, title?.trim() || undefined);
      setTree(await api.tree(projectId));
      await loadScene(r.scene.id);
    } catch (e) {
      notify(`加章失败：${(e as Error).message}`);
    }
  };

  const askAddChapter = () => {
    setDialog({
      kind: 'chapter',
      spec: {
        title: '新增一章',
        label: '章节名（可留空，自动编号）',
        hint: '每章会带一个空场景，光标直接落在正文处。',
        confirmText: '加一章',
      },
    });
  };

  /**
   * 导出。`id` 是参数而不是闭包里的 projectId：书架右键菜单也要能导出，
   * 而那时候人还没进任何一本书。
   */
  const runExport = async (id: string, req: ExportRequest) => {
    if (!id) return;
    setExportBusy(true);
    try {
      const epub = req.format === 'epub';
      const { blob, name } = await api.exportProject(id, req.format, {
        indent: !epub && req.indent,
        template: epub ? req.template : undefined,
        author: epub ? req.author : undefined,
        sceneHeadings: epub && req.sceneHeadings,
      });
      saveBlob(blob, name);
      notify(`已导出 ${name}`);
      setExportFor(null);
    } catch (e) {
      notify(`导出失败：${(e as Error).message}`);
    } finally {
      setExportBusy(false);
    }
  };

  /** 书架右键里的快捷导出：不问格式，直接走默认排版 */
  const exportAs = (id: string, fmt: 'md' | 'txt') =>
    void runExport(id, { format: fmt, indent: false, template: '', author: '', sceneHeadings: false });

  /** 整本打包成 .inkdesk：正文、轮次、设定、记忆、MOD、存档一起走 */
  const exportPackage = async (id: string) => {
    if (!id) return;
    try {
      const { package: pkg, name } = await api.exportPackage(id);
      saveBlob(new Blob([JSON.stringify(pkg)], { type: 'application/json' }), name);
      notify(`已导出 ${name}`);
    } catch (e) {
      notify(`导出失败：${(e as Error).message}`);
    }
  };

  const importPackage = async (file: File) => {
    try {
      const pkg = JSON.parse(await file.text()) as unknown;
      const r = await api.importPackage(pkg as never);
      await refreshBoot();
      notify(`已导入《${r.project.title}》，在书架里打开它`);
    } catch (e) {
      notify(`导入失败：${(e as Error).message}`);
    }
  };

  const saveSetting = async (key: string, value: unknown) => {
    // 全局作用域在书架上也能改；本书作用域必须有当前作品
    if (settingsScope === 'project' && !projectId) return;
    const s = await api.saveSettings(settingsScope, projectId ?? '', { [key]: value });
    setSettings(s);
    if (key === 'generate.targetWords' && typeof value === 'number') setTargetWords(value);
  };

  const resetSetting = async (key: string) => {
    if (settingsScope === 'project' && !projectId) return;
    const s = await api.saveSettings(settingsScope, projectId ?? '', { [key]: undefined });
    setSettings(s);
  };

  /** 提供商增删改之后，书架上那个「已配模型」状态点要跟着变 */
  const onProvidersChanged = () => {
    void loadBoot().catch(() => undefined);
    void loadModels(projectId ?? undefined);
  };

  /* ------------------------------ 导入资料 ------------------------------ */

  const importReferenceFile = async (file: File) => {
    if (!projectId) return;
    try {
      const b64 = await new Promise<string>((ok, bad) => {
        const rd = new FileReader();
        rd.onload = () => {
          const r = rd.result as string;
          ok(r.slice(r.indexOf(',') + 1)); // data:...;base64, 前缀去掉
        };
        rd.onerror = () => bad(rd.error ?? new Error('读文件失败'));
        rd.readAsDataURL(file);
      });
      const lower = file.name.toLowerCase();
      const kind = lower.includes('大纲') || lower.includes('outline')
        ? 'outline'
        : lower.includes('前文') || lower.includes('previous')
          ? 'previous'
          : 'reference';
      const r = await api.importReference(projectId, { name: file.name, kind, b64 });
      void loadReferences(projectId);
      setRefDoc({ name: r.doc.name, text: r.doc.text });
      notify(`已导入资料《${r.doc.name}》（${r.doc.chars} 字）`);
    } catch (e) {
      notify(`导入失败：${(e as Error).message}`);
    }
  };

  const openReference = async (id: string) => {
    try {
      const r = await api.reference(id);
      setRefDoc({ name: r.doc.name, text: r.doc.text });
    } catch (e) {
      notify(`打开资料失败：${(e as Error).message}`);
    }
  };

  const removeReference = async (id: string) => {
    if (!projectId) return;
    try {
      await api.deleteReference(id);
      if (refDoc && refDoc.name === references.find((r) => r.id === id)?.name) setRefDoc(null);
      void loadReferences(projectId);
      notify('资料已删除');
    } catch (e) {
      notify(`删除失败：${(e as Error).message}`);
    }
  };

  /** 打开注入对话框：把全文读出来做预览，落点默认"正文最后" */
  const openInjector = async (id: string) => {
    if (!sceneId) {
      notify('先打开一个场景，再注入资料');
      return;
    }
    try {
      const r = await api.reference(id);
      setInjectState({ docId: id, name: r.doc.name, preview: r.doc.text, pos: 'end', busy: false });
    } catch (e) {
      notify(`读取资料失败：${(e as Error).message}`);
    }
  };

  /** 确认注入：pos 是 start / end / after:<blockId>，注入后整场重读 */
  const confirmInject = async () => {
    if (!injectState || !sceneId) return;
    setInjectState({ ...injectState, busy: true });
    try {
      const r = await api.injectReference(injectState.docId, { sceneId, pos: injectState.pos });
      await loadScene(sceneId);
      setInjectState(null);
      notify(`《${injectState.name}》已写成 ${r.blocks.length} 段正文，共 ${r.chars} 字`);
    } catch (e) {
      setInjectState({ ...injectState, busy: false });
      notify(`注入失败：${(e as Error).message}`);
    }
  };

  /** 把注入块移出正文：只删 role='note' 的块，AI 正文服务端会挡回 */
  const removeInjected = async (blockId: string) => {
    try {
      await api.deleteBlock(blockId);
      if (sceneId) await loadScene(sceneId);
      notify('已移出正文');
    } catch (e) {
      notify(`移出失败：${(e as Error).message}`);
    }
  };

  /** 框选了一段资料正文：把这段交给对话框改，确认后走块内 splice */
  const editSelection = () => {
    if (!grab?.blockId || grab.start === null || grab.end === null) {
      notify('先在资料正文里框选一句话');
      return;
    }
    const { blockId, start, end, text } = grab;
    setGrab(null);
    window.getSelection()?.removeAllRanges();
    setDialog({
      kind: 'splice',
      blockId,
      start,
      end,
      spec: {
        title: '改选中的这段',
        label: '只替换框选的这几个字，其余正文不动',
        value: text,
        multiline: true,
        required: false,
        confirmText: '替换',
      },
    });
  };

  /** 框选了一段资料正文：直接删掉选中的字 */
  const deleteSelection = async () => {
    if (!grab?.blockId || grab.start === null || grab.end === null) return;
    const { blockId, start, end } = grab;
    setGrab(null);
    window.getSelection()?.removeAllRanges();
    try {
      await api.spliceBlock(blockId, start, end, '');
      if (sceneId) await loadScene(sceneId);
      notify('已删掉选中的字');
    } catch (e) {
      notify(`删除失败：${(e as Error).message}`);
    }
  };

  /** 对话框确认时：splice 用块内局部替换，edit 用整块替换 */
  const saveSpliced = async (blockId: string, start: number, end: number, value: string) => {
    setDialog(null);
    try {
      await api.spliceBlock(blockId, start, end, value);
      if (sceneId) await loadScene(sceneId);
      notify('已替换');
    } catch (e) {
      notify(`替换失败：${(e as Error).message}`);
    }
  };

  /** 输入框旁换模型：按设置面板当前作用域保存，跟设置里那一处保持同步 */
  const changeModel = (m: string) => {
    setCurrentModel(m);
    void saveSetting('model.model', m).catch((e) => {
      notify(`切换模型失败：${(e as Error).message}`);
      void loadModels(projectId ?? undefined);
    });
  };

  const openSettings = useCallback(() => {
    setSettingsOpen(true);
    // 面板可能从书架直接打开，那时还没读过设置
    void loadSettings(projectId ?? undefined).catch((e) => notify(`读设置失败：${(e as Error).message}`));
  }, [loadSettings, notify, projectId]);

  /* ------------------------------- 渲染 ------------------------------- */

  if (!boot) return <div className="empty">正在打开墨台…</div>;

  const settingsNode = (
    <SettingsDialog
      open={settingsOpen}
      onClose={() => setSettingsOpen(false)}
      settings={settings}
      spec={boot.settingsSpec}
      hasProject={Boolean(projectId)}
      scope={settingsScope}
      onScope={setSettingsScope}
      onSaveSetting={(k, v) => void saveSetting(k, v)}
      onResetSetting={(k) => void resetSetting(k)}
      hasKey={boot.hasKey}
      onProvidersChanged={onProvidersChanged}
      projectId={projectId ?? undefined}
      dataDir={boot.dataDir}
    />
  );

  const unlockNode = unlockId ? (
    <PromptDialog
      spec={{
        title: `《${boot.projects.find((p) => p.id === unlockId)?.title ?? '这本书'}》上着锁`,
        label: '输入口令',
        secret: true,
        placeholder: '口令',
        required: true,
        confirmText: '打开',
        busy: unlockBusy,
        error: unlockErr,
        hint: '解开后两小时内不用再输。',
      }}
      onCancel={() => {
        setUnlockId(null);
        setUnlockErr('');
      }}
      onConfirm={(v) => void doUnlock(v)}
    />
  ) : null;

  const purgeNode = purgeAsk ? (
    <PromptDialog
      spec={{
        title: `彻底删除《${purgeAsk.title}》`,
        label: '这本上着锁，输入口令',
        secret: true,
        placeholder: '口令',
        required: true,
        confirmText: '彻底删除',
        busy: trashBusy,
        error: purgeErr,
        hint: '这一步删掉就找不回来了，存档、设定、记忆一起没。',
      }}
      onCancel={() => {
        setPurgeAsk(null);
        setPurgeErr('');
      }}
      onConfirm={(v) => void purgeTrash(purgeAsk.id, purgeAsk.title, v)}
    />
  ) : null;

  const archiveNode = snapOpen ? (
    <SnapshotDialog
      snapshots={snapshots}
      busy={snapBusy}
      diff={snapDiff}
      onClose={() => {
        setSnapOpen(false);
        setSnapDiff(null);
      }}
      onNew={() => void newSnapshot()}
      onDiff={(id) => void diffSnapshot(id)}
      onRestore={(id) => void restoreSnapshot(id)}
      onDelete={(id) => void delSnapshot(id)}
    />
  ) : null;

  const trashNode = trashOpen ? (
    <TrashDialog
      projects={trashList}      storage={storage}
      busy={trashBusy}
      onClose={() => setTrashOpen(false)}
      onRestore={(id) => void restoreTrash(id)}
      onPurge={askPurge}
    />
  ) : null;

  const agentNode = agentOpen ? (
    <AgentDialog
      chapterTitle={
        tree?.chapters.find((c) => c.id === currentChapterId)?.title?.trim() ||
        `第 ${(tree?.chapters.findIndex((c) => c.id === currentChapterId) ?? 0) + 1} 章`
      }
      busy={agentBusy}
      error={agentErr}
      onClose={() => setAgentOpen(false)}
      onStart={(o) => void startAgent(o)}
    />
  ) : queueOpen ? (
    <AgentQueue
      jobs={agentJobs}
      selectedId={agentJobId}
      busyId={agentBusyId}
      diffs={agentDiffs}
      onSelect={setAgentJobId}
      onClose={() => setQueueOpen(false)}
      onNew={() => {
        setAgentErr('');
        setAgentOpen(true);
      }}
      onCancel={(id) => void agentAct(id, api.cancelAgentJob, '已取消')}
      onResume={(id) => void agentAct(id, api.resumeAgentJob, '已续跑：只做没做完的步骤')}
      onAccept={(id) => void agentAct(id, api.acceptAgentJob, '已接受这一章')}
      onReject={(id) => void agentAct(id, api.rejectAgentJob, '已整章退回，回退点在「存档」里')}
      onDiff={(id) => void toggleAgentDiff(id)}
    />
  ) : null;

  const batchNode = batchList ? (
    <BatchProposals
      proposals={batchList.proposals}
      skipped={batchList.skipped}
      busy={batchBusy}
      onAccept={(p) => void acceptBatch([p])}
      onAcceptAll={() => void acceptBatch(batchList.proposals.filter((p) => p.changed))}
      onClose={() => setBatchList(null)}
    />
  ) : batchOpen ? (
    <BatchDialog
      chapterTitle={
        tree?.chapters.find((c) => c.id === currentChapterId)?.title?.trim() ||
        `第 ${(tree?.chapters.findIndex((c) => c.id === currentChapterId) ?? 0) + 1} 章`
      }
      busy={batchBusy}
      error={batchErr}
      onClose={() => setBatchOpen(false)}
      onRun={(a) => void runBatch(a)}
    />
  ) : null;

  const castNode = castResult ? (
    <CastResult candidates={castResult} busy={castBusy} onPick={(id) => void pickCast(id)} onClose={() => setCastResult(null)} />
  ) : castOpen ? (
    <CastDialog busy={castBusy} error={castErr} onClose={() => setCastOpen(false)} onRun={(o) => void runCast(o)} />
  ) : null;

  const styleNode = styleOpen ? (
    <StyleDialog
      loading={styleLoading}
      error={styleErr}
      style={styleData}
      busy={styleBusy}
      onClose={() => setStyleOpen(false)}
      onSave={(v) => void saveStyleMod(v)}
    />
  ) : null;

  const stCardNode = stCard ? (
    <StCardDialog
      card={stCard}
      fileName={stCardFile}
      busy={stCardBusy}
      error={stCardErr}
      onClose={() => setStCard(null)}
      onSubmit={(v) => void saveCard(v)}
    />
  ) : null;

  const exportNode = exportFor ? (
    <ExportDialog
      title={exportFor.title}
      busy={exportBusy}
      onClose={() => setExportFor(null)}
      onExport={(req) => void runExport(exportFor.id, req)}
    />
  ) : null;

  if (route === 'shelf' || !projectId) {
    return (
      <>
        <HomePage
          projects={boot.projects}
          hasKey={boot.hasKey}
          dataDir={boot.dataDir}
          onOpen={(id) => void openProject(id)}
          onCreate={(t, b) => void createProject(t, b)}
          onExport={(id, fmt) => exportAs(id, fmt)}
          onExportDialog={(p) => setExportFor({ id: p.id, title: p.title })}
          onExportPackage={(id) => void exportPackage(id)}
          onImportPackage={(f) => void importPackage(f)}
          onRefresh={refreshBoot}
          onSettings={openSettings}
          onTrash={() => void openTrash()}
          notify={notify}
        />
        {settingsNode}
        {unlockNode}
        {trashNode}
        {purgeNode}
        {exportNode}
        {toast && <div className="toast">{toast}</div>}
      </>
    );
  }

  const allProse = (scene?.blocks ?? []).filter((b) => b.kind === 'prose' && !b.retracted);

  /**
   * 对话框头像上的名字：当前章角色状态里的第一位。
   * 没有角色状态就不画头像——对话框没有说话人，尾巴指向空气会很怪。
   */
  const speaker = memory?.current.characters[0]?.name ?? null;

  /** 整站的强调色跟着当前这本书走；正文区不吃这个色 */
  const accent = tree?.project ? accentOf(tree.project.title, tree.project.accent) : 'red';

  return (
    <div className={`app ${planRun ? 'with-plan' : ''}`} data-accent={accent}>
      <TopBar
        project={tree?.project ?? null}
        view={view}
        onView={setView}
        budget={pipeline}
        onExport={() => {
          if (projectId) setExportFor({ id: projectId, title: tree?.project.title ?? '' });
        }}
        onSettings={openSettings}
        onShelf={() => setRoute('shelf')}
        hasKey={boot.hasKey}
        onPlan={openPlan}
        agentRunning={agentJobs.filter((j) => j.status === 'running' || j.status === 'queued').length}
        onAgent={() => {
          void loadJobs().catch(() => undefined);
          setQueueOpen(true);
        }}
        onCast={() => {
          if (!sceneId) {
            notify('先打开一场');
            return;
          }
          setCastErr('');
          setCastOpen(true);
        }}
        issueCount={issues.filter((i) => i.level === 1).length}
        onArchive={() => void openSnapshots()}
        onReview={openReview}
        onHealth={() => {
          setHealthOpen(true);
          setHealthBusy(true);
          if (projectId) void loadHealth(projectId, sceneId).finally(() => setHealthBusy(false));
        }}
      />

      {planRun && (
        <PlanBar
          items={planRun.items}
          idx={planRun.idx}
          busy={busy}
          onJump={(i) => void jumpPlan(i)}
          onGenerate={runPlanned}
          onExit={() => setPlanRun(null)}
        />
      )}

      <div className="main">
        <LeftRail
          tree={tree}
          currentSceneId={sceneId}
          onShelf={() => setRoute('shelf')}
          onAddChapter={askAddChapter}
          onOpenScene={(id) => void loadScene(id)}
          references={references}
          onImportReference={() => refFileRef.current?.click()}
          onOpenReference={(id) => void openReference(id)}
          onDeleteReference={(id) => void removeReference(id)}
          onInjectReference={(id) => void openInjector(id)}
        />

        <main className="canvas">
          <div className="canvas-inner">
            {view === 'bubble' ? (
              <>
                {page > 1 && feed[(page - 1) * pageSize - 1] && (
                  <div className="seam">
                    承接上一页：
                    {(() => {
                      const prev = feed[(page - 1) * pageSize - 1];
                      const t = prev?.kind === 'turn' ? prev.prose[0]?.text : prev?.kind === 'inject' ? prev.block.text : '';
                      return t?.slice(-120) ?? '';
                    })()}
                  </div>
                )}
                {pageItems.length === 0 && orphanProse.length === 0 && !stream && (
                  <div style={{ color: 'var(--ink-3)', textAlign: 'center', marginTop: '12vh', lineHeight: 2 }}>
                    这一页还是空的。
                    <br />
                    在下面写一句概要：他推门进去，问起那把剑。师父不答。
                  </div>
                )}
                {pageItems.map((it) =>
                  it.kind === 'inject' ? (
                    <InjectedProse
                      key={it.block.id}
                      block={it.block}
                      onDelete={(id) => void removeInjected(id)}
                    />
                  ) : (
                    <BubbleCard
                      key={it.turn.id}
                      turn={it.turn}
                      prose={it.prose}
                      brief={it.brief}
                      speaker={speaker}
                      onAccept={() => void accept(it.turn.id)}
                      onDiscard={() => void discard(it.turn.id)}
                      onRegenerate={() => void run(it.turn.id)}
                      onEditProse={(id) => void editProse(id)}
                    />
                  ),
                )}
                {page === lastPage && orphanProse.length > 0 && (
                  <RestoredProse blocks={orphanProse} onEdit={(id) => void editProse(id)} />
                )}
                {stream && (
                  <StreamingCard
                    text={stream.text}
                    chars={stream.chars}
                    target={stream.target}
                    seg={stream.seg}
                    total={stream.total}
                    demo={stream.demo}
                    onStop={() => ctrlRef.current?.abort()}
                  />
                )}
              </>
            ) : (
              <div className="prose">
                {allProse.length === 0 && <div style={{ color: 'var(--ink-3)' }}>还没有成稿。</div>}
                {allProse.flatMap((b) =>
                  b.text
                    .split(/\n{2,}|\n/)
                    .map((s) => s.trim())
                    .filter(Boolean)
                    .map((p, i) => <p key={`${b.id}-${i}`}>{p}</p>),
                )}
              </div>
            )}
          </div>
        </main>

        <RightPanel
          tab={tab}
          onTab={setTab}
          beatsTurn={activeTurn}
          onSaveBeats={(b) => void saveBeats(b)}
          pipeline={pipeline}
          lore={lore}
          loreMatchText={loreMatchText}
          loreBusy={loreBusy}
          onNewLore={() => {
            setLoreErr('');
            setLoreDraft(emptyDraft());
          }}
          onEditLore={(e) => {
            setLoreErr('');
            setLoreDraft(draftOf(e));
          }}
          onToggleLore={(e) => void toggleLore(e)}
          onImportCard={(f) => void importCard(f)}
          cardErr={cardErr}
          mods={{
            payload: modsPayload,
            busy: modBusy,
            onNew: () => {
              setModErr('');
              setModDraft(emptyModDraft());
            },
            onEdit: (m) => {
              setModErr('');
              setModDraft(draftOfMod(m));
            },
            onToggle: (m) => void toggleMod(m),
            onMove: (m, dir) => void moveMod(m, dir),
            onDelete: (m) => {
              setModErr('');
              setModDraft(draftOfMod(m));
            },
            onExport: (m) => void exportMod(m),
            onSaveFromConfig: () => {
              setSaveModErr('');
              setSaveModOpen(true);
            },
            onImport: (pkg) => void importMod(pkg),
            onLearnStyle: openStyle,
            onKeepOnly: (keepId, dropIds) => void keepOnlyMod(keepId, dropIds),
          }}
          memory={memory}
          sceneId={sceneId}
          onAddState={async (v) => {
            if (!projectId || !sceneId) return;
            try {
              await api.addState(projectId, { sceneId, ...v });
              await loadMemory(projectId, sceneId);
              void loadHealth(projectId, sceneId).catch(() => undefined);
            } catch (e) {
              notify((e as Error).message);
            }
          }}
          onDelState={async (id) => {
            if (!projectId) return;
            try {
              await api.delState(id);
              await loadMemory(projectId, sceneId);
            } catch (e) {
              notify((e as Error).message);
            }
          }}
          onAddThread={async (v) => {
            if (!projectId || !sceneId) return;
            try {
              await api.addThread(projectId, { sceneId, ...v });
              await loadMemory(projectId, sceneId);
              void loadHealth(projectId, sceneId).catch(() => undefined);
            } catch (e) {
              notify((e as Error).message);
            }
          }}
          onThreadStatus={async (t, status) => {
            if (!projectId) return;
            try {
              await api.updateThread(t.id, { status, sceneId: sceneId ?? undefined });
              await loadMemory(projectId, sceneId);
              void loadHealth(projectId, sceneId).catch(() => undefined);
            } catch (e) {
              notify((e as Error).message);
            }
          }}
          onRecomputeSummary={async () => {
            if (!projectId || !sceneId) return;
            try {
              await api.recomputeSummary(sceneId);
              await loadMemory(projectId, sceneId);
              notify('本场摘要已重算');
            } catch (e) {
              notify((e as Error).message);
            }
          }}
          onOpenScene={(sid) => void loadScene(sid)}
          onSettings={openSettings}
        />
      </div>

      <div>
        {view === 'bubble' && (
          <PageFooter
            page={page}
            total={items.length}
            size={pageSize}
            onPage={setPage}
            onSize={(n) => void saveSetting('page.bubblesPerPage', String(n))}
            chars={sceneChars}
          />
        )}
        <Composer
          mode={mode}
          onMode={setMode}
          strength={strength}
          onStrength={setStrength}
          segments={segments}
          onSegments={setSegments}
          targetWords={targetWords}
          onTargetWords={setTargetWords}
          pendingBeats={pendingTurnId ? (activeTurn?.beats.length ?? 0) : null}
          busy={busy}
          model={currentModel}
          models={modelChoices}
          onModel={changeModel}
          seed={seed}
          onSeedUsed={() => setSeed('')}
          onSubmit={(t) => void submitBrief(t)}
          onGenerate={() => pendingTurnId && void run(pendingTurnId)}
          placeholder={
            mode === 'brief'
              ? '这一场要发生什么（一句话或几行都行）…  Ctrl+Enter'
              : '你已经写好的一段正文，让它接着往下写…  Ctrl+Enter'
          }
        />
      </div>

      {dialog && (
        <PromptDialog
          spec={dialog.spec}
          onCancel={() => setDialog(null)}
          onConfirm={(v) => {
            if (dialog.kind === 'new') void createProject(v);
            else if (dialog.kind === 'chapter') void addChapter(v);
            else if (dialog.kind === 'splice') void saveSpliced(dialog.blockId, dialog.start, dialog.end, v);
            else void saveEdited(dialog.blockId, v);
          }}
        />
      )}

      <input
        ref={refFileRef}
        type="file"
        accept=".docx,.txt"
        style={{ display: 'none' }}
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) void importReferenceFile(f);
          e.target.value = '';
        }}
      />
      {refDoc && (
        <div className="mask" onMouseDown={(e) => e.target === e.currentTarget && setRefDoc(null)}>
          <div className="dialog ref-view" role="dialog" aria-modal="true">
            <div className="dialog-title">资料 · {refDoc.name}</div>
            <pre className="ref-view-body">{refDoc.text}</pre>
            <div className="dialog-actions">
              <button className="ghost" onClick={() => setRefDoc(null)}>
                关闭
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 资料注入正文：选落点，确认后写成一段段可编辑的正文 */}
      {injectState && (
        <div className="mask" onMouseDown={(e) => e.target === e.currentTarget && !injectState.busy && setInjectState(null)}>
          <div className="dialog inject-view" role="dialog" aria-modal="true">
            <div className="dialog-title">注入正文 · {injectState.name}</div>
            <div className="inject-preview">
              <div className="inject-label">这份资料的开头</div>
              <pre className="ref-view-body">{injectState.preview.slice(0, 600)}</pre>
            </div>
            <label className="inject-field">
              <span>插到哪里</span>
              <select
                value={injectState.pos}
                disabled={injectState.busy}
                onChange={(e) => setInjectState({ ...injectState, pos: e.target.value })}
              >
                <option value="end">正文最后（接着它继续写）</option>
                <option value="start">正文最前面</option>
                {(scene?.blocks ?? [])
                  .filter((b) => b.kind === 'prose' && !b.retracted)
                  .map((b) => (
                    <option key={b.id} value={`after:${b.id}`}>
                      在这一段之后：{b.text.slice(0, 18).replace(/\s+/g, ' ')}…
                    </option>
                  ))}
              </select>
            </label>
            <p className="inject-hint">注入后是普通正文：能直接改、能移出，模型会把它当已经写好的上文。</p>
            <div className="dialog-actions">
              <button className="ghost" disabled={injectState.busy} onClick={() => setInjectState(null)}>
                取消
              </button>
              <button className="primary" disabled={injectState.busy} onClick={() => void confirmInject()}>
                {injectState.busy ? '注入中…' : '注入正文'}
              </button>
            </div>
          </div>
        </div>
      )}

      {settingsNode}
      {unlockNode}
      {archiveNode}
      {purgeNode}
      {exportNode}
      {agentNode}
      {castNode}
      {batchNode}
      {styleNode}
      {stCardNode}

      {/* 正文里选中一段：改写四档 + 存为设定 */}
      <SelectionGrab
        enabled={Boolean(projectId) && !settingsOpen && !loreDraft && !proposal && !reviewOpen && !styleOpen && !stCard}
        onGrab={(pos) => setGrab(pos)}
      />
      {grab && (
        <SelectionToolbar
          x={grab.x}
          y={grab.y}
          busy={rewriteBusy}
          blockId={grab.blockId}
          injected={grab.injected}
          onRewrite={(action) => void runRewrite(action)}
          onEditSelection={editSelection}
          onDeleteSelection={() => void deleteSelection()}
          onSaveLore={() => {
            setLoreErr('');
            setLoreDraft(draftFromSelection(grab.text));
            setGrab(null);
            window.getSelection()?.removeAllRanges();
          }}
          onClose={() => setGrab(null)}
        />
      )}

      {proposal && (
        <RewriteDialog
          proposal={proposal}
          busy={rewriteBusy}
          onAccept={() => void acceptProposal()}
          onDiscard={() => setProposal(null)}
        />
      )}

      {reviewOpen && (
        <ReviewDialog
          issues={review.issues}
          by={review.by}
          note={review.note}
          loading={reviewBusy}
          onClose={() => setReviewOpen(false)}
          onFix={fixIssue}
          onBatch={() => {
            setReviewOpen(false);
            setBatchErr('');
            setBatchOpen(true);
          }}
        />
      )}

      {planOpen && (
        <ChapterPlanDialog
          busy={planBusy}
          error={planErr}
          items={planDraft?.items ?? null}
          note={planDraft?.note ?? ''}
          by={planDraft?.by ?? null}
          onPlan={(input) => void planChapter(input)}
          onApply={(items, words) => void applyPlan(items, words)}
          onChange={(items) => setPlanDraft((d) => (d ? { ...d, items } : d))}
          onCancel={() => {
            setPlanOpen(false);
            setPlanDraft(null);
            setPlanErr('');
          }}
        />
      )}

      {healthOpen && (
        <HealthDialog
          issues={issues}
          loading={healthBusy}
          onClose={() => setHealthOpen(false)}
          onFix={(issue) => {
            // 只做"点一下就能补救"的两种：收线、打开对应面板
            if (issue.kind === 'thread-overdue' && issue.ref) {
              void api
                .updateThread(issue.ref.id, { status: 'resolved', sceneId: sceneId ?? undefined })
                .then(() => {
                  if (projectId) {
                    void loadMemory(projectId, sceneId);
                    void loadHealth(projectId, sceneId);
                  }
                  notify('已标记为已收');
                })
                .catch((e) => notify((e as Error).message));
              return;
            }
            setHealthOpen(false);
            setTab(issue.ref?.type === 'lore' ? 'lore' : 'memory');
          }}
        />
      )}

      {loreDraft && (
        <LoreDialog
          draft={loreDraft}
          busy={loreBusy}
          error={loreErr}
          onChange={setLoreDraft}
          onSubmit={() => void saveLore()}
          onDelete={loreDraft.id ? () => void removeLore() : undefined}
          onCancel={() => setLoreDraft(null)}
        />
      )}

      {modDraft && (
        <ModDialog
          draft={modDraft}
          busy={modBusy}
          error={modErr}
          chapters={scopeChapters}
          onChange={setModDraft}
          onSubmit={() => void saveMod()}
          onDelete={modDraft.id ? () => void removeMod() : undefined}
          onCancel={() => setModDraft(null)}
        />
      )}

      {saveModOpen && (
        <SaveModDialog
          busy={modBusy}
          error={saveModErr}
          onSubmit={(v) => void saveModFromConfig(v)}
          onCancel={() => setSaveModOpen(false)}
        />
      )}

      {toast && <div className="toast">{toast}</div>}
    </div>
  );
}

