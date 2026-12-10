import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Project, Strength, Turn, Beat } from '../shared/types.js';
import type { TurnEvent } from '../shared/events.js';
import { api, streamGenerate, type PipelinePayload, type ScenePayload, type SettingsPayload, type TreeChapter } from './api.js';
import { BubbleCard, Composer, LeftRail, PageFooter, RightPanel, StreamingCard, TopBar } from './ui.js';

interface Boot {
  projects: (Project & { chapterCount: number })[];
  hasKey: boolean;
  settingsSpec: {
    key: string;
    label: string;
    group: string;
    kind: string;
    options?: readonly string[];
    min?: number;
    max?: number;
    step?: number;
    hint?: string;
  }[];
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
  const [projectId, setProjectId] = useState<string | null>(null);
  const [tree, setTree] = useState<{ project: Project; chapters: TreeChapter[] } | null>(null);
  const [sceneId, setSceneId] = useState<string | null>(null);
  const [scene, setScene] = useState<ScenePayload | null>(null);
  const [settings, setSettings] = useState<SettingsPayload | null>(null);
  const [settingsScope, setSettingsScope] = useState<'app' | 'project'>('app');

  const [view, setView] = useState<'bubble' | 'prose'>('bubble');
  const [page, setPage] = useState(1);
  const [tab, setTab] = useState<'beats' | 'pipeline' | 'settings'>('beats');
  const [pipeline, setPipeline] = useState<PipelinePayload | null>(null);

  const [mode, setMode] = useState<'brief' | 'prose'>('brief');
  const [strength, setStrength] = useState<Strength>('balanced');
  const [segments, setSegments] = useState<1 | 2 | 3>(1);
  const [targetWords, setTargetWords] = useState(5000);

  const [pendingTurnId, setPendingTurnId] = useState<string | null>(null);
  const [stream, setStream] = useState<StreamState | null>(null);
  const [busy, setBusy] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const ctrlRef = useRef<AbortController | null>(null);

  const notify = useCallback((msg: string) => {
    setToast(msg);
    setTimeout(() => setToast((t) => (t === msg ? null : t)), 3200);
  }, []);

  /* ------------------------------- 加载 ------------------------------- */

  const loadBoot = useCallback(async () => {
    const b = await api.bootstrap();
    setBoot(b);
    return b;
  }, []);

  const loadSettings = useCallback(async (pid: string) => {
    const s = await api.settings(pid);
    setSettings(s);
    const tw = s.values['generate.targetWords'];
    if (typeof tw === 'number') setTargetWords(tw);
    return s;
  }, []);

  const loadScene = useCallback(async (sid: string) => {
    const p = await api.scene(sid);
    setScene(p);
    setSceneId(sid);
    return p;
  }, []);

  const openProject = useCallback(
    async (pid: string) => {
      const t = await api.tree(pid);
      setTree(t);
      setProjectId(pid);
      setPendingTurnId(null);
      setPage(1);
      await loadSettings(pid);
      const first = t.chapters.flatMap((c) => c.scenes)[0];
      if (first) await loadScene(first.id);
      else {
        const made = await api.addChapter(pid);
        await loadScene(made.scene.id);
        setTree(await api.tree(pid));
      }
    },
    [loadScene, loadSettings],
  );

  useEffect(() => {
    (async () => {
      const b = await loadBoot();
      if (b.projects[0]) await openProject(b.projects[0].id);
    })().catch((e) => notify(`加载失败：${(e as Error).message}`));
  }, [loadBoot, openProject, notify]);

  useEffect(() => {
    if (!projectId) return;
    (async () => {
      const p = await api.pipeline(projectId, sceneId ?? '', pendingTurnId ?? undefined).catch(() => null);
      setPipeline(p);
    })();
  }, [projectId, sceneId, pendingTurnId, scene?.blocks.length]);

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
      }
    },
    [projectId, sceneId, targetWords, boot?.hasKey, loadScene, notify],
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

  const pageItems = useMemo(() => items.slice((page - 1) * pageSize, page * pageSize), [items, page, pageSize]);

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
  };

  const discard = async (turnId: string) => {
    await api.discard(turnId);
    if (sceneId) await loadScene(sceneId);
  };

  const editProse = async (blockId: string) => {
    const b = scene?.blocks.find((x) => x.id === blockId);
    if (!b) return;
    const next = window.prompt('直接改这段（不经过模型）：', b.text);
    if (next === null || next === b.text) return;
    await api.editBlock(blockId, next);
    if (sceneId) await loadScene(sceneId);
  };

  const saveBeats = async (beats: { id: string; text: string; must?: boolean }[]) => {
    if (!activeTurn) return;
    await api.saveBeats(activeTurn.id, beats);
    if (sceneId) await loadScene(sceneId);
    notify('要点已保存，重跑会用它');
  };

  const createProject = async () => {
    const title = window.prompt('书名', '无题');
    if (!title) return;
    const r = await api.createProject(title);
    await loadBoot();
    await openProject(r.project.id);
  };

  const addChapter = async () => {
    if (!projectId) return;
    const title = window.prompt('章节名（可留空）', '');
    const r = await api.addChapter(projectId, title || undefined);
    setTree(await api.tree(projectId));
    await loadScene(r.scene.id);
  };

  const exportAs = (fmt: 'md' | 'txt') => {
    if (!projectId) return;
    window.open(`/api/projects/${projectId}/export?format=${fmt}`, '_blank');
  };

  const saveSetting = async (key: string, value: unknown) => {
    if (!projectId) return;
    const s =
      settingsScope === 'app'
        ? await api.saveSettings('app', projectId, { [key]: value })
        : await api.saveSettings('project', projectId, { [key]: value });
    setSettings(s);
    if (key === 'generate.targetWords' && typeof value === 'number') setTargetWords(value);
  };

  const resetSetting = async (key: string) => {
    if (!projectId) return;
    const s = await api.saveSettings(settingsScope, projectId, { [key]: undefined });
    setSettings(s);
  };

  const saveKey = async (k: string) => {
    await api.saveKey(k);
    const b = await loadBoot();
    notify(b.hasKey ? 'Key 已保存' : 'Key 已清空');
  };

  /* ------------------------------- 渲染 ------------------------------- */

  if (!boot) return <div className="empty">正在打开墨台…</div>;

  if (!boot.projects.length) {
    return (
      <div className="empty">
        <h1>墨台</h1>
        <p>
          本地优先的长篇小说写作客户端。
          <br />
          你写一句概要，它写成一章正文；要点先摆出来给你改。
        </p>
        <button className="primary" onClick={createProject}>
          新建第一部作品
        </button>
        {toast && <div className="toast">{toast}</div>}
      </div>
    );
  }

  const allProse = (scene?.blocks ?? []).filter((b) => b.kind === 'prose' && !b.retracted);

  return (
    <div className="app">
      <TopBar
        project={tree?.project ?? null}
        view={view}
        onView={setView}
        budget={pipeline}
        onExport={exportAs}
        onSettings={() => setTab('settings')}
        hasKey={boot.hasKey}
      />

      <div className="main">
        <LeftRail
          projects={boot.projects}
          currentProjectId={projectId}
          tree={tree}
          currentSceneId={sceneId}
          onOpenProject={(id) => void openProject(id)}
          onCreateProject={createProject}
          onAddChapter={addChapter}
          onOpenScene={(id) => void loadScene(id)}
        />

        <main className="canvas">
          <div className="canvas-inner">
            {view === 'bubble' ? (
              <>
                {page > 1 && items[(page - 1) * pageSize - 1] && (
                  <div className="seam">
                    承接上一页：{items[(page - 1) * pageSize - 1].prose[0]?.text.slice(-120) ?? ''}
                  </div>
                )}
                {pageItems.length === 0 && !stream && (
                  <div style={{ color: 'var(--ink-3)', textAlign: 'center', marginTop: '12vh', lineHeight: 2 }}>
                    这一页还是空的。
                    <br />
                    在下面写一句概要：他推门进去，问起那把剑。师父不答。
                  </div>
                )}
                {pageItems.map((it) => (
                  <BubbleCard
                    key={it.turn.id}
                    turn={it.turn}
                    prose={it.prose}
                    brief={it.brief}
                    onAccept={() => void accept(it.turn.id)}
                    onDiscard={() => void discard(it.turn.id)}
                    onRegenerate={() => void run(it.turn.id)}
                    onEditProse={(id) => void editProse(id)}
                  />
                ))}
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
          settings={settings}
          settingsSpec={boot.settingsSpec}
          scope={settingsScope}
          onScope={setSettingsScope}
          onSaveSetting={(k, v) => void saveSetting(k, v)}
          onResetSetting={(k) => void resetSetting(k)}
          hasKey={boot.hasKey}
          onSaveKey={(k) => void saveKey(k)}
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
          onSubmit={(t) => void submitBrief(t)}
          onGenerate={() => pendingTurnId && void run(pendingTurnId)}
          placeholder={
            mode === 'brief'
              ? '这一场要发生什么（一句话或几行都行）…  Ctrl+Enter'
              : '你已经写好的一段正文，让它接着往下写…  Ctrl+Enter'
          }
        />
      </div>

      {toast && <div className="toast">{toast}</div>}
    </div>
  );
}

