import { useEffect, useRef, useState } from 'react';
import { api, type DataDirChange, type DataDirPayload, type DataDirTarget } from './api.js';
import { fmtBytes, isDesktop, pickDir } from './desktop.js';

/**
 * 更改存储位置。
 *
 * 三句话必须让人在点下去之前就看明白：
 *   ① **只复制，不搬动**——旧位置一个字节都不删，反悔了直接改回去；
 *   ② **重启才生效**——引擎手里攥着已打开的库，热切换是自找麻烦；
 *   ③ **指向已有的库是另一回事**——那是换一座库，不是搬家，界面上必须说清楚。
 *
 * 目标目录边敲边探测（只读，不建目录不写文件）：空目录 → 复制；已有库 → 指向；
 * 放不下、互相包含、就是当前位置 → 直接拦掉，不给点。
 */

export function DataDirDialog(props: {
  onClose: () => void;
  /** 改完把最新的状态回传给设置页，让它把"下次启动后使用"那条显示出来 */
  onChanged: (p: DataDirPayload) => void;
}) {
  const [info, setInfo] = useState<DataDirPayload | null>(null);
  const [target, setTarget] = useState('');
  const [probe, setProbe] = useState<DataDirTarget | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [done, setDone] = useState<DataDirChange | null>(null);
  const [restarting, setRestarting] = useState(false);
  const timer = useRef<number | null>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') props.onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [props]);

  useEffect(() => {
    let alive = true;
    api
      .dataDir()
      .then((p) => alive && setInfo(p))
      .catch((e: Error) => alive && setErr(e.message));
    return () => {
      alive = false;
    };
  }, []);

  /** 边敲边探测：停手 400 毫秒才问一次，别每敲一个字都去扫一遍磁盘 */
  useEffect(() => {
    if (timer.current) window.clearTimeout(timer.current);
    const t = target.trim();
    if (!t) {
      setProbe(null);
      return;
    }
    timer.current = window.setTimeout(() => {
      api
        .inspectDataDir(t)
        .then((r) => setProbe(r.info))
        .catch((e: Error) => setErr(e.message));
    }, 400);
    return () => {
      if (timer.current) window.clearTimeout(timer.current);
    };
  }, [target]);

  const locked = info?.locked ?? false;
  const mode = probe?.mode ?? 'blocked';
  const canGo = !locked && !busy && (mode === 'copy' || mode === 'point') && !info?.pending;

  const submit = async () => {
    if (mode !== 'copy' && mode !== 'point') return;
    setBusy(true);
    setErr('');
    try {
      const r = await api.changeDataDir(target.trim(), mode);
      setDone(r.result);
      setInfo(r);
      props.onChanged(r);
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const restart = async () => {
    setRestarting(true);
    try {
      await api.restartApp();
    } catch (e) {
      setRestarting(false);
      setErr((e as Error).message);
    }
  };

  return (
    <div className="mask" onMouseDown={(e) => e.target === e.currentTarget && props.onClose()}>
      <div className="dialog datadir" role="dialog" aria-modal="true">
        <div className="dialog-title">更改存储位置</div>

        {done ? (
          <>
            <div className="datadir-done">
              {done.mode === 'copy'
                ? `作品库已经复制到新位置（${done.files} 个文件，${fmtBytes(done.bytes)}，${done.projects} 本书）。`
                : `已经指向那座已有的作品库（${done.projects} 本书）。`}
            </div>
            <div className="datadir-note">
              <b>重启墨台之后才会用新位置。</b>在那之前，界面读写还是旧库。
            </div>
            <div className="dialog-label">新位置（重启后生效）</div>
            <div className="set-path">
              <code>{done.dataDir}</code>
            </div>
            <div className="dialog-label">旧位置（一个字都没动）</div>
            <div className="set-path">
              <code>{done.previous}</code>
            </div>
            <div className="dialog-hint">
              确认新位置能正常打开之后，旧目录可以你自己去删——墨台不会替你删任何东西。
            </div>
            {err && <div className="dialog-error">{err}</div>}
            <div className="dialog-actions">
              <button className="ghost" onClick={props.onClose}>
                知道了
              </button>
              {info?.restartable ? (
                <button className="primary" disabled={restarting} onClick={() => void restart()}>
                  {restarting ? '正在重启…' : '立即重启'}
                </button>
              ) : (
                <span className="dim">当前不是桌面版：请手动关掉再打开墨台</span>
              )}
            </div>
          </>
        ) : (
          <>
            <div className="agent-lead">
              整个作品库就是这一个目录：数据库、封面、备份、导出的文件都在里面。
            </div>

            <div className="dialog-label">现在的位置</div>
            <div className="set-path">
              <code>{info?.dataDir ?? '…'}</code>
            </div>
            {info?.source === 'pointer' && info.pointer?.previous && (
              <div className="dialog-hint">上次是从 {info.pointer.previous} 换过来的。</div>
            )}
            {info?.warning && <div className="notice">{info.warning}</div>}
            {locked && (
              <div className="notice">
                当前作品库由环境变量 INKDESK_DATA 指定，改这里不会生效。要改位置，先去掉这个环境变量。
              </div>
            )}
            {info?.pending && (
              <div className="notice">
                已经改到 {info.pending.dataDir}，重启后生效。现在不能再改一次。
              </div>
            )}

            <div className="dialog-label">换到哪里</div>
            <div className="datadir-row">
              <input
                className="dialog-input"
                value={target}
                disabled={locked}
                placeholder="填一个目录的完整路径，例如 D:\墨台\作品库"
                onChange={(e) => setTarget(e.target.value)}
              />
              {isDesktop() && (
                <button className="ghost" disabled={locked} onClick={() => void pickDir().then((p) => p && setTarget(p))}>
                  浏览…
                </button>
              )}
            </div>

            {probe && (
              <div className={`datadir-probe ${mode}`}>
                <div className="datadir-probe-head">
                  {mode === 'copy' && '复制过去'}
                  {mode === 'point' && '指向已有的库'}
                  {mode === 'blocked' && '这里不行'}
                </div>
                <div className="datadir-probe-reason">{probe.reason}</div>
                {mode === 'copy' && (
                  <div className="datadir-probe-meta">
                    要搬 {fmtBytes(probe.bytes)}
                    {probe.free !== null ? ` · 那个盘还剩 ${fmtBytes(probe.free)}` : ''}
                  </div>
                )}
                {mode === 'point' && probe.projects !== null && (
                  <div className="datadir-probe-meta">
                    那座库：{probe.projects} 本书 · 结构版本 v{probe.userVersion}
                  </div>
                )}
              </div>
            )}

            <div className="dialog-hint">
              旧位置不会删：只是把库复制过去，再记下新位置。反悔了随时能换回来。
              {!isDesktop() && '（浏览器里没有系统对话框，路径直接粘贴即可。）'}
            </div>
            {err && <div className="dialog-error">{err}</div>}

            <div className="dialog-actions">
              <button className="ghost" onClick={props.onClose}>
                取消
              </button>
              <button className="primary" disabled={!canGo} onClick={() => void submit()}>
                {busy
                  ? mode === 'copy'
                    ? '正在复制…'
                    : '正在切换…'
                  : mode === 'copy'
                    ? '复制过去'
                    : mode === 'point'
                      ? '换成那座库'
                      : '先填一个能用的目录'}
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
