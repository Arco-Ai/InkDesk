import { useEffect, useState } from 'react';
import type { StylePayload } from './api.js';

/**
 * 学文风：把这本书已经写出来的正文统计成一张卡，再落成一段可编辑的提示词。
 *
 * 这个面板有一条界线必须写在脸上：它统计的是**量得出来**的东西——
 * 句长、段长、对白密度、标点习惯。它说不了"好不好"，也说不清"克制"是什么。
 * 所以提示词那一栏是**可编辑**的：统计给出骨架，作者自己补血肉。
 */

const PUNCT_LABEL: { key: keyof StylePayload['profile']['punct']; label: string }[] = [
  { key: 'comma', label: '逗号' },
  { key: 'period', label: '句号' },
  { key: 'question', label: '问号' },
  { key: 'exclam', label: '感叹号' },
  { key: 'ellipsis', label: '省略号' },
  { key: 'dash', label: '破折号' },
];

export function StyleDialog(props: {
  loading: boolean;
  error: string;
  style: StylePayload | null;
  busy: boolean;
  onClose: () => void;
  onSave: (v: { name: string; desc: string; prompt: string }) => void;
}) {
  const [name, setName] = useState('');
  const [desc, setDesc] = useState('');
  const [prompt, setPrompt] = useState('');

  // 统计结果回来之后才填默认值：不能一上来就用空串盖掉作者改过的字
  useEffect(() => {
    if (!props.style) return;
    setPrompt(props.style.prompt);
    setDesc(props.style.summary);
  }, [props.style]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') props.onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [props]);

  const p = props.style?.profile ?? null;
  const maxBucket = p ? Math.max(1, ...p.sentenceBuckets.map((b) => b.count)) : 1;
  const empty = Boolean(p && p.chars === 0);

  return (
    <div className="mask" onMouseDown={(e) => e.target === e.currentTarget && props.onClose()}>
      <div className="dialog style" role="dialog" aria-modal="true">
        <div className="dialog-title">学文风</div>
        <div className="agent-lead">
          只统计量得出来的东西：句长、段长、对白密度、标点习惯。「好不好」它说不了——那部分你自己补进下面的提示词。
        </div>

        {props.loading && <div className="style-empty">正在读全书的成稿…</div>}
        {props.error && <div className="dialog-error">{props.error}</div>}
        {!props.loading && empty && (
          <div className="style-empty">
            这本书还没有成稿。先写几场再回来——样本太少的话，统计出来的只是噪声。
          </div>
        )}

        {p && !empty && (
          <>
            <div className="style-stats">
              <div className="style-stat">
                <b>{p.chars.toLocaleString()}</b>
                <span>字 · {p.samples} 段</span>
              </div>
              <div className="style-stat">
                <b>{p.avgSentence}</b>
                <span>平均句长</span>
              </div>
              <div className="style-stat">
                <b>{p.avgParagraph}</b>
                <span>平均段长</span>
              </div>
              <div className="style-stat">
                <b>{Math.round(p.dialogueRatio * 100)}%</b>
                <span>段落有对白</span>
              </div>
              <div className="style-stat">
                <b>{Math.round(p.shortSentenceRatio * 100)}%</b>
                <span>短句（≤8 字）</span>
              </div>
            </div>

            <div className="dialog-label">句长分布</div>
            <div className="style-buckets">
              {p.sentenceBuckets.map((b) => (
                <div className="style-bucket" key={b.label}>
                  <span className="style-bucket-label">{b.label}</span>
                  <span className="style-bucket-bar">
                    <i style={{ width: `${(b.count / maxBucket) * 100}%` }} />
                  </span>
                  <span className="style-bucket-count">{b.count}</span>
                </div>
              ))}
            </div>

            <div className="dialog-label">标点（每千字）· 对白占 {Math.round(p.punct.dialogueChars * 100)}% 字数</div>
            <div className="style-punct">
              {PUNCT_LABEL.map((x) => (
                <span className="style-chip" key={x.key}>
                  {x.label} {p.punct[x.key]}
                </span>
              ))}
            </div>

            {p.topWords.length > 0 && (
              <>
                <div className="dialog-label">常用词（出现 3 次以上的二字组）</div>
                <div className="style-punct">
                  {p.topWords.map((w) => (
                    <span className="style-chip" key={w.word} title={`出现 ${w.count} 次`}>
                      {w.word} ×{w.count}
                    </span>
                  ))}
                </div>
              </>
            )}

            {p.notes.length > 0 && (
              <>
                <div className="dialog-label">结论</div>
                <ul className="style-notes">
                  {p.notes.map((n) => (
                    <li key={n}>{n}</li>
                  ))}
                </ul>
              </>
            )}

            <div className="dialog-label">提示词（可以改：删掉不认同的，补上统计不出来的）</div>
            <textarea
              className="dialog-area style-prompt"
              rows={5}
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
            />

            <div className="style-two">
              <label className="prov-field">
                <span className="prov-label">存成 MOD 的名字</span>
                <input
                  className="dialog-input"
                  value={name}
                  placeholder="比如：我的悬疑腔"
                  onChange={(e) => setName(e.target.value)}
                />
              </label>
              <label className="prov-field">
                <span className="prov-label">说明（可留空）</span>
                <input className="dialog-input" value={desc} onChange={(e) => setDesc(e.target.value)} />
              </label>
            </div>
          </>
        )}

        <div className="dialog-actions">
          <button className="ghost" onClick={props.onClose}>
            关闭
          </button>
          <button
            className="primary"
            disabled={props.busy || props.loading || empty || !name.trim() || !prompt.trim()}
            onClick={() => props.onSave({ name: name.trim(), desc, prompt })}
          >
            {props.busy ? '存为 MOD 中…' : '存成 MOD'}
          </button>
        </div>
      </div>
    </div>
  );
}
